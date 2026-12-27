/**
 * Channel key store adapter + send/cover decisions (web 0.85.0), pure and
 * injected so `channelKeyCore.test.ts` runs them under `node --test`.
 * `channelCrypto.ts` binds the real client.
 *
 * The KEY STORE is the shared sdk-js 0.68.0 `ChannelKeyring` (one
 * implementation for web, desktop and mobile; its rules are pinned by the
 * SDK's own unit + property tests). This module only adds what the keyring
 * deliberately leaves to the client:
 *  - the backup signal (`onBackupable`) when a put makes the vault export grow;
 *  - per-slot CHECK state (last commitment check, "the node called this epoch
 *    legacy", "the node refused this key with a 409"): the keyring never
 *    lowers a key, so "this pair lost" lives here;
 *  - the send / cover / evidence / rotation-base decisions.
 *
 * Terms (never confuse them — sdk-js `channelKeyring.ts`):
 *  - PAIR-CONSISTENT (`verified`): `(keyTs, commitment)` re-hashes to the key.
 *    A hostile node can compute that for any key of its own.
 *  - AUTHOR-VERIFIED (`source: 'establish' | 'wrap'`): we made the key, or its
 *    wrap's author and membership verified (`verifyChannelKeyWrap`). A key
 *    served by the node (`fetch` / `legacy`) or restored from the key vault
 *    (`vault`, which may hold such a key backed up earlier) is NOT; it becomes
 *    so only by re-putting the same bytes as `wrap` after our own slot's wrap
 *    verified (`checkEntryCore`).
 *  - FINAL: the node reported the pair as the epoch's final winner.
 *  - TRUSTED = author-verified + pair-consistent + not provisional.
 *
 * Send rule (user decision): only a TRUSTED + FINAL key, the highest one up
 * to the node's highest epoch + 256 (`bestForSend({finalOnly, maxEpoch})`).
 * The only exception is the provisional (early-use) first key of a brand-new
 * channel whose only member is us, while its establishment runs. After a
 * restart every key is a `vault` key: nothing is sent until the own-slot wrap
 * re-verified it. `allowUnverified` is never used by this client.
 */
import {
  ChannelKeyring,
  ChannelKeyringError,
  computeKeyCommitment,
  keyCommitmentFromHex,
  keyCommitmentsEqual,
  type ChannelKeyInfo,
  type ChannelKeyHeld,
  type ChannelKeyMarkResult,
  type ChannelKeyPair,
  type ChannelKeyPutOptions,
  type ChannelKeyPutResult,
  type ChannelKeyPruneResult,
  type ChannelKeyringOptions,
  type KeyCommitmentInfo,
  type VerifiedChannelKeyWrap,
} from '@ogmara/sdk';
import type { Guard } from './privateCover.ts';
import type { EpochKey } from './epochWiring.ts';

/** UNIFIED CLIENT GUARD: no key above the node's highest epoch + this is sent under or counted. */
export const EPOCH_HEADROOM = 256;

/** Result of checking a held key against the node's commitment for its epoch. */
export type KeyCheck =
  /** The node's FINAL winner is this key, author-verified (pair known). */
  | 'sendable'
  /** The node's current, not yet final winner is this key (pair known). */
  | 'unconfirmed'
  /** Pre-arbitration epoch (no commitment), key of our own provenance. */
  | 'legacy'
  /** The node's winner is a DIFFERENT key: ours lost. */
  | 'mismatch'
  /** The commitment could not be read (old node, network) — own-provenance key. */
  | 'unavailable'
  /** The node holds no state for the epoch (lagging) — own-provenance key. */
  | 'none'
  /** Node-served / vault key that could not be author-verified: decrypt only. */
  | 'unverified';

export const bytesEq = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/** Zero the key copies the keyring handed out. */
export function wipeInfos(infos: ReadonlyArray<{ key: Uint8Array } | null | undefined>): void {
  for (const i of infos) i?.key.fill(0);
}

const slotOf = (scopeHex: string, epoch: number): string => `${scopeHex}:${epoch}`;

/** How long one check result is reused for a not-yet-final key. */
export const CHECK_TTL_MS = 5_000;
/** Bound on the per-slot check state (memory only; reset when exceeded). */
const MAX_CHECK_SLOTS = 8192;

/**
 * Per-slot client state the keyring does not hold. A check / "lost" mark is
 * bound to the key it was made for by byte comparison (`bytesEq`) against a
 * COPY of that key kept here (memory only, zeroed on replacement and on
 * `clear()`; never persisted, never exported).
 */
export class KeyCheckState {
  private readonly checks = new Map<string, { key: Uint8Array; at: number; result: KeyCheck }>();
  private readonly legacySlots = new Set<string>();
  /** Keys the node in use refused (409), per slot. */
  private readonly lost = new Map<string, Uint8Array[]>();
  /** The key the node in use reported as the epoch's FINAL winner. */
  private readonly settled = new Map<string, Uint8Array>();

  private bound(): void {
    if (this.checks.size > MAX_CHECK_SLOTS) this.clearChecks();
    if (this.legacySlots.size > MAX_CHECK_SLOTS) this.legacySlots.clear();
    if (this.lost.size > MAX_CHECK_SLOTS || this.settled.size > MAX_CHECK_SLOTS) this.clearVerdicts();
  }

  /** A check result for `key` at the slot that is younger than {@link CHECK_TTL_MS}. */
  cached(scopeHex: string, epoch: number, key: Uint8Array, now: number): KeyCheck | null {
    const c = this.checks.get(slotOf(scopeHex, epoch));
    return c && bytesEq(c.key, key) && now - c.at < CHECK_TTL_MS ? c.result : null;
  }

  record(scopeHex: string, epoch: number, key: Uint8Array, now: number, result: KeyCheck): void {
    const s = slotOf(scopeHex, epoch);
    this.checks.get(s)?.key.fill(0);
    this.checks.set(s, { key: key.slice(), at: now, result });
    this.bound();
  }

  /** The node reported the epoch as pre-arbitration (no commitment pair exists). */
  markLegacy(scopeHex: string, epoch: number): void {
    this.legacySlots.add(slotOf(scopeHex, epoch));
    this.bound();
  }

  isLegacy(scopeHex: string, epoch: number): boolean {
    return this.legacySlots.has(slotOf(scopeHex, epoch));
  }

  /** The node refused `key` at the epoch (409 on a cover): never send / cover with it until a fresh check says otherwise. */
  markLost(scopeHex: string, epoch: number, key: Uint8Array): void {
    const s = slotOf(scopeHex, epoch);
    this.unlose(scopeHex, epoch, key);
    this.lost.set(s, [...(this.lost.get(s) ?? []), key.slice()]);
    const won = this.settled.get(s);
    if (won && bytesEq(won, key)) {
      won.fill(0);
      this.settled.delete(s);
    }
    const c = this.checks.get(s);
    if (c) {
      c.key.fill(0);
      this.checks.delete(s);
    }
    this.bound();
  }

  isLost(scopeHex: string, epoch: number, key: Uint8Array): boolean {
    const s = slotOf(scopeHex, epoch);
    const won = this.settled.get(s);
    return won ? !bytesEq(won, key) : (this.lost.get(s)?.some((l) => bytesEq(l, key)) ?? false);
  }

  /** The node reports this key as the winner again (not final yet). */
  unlose(scopeHex: string, epoch: number, key: Uint8Array): void {
    const s = slotOf(scopeHex, epoch);
    const rest = this.lost.get(s)?.filter((l) => {
      if (!bytesEq(l, key)) return true;
      l.fill(0);
      return false;
    }) ?? [];
    if (rest.length > 0) this.lost.set(s, rest);
    else this.lost.delete(s);
  }

  /** The node in use reported `key` as the epoch's FINAL winner: every other key of the slot lost here. */
  settle(scopeHex: string, epoch: number, key: Uint8Array): void {
    this.unlose(scopeHex, epoch, key);
    const s = slotOf(scopeHex, epoch);
    const copy = key.slice();
    this.settled.get(s)?.fill(0);
    this.settled.set(s, copy);
    this.bound();
  }

  isSettled(scopeHex: string, epoch: number): boolean {
    return this.settled.has(slotOf(scopeHex, epoch));
  }

  private clearChecks(): void {
    for (const c of this.checks.values()) c.key.fill(0);
    this.checks.clear();
  }

  private clearVerdicts(): void {
    for (const l of this.lost.values()) for (const k of l) k.fill(0);
    this.lost.clear();
    for (const k of this.settled.values()) k.fill(0);
    this.settled.clear();
  }

  /** Forget everything: all of it is what ONE node said (also called when the node changes). */
  clear(): void {
    this.clearChecks();
    this.clearVerdicts();
    this.legacySlots.clear();
  }
}

/**
 * The web adapter over the shared `ChannelKeyring`: the keyring plus the
 * client's check state and backup signal. `onBackupable` fires when a put /
 * mark makes a key EXPORTABLE that was not before (a new key, or a
 * provisional key finalised) — never for a provisional key.
 */
export class ChannelKeys {
  readonly ring: ChannelKeyring;
  readonly checks = new KeyCheckState();
  private readonly onBackupable: () => void;
  /** Scopes held (puts + vault imports): the candidates a per-channel prune looks at. */
  private readonly scopeSet = new Set<string>();

  /** `ringOptions`: keyring caps (tests only; production uses the SDK defaults). */
  constructor(onBackupable: () => void, generation?: () => number, ringOptions: Omit<ChannelKeyringOptions, 'generation'> = {}) {
    this.onBackupable = onBackupable;
    this.ring = new ChannelKeyring(generation ? { ...ringOptions, generation } : ringOptions);
  }

  private exportableHeld(scopeHex: string, epoch: number, key: Uint8Array): boolean {
    const infos = this.ring.entriesAt(scopeHex, epoch);
    const hit = infos.find((x) => bytesEq(x.key, key));
    const out = !!hit && hit.exportable;
    wipeInfos(infos);
    return out;
  }

  /** `ChannelKeyring.put` + the backup signal. */
  put(scopeHex: string, epoch: number, key: Uint8Array, opts: ChannelKeyPutOptions): ChannelKeyPutResult {
    const before = this.exportableHeld(scopeHex, epoch, key);
    const r = this.ring.put(scopeHex, epoch, key, opts);
    if (r === 'stored' || r === 'promoted' || r === 'conflict') {
      this.scopeSet.add(scopeHex);
      if (!before && this.exportableHeld(scopeHex, epoch, key)) this.onBackupable();
      if (opts.final === true && (opts.source === 'establish' || opts.source === 'wrap')) this.checks.settle(scopeHex, epoch, key);
    }
    return r;
  }

  /** `ChannelKeyring.importFromVault` (scopes recorded for {@link ChannelKeys.knownScopes}). */
  importFromVault(rec: Record<string, Uint8Array>, generation?: number, opts?: { maxEpoch?: number }): number {
    const n = this.ring.importFromVault(rec, generation, opts);
    for (const name of Object.keys(rec)) {
      const m = /^([0-9a-f]{64}):/.exec(name);
      if (m) this.scopeSet.add(m[1]!);
    }
    return n;
  }

  /** Scopes this keyring may hold keys for. */
  knownScopes(): string[] {
    return [...this.scopeSet];
  }

  /** Cheap emptiness check (no export built): no held epoch and no kept unknown vault entry. */
  get empty(): boolean {
    return this.ring.heldEpochCount === 0 && this.ring.opaqueCount === 0;
  }

  /** `ChannelKeyring.markVerified` (author-verified keys only) + the backup signal. */
  markVerified(scopeHex: string, epoch: number, key: Uint8Array, pair: ChannelKeyPair, opts: { final?: boolean; generation?: number }): ChannelKeyMarkResult {
    const before = this.exportableHeld(scopeHex, epoch, key);
    const r = this.ring.markVerified(scopeHex, epoch, key, pair, opts);
    if ((r === 'verified' || r === 'promoted') && !before && this.exportableHeld(scopeHex, epoch, key)) this.onBackupable();
    if ((r === 'verified' || r === 'promoted') && opts.final === true) this.checks.settle(scopeHex, epoch, key);
    return r;
  }

  /**
   * Two nodes can settle on different keys for one epoch; the keyring then
   * holds both as final and keeps the first one it saw on top for good. So a
   * key must not be used without asking when the node in use refused it, or
   * when several are final and this node has not named its own yet.
   */
  needsCheck(scopeHex: string, epoch: number, key: Uint8Array): boolean {
    if (this.checks.isLost(scopeHex, epoch, key)) return true;
    if (this.checks.isSettled(scopeHex, epoch)) return false;
    const infos = this.ring.entriesAt(scopeHex, epoch);
    const finals = infos.filter((x) => x.trusted && x.final).length;
    wipeInfos(infos);
    return finals > 1;
  }

  /**
   * The key to use at the slot (a COPY: wipe it), or null: the keyring's
   * primary, unless this node refused it for another one and that one is held
   * too, trusted and final.
   */
  primary(scopeHex: string, epoch: number): ChannelKeyInfo | null {
    const infos = this.ring.entriesAt(scopeHex, epoch);
    const lost = (x: ChannelKeyInfo) => this.checks.isLost(scopeHex, epoch, x.key);
    const p = infos[0] && lost(infos[0]) ? infos.find((x) => x.trusted && x.final && !lost(x)) ?? infos[0] : infos[0] ?? null;
    wipeInfos(infos.filter((x) => x !== p));
    return p;
  }

  /**
   * The key to send with, without asking the node: {@link primary} of the
   * highest epoch up to `maxEpoch` whose keyring primary is trusted and final;
   * null when the node has to be asked first ({@link needsCheck}). A COPY: wipe it.
   */
  bestForSend(scopeHex: string, maxEpoch: number): ChannelKeyHeld | null {
    const t = this.ring.bestForSend(scopeHex, { finalOnly: true, maxEpoch });
    if (!t) return null;
    t.key.fill(0);
    const p = this.primary(scopeHex, t.epoch);
    if (p && p.trusted && p.final && !this.needsCheck(scopeHex, t.epoch, p.key)) return { ...p, epoch: t.epoch };
    p?.key.fill(0);
    return null;
  }

  /** Wipe every key and every check (disconnect / account change). */
  clear(): void {
    this.ring.clear();
    this.checks.clear();
    this.scopeSet.clear();
  }
}

/** The escalation ladder of the user-confirmed prune (least risky first). */
export type PruneLevel = 'nodeServed' | 'memberWraps' | 'restoredAlternates' | 'restoredPrimaries';
export const PRUNE_LEVELS: readonly PruneLevel[] = ['nodeServed', 'memberWraps', 'restoredAlternates', 'restoredPrimaries'];

/** A dry-run prune at one level (what the confirm shows), ready to apply. */
export interface PrunePlan {
  level: PruneLevel;
  /** `memberWraps`: the one channel scope a member flooded (most removable wraps). */
  scopes?: string[];
  result: ChannelKeyPruneResult;
}

/**
 * Dry run of one prune level (`pruneUnverified`, nothing removed):
 *  - `nodeServed`: keys a node served that no author vouched for (the default, zero risk);
 *  - `memberWraps`: other members' non-final wraps, ONLY in the most flooded channel;
 *  - `restoredAlternates`: restored alias keys — may include our own outranked keys
 *    (`byClass.ownAlternatesAtRisk`);
 *  - `restoredPrimaries`: restored primary-name keys — most likely our own history
 *    (last resort).
 * Every level keeps each channel's 16 newest epochs and never touches own,
 * final, provisional or never-backed-up keys (SDK rules).
 */
export function planPrune(keys: ChannelKeys, level: PruneLevel, generation?: number): PrunePlan {
  if (level !== 'memberWraps') {
    return { level, result: keys.ring.pruneUnverified({ dryRun: true, classes: [level], generation }) };
  }
  let best: PrunePlan | null = null;
  for (const scope of keys.knownScopes()) {
    const result = keys.ring.pruneUnverified({ dryRun: true, classes: ['memberWraps'], scopes: [scope], generation });
    if (result.removedCount > 0 && (!best || result.removedCount > best.result.removedCount)) best = { level, scopes: [scope], result };
  }
  return best ?? { level, result: keys.ring.pruneUnverified({ dryRun: true, classes: ['memberWraps'], scopes: [], generation }) };
}

/** The first level (from `from` on) whose dry run would remove something, or null. */
export function nextPrunePlan(keys: ChannelKeys, generation?: number, from: PruneLevel = 'nodeServed'): PrunePlan | null {
  for (const level of PRUNE_LEVELS.slice(PRUNE_LEVELS.indexOf(from))) {
    const plan = planPrune(keys, level, generation);
    if (plan.result.removedCount > 0) return plan;
  }
  return null;
}

/** Apply a confirmed plan (same level / scopes as its dry run). Clears the client check state. */
export function applyPrune(keys: ChannelKeys, plan: PrunePlan, generation?: number): ChannelKeyPruneResult {
  const r = keys.ring.pruneUnverified({ classes: [plan.level], scopes: plan.scopes, generation });
  if (r.removedCount > 0) keys.checks.clear();
  return r;
}

/**
 * Map a vault-export error to the publish outcome (keyVaultCore
 * `classifySnapshotError`): `vault_too_large` / `opaque_overflow` → `'paused'`
 * (the backup is refused, never shrunk — surfaced to the user, never treated
 * as backed up); `stale` → `'stale'`; anything else → null (a failure).
 */
export function classifyVaultExportError(e: unknown): 'paused' | 'stale' | null {
  if (!(e instanceof ChannelKeyringError)) return null;
  return e.code === 'stale' ? 'stale' : 'paused';
}

/** The PRIMARY of the highest epoch held up to `maxEpoch`, or null (any key: NOT evidence). */
export function latestCandidate(keys: ChannelKeys, scopeHex: string, maxEpoch: number): ChannelKeyHeld | null {
  return keys.ring.latestBounded(scopeHex, maxEpoch);
}

/** Is the epoch pre-arbitration (a commitment-less node-served key, or the node said so)? */
export function isLegacyEpoch(keys: ChannelKeys, scopeHex: string, epoch: number, primary: ChannelKeyInfo): boolean {
  return primary.source === 'legacy' || keys.checks.isLegacy(scopeHex, epoch);
}

/** I/O of one key check. */
export interface CheckIO {
  /** The node's commitment for `epoch` (throws on transport errors / old node). */
  getCommitment: (epoch: number) => Promise<KeyCommitmentInfo>;
  /** Our own slot's wrap at `epoch`, author-verified, or null. */
  verifyOwnWrap: (epoch: number) => Promise<VerifiedChannelKeyWrap | null>;
  /** Record authenticated evidence that `epoch` exists. */
  noteAuth: (epoch: number) => void;
  /** Our wallet: a verified wrap AUTHORED by it is our own key (`ownSlot`). */
  self: string;
  /** Ceiling for another member's wrap: the node's highest epoch + {@link EPOCH_HEADROOM}. */
  maxEpoch: number;
}

/**
 * Check the slot's PRIMARY against the node's commitment for its epoch and
 * record what the keyring may learn from it:
 *  - an AUTHOR-VERIFIED key (ours / a verified wrap / our provisional key)
 *    whose pair is the node's winner → `markVerified` (final when the node
 *    says so; a final pair finalises a provisional key);
 *  - a node-served / vault key → only once OUR slot's wrap of exactly these
 *    bytes and that `key_ts` verified (`verifyChannelKeyWrap`): re-put as
 *    `wrap` with the pair — `ownSlot` when the wrap's verified author is our
 *    own wallet (our key, e.g. after a restart: never member-capped), else as
 *    another member's wrap under the `maxEpoch` ceiling, `final` only when the
 *    node reports this pair as the final winner. Never `markVerified` (the
 *    keyring refuses it).
 * A node-served / vault key never takes the unavailable / none / legacy
 * outcomes (a hostile node could claim them to make us send under its key).
 * A trusted + FINAL primary is `sendable` without I/O, unless
 * {@link ChannelKeys.needsCheck}. If the node's winner is another
 * author-verified key we hold, that one is checked instead.
 */
export async function checkEntryCore(
  keys: ChannelKeys, scopeHex: string, scope: Uint8Array, epoch: number, io: CheckIO, guard: Guard, generation?: number,
): Promise<KeyCheck> {
  let p = keys.primary(scopeHex, epoch);
  if (!p) return 'unverified';
  try {
    if (p.trusted && p.final && !keys.needsCheck(scopeHex, epoch, p.key)) return 'sendable';
    const fetched = !p.authorVerified;
    if (isLegacyEpoch(keys, scopeHex, epoch, p)) return fetched ? 'unverified' : 'legacy';
    let info: KeyCommitmentInfo;
    try {
      info = await io.getCommitment(epoch);
    } catch {
      guard('key commitment');
      return fetched ? 'unverified' : 'unavailable';
    }
    guard('key commitment');
    if (info.state === 'legacy') {
      keys.checks.markLegacy(scopeHex, epoch);
      return fetched ? 'unverified' : 'legacy';
    }
    if (info.state !== 'arbitrated' || info.key_ts === undefined || !info.key_commitment) {
      return fetched ? 'unverified' : 'none';
    }
    const c = keyCommitmentFromHex(info.key_commitment);
    if (!c) return 'mismatch';
    const keyTs = info.key_ts;
    const wins = (k: Uint8Array) => keyCommitmentsEqual(computeKeyCommitment(scope, epoch, keyTs, k), c);
    if (!wins(p.key)) {
      if (fetched) return 'mismatch';
      const held = keys.ring.entriesAt(scopeHex, epoch);
      const winner = held.find((x) => x.authorVerified && wins(x.key));
      wipeInfos(held.filter((x) => x !== winner));
      if (!winner) return 'mismatch';
      // Not to be used while the winner is not final yet either.
      keys.checks.markLost(scopeHex, epoch, p.key);
      p.key.fill(0);
      p = winner;
    }
    const pair: ChannelKeyPair = { keyTs: info.key_ts, commitment: c };
    const final = info.final === true;
    if (fetched) {
      const wrap = await io.verifyOwnWrap(epoch);
      guard('own wrap');
      const same = !!wrap && bytesEq(wrap.key, p.key) && wrap.keyTs === info.key_ts;
      const ownSlot = !!wrap && wrap.wallet === io.self;
      wrap?.key.fill(0);
      if (!same) return 'unverified';
      const r = keys.put(scopeHex, epoch, p.key, ownSlot
        ? { source: 'wrap', pair, verified: true, final, ownSlot: true, generation }
        : { source: 'wrap', pair, verified: true, final, maxEpoch: io.maxEpoch, generation });
      if (r !== 'stored' && r !== 'promoted') return 'unverified';
    } else {
      const r = keys.markVerified(scopeHex, epoch, p.key, pair, { final, generation });
      if (r !== 'verified' && r !== 'promoted') return 'unverified';
    }
    keys.checks.unlose(scopeHex, epoch, p.key);
    if (final) {
      io.noteAuth(epoch);
      return 'sendable';
    }
    return 'unconfirmed';
  } finally {
    p.key.fill(0);
  }
}

/** What the send path does with a checked key. */
export type SendDecision =
  /** Send under the highest TRUSTED + FINAL key (`bestForSend`). */
  | 'send'
  /** Wait for the epoch's FINAL key (adopt / confirm it through the SDK). */
  | 'adopt'
  /** Not usable: fall back to an older trusted final key, move off a legacy epoch, or wait. */
  | 'wait';

/**
 * Send policy (M19 + user decision "rotations wait for FINAL"): only a
 * trusted FINAL key. An unconfirmed key is adopted / confirmed; a lost key is
 * replaced by the winner; old-node / lagging-node / legacy outcomes wait (the
 * node is l2-node ≥ 0.143.0, a hard requirement).
 */
export function sendDecision(check: KeyCheck): SendDecision {
  switch (check) {
    case 'sendable':
      return 'send';
    case 'unconfirmed':
    case 'mismatch':
      return 'adopt';
    case 'legacy':
    case 'unavailable':
    case 'none':
    case 'unverified':
      return 'wait';
  }
}

/** May a cover publish with this key? Only an author-verified key with the node's winning pair. */
export function coverAllowedFor(check: KeyCheck, info: ChannelKeyInfo): boolean {
  return (check === 'sendable' || check === 'unconfirmed') && info.authorVerified && info.verified && !!info.pair;
}

/**
 * EARLY USE eligibility of a brand-new channel's first key: only when the
 * member set is COMPLETE (`incomplete` false), non-empty, and every target is
 * our own wallet. An incomplete pass (member proofs that could not all be
 * fetched) never counts as "alone".
 */
export function earlyUseAlone(targets: ReadonlyArray<{ target: string }>, incomplete: boolean, self: string): boolean {
  return !incomplete && targets.length > 0 && targets.every((t) => t.target === self);
}

/**
 * Cache the early-use key (M20): the account guard runs FIRST — after a
 * switch nothing is cached and the SDK's buffer is wiped. Put as
 * PROVISIONAL (never backed up until finalised). Returns a COPY of the key to
 * send under, only when OUR bytes are the slot's primary (a different held
 * key is never clobbered and never sent under as if it were ours), else null.
 */
export function cacheEarlyKey(
  keys: ChannelKeys, scopeHex: string, early: EpochKey, guard: Guard, generation?: number,
): Uint8Array | null {
  try {
    guard('early key');
  } catch {
    early.key.fill(0);
    return null;
  }
  const r = keys.put(scopeHex, early.epoch, early.key, {
    source: 'establish', provisional: true, verified: true,
    pair: { keyTs: early.keyTs, commitment: early.keyCommitment }, generation,
  });
  if (r !== 'stored' && r !== 'promoted') return null;
  const p = keys.primary(scopeHex, early.epoch);
  if (!p) return null;
  if (!bytesEq(p.key, early.key)) {
    p.key.fill(0);
    return null;
  }
  return p.key;
}

/**
 * Cache a key the SDK protocol produced (M2): the account guard runs FIRST —
 * a result that outlived its account is never written. `establish` source
 * (our own key or a winner adopted from an author-verified wrap) with its
 * pair; FINAL when the SDK confirmed it. `'conflict'`: a different key stays
 * the keyring's primary (both kept — log + gated heal); if the new one is this
 * node's FINAL key, {@link ChannelKeys.primary} uses it from now on.
 */
export function cacheEstablishedKey(
  keys: ChannelKeys, scopeHex: string, key: EpochKey, confirmed: boolean, guard: Guard, generation?: number,
): ChannelKeyPutResult {
  guard('establish result');
  return keys.put(scopeHex, key.epoch, key.key, {
    source: 'establish', verified: true, final: confirmed,
    pair: { keyTs: key.keyTs, commitment: key.keyCommitment }, generation,
  });
}

/**
 * Decrypt with a held key, noting the epoch as AUTHENTICATED evidence only
 * after the decrypt succeeded (M4: a raw `key_epoch` field is never evidence).
 */
export function decryptAndNote<T>(decrypt: () => T, note: () => void): { ok: true; value: T } | { ok: false } {
  let value: T;
  try {
    value = decrypt();
  } catch {
    return { ok: false };
  }
  note();
  return { ok: true, value };
}

/**
 * The highest epoch ≤ `maxEpoch` with a TRUSTED key (0 when none) — the base
 * for rotation targets and "already rotated" decisions
 * (`latestVerified`). A key that merely sits in the keyring (a hostile
 * commitment-less wrap at epoch 100000, or such a key laundered through a
 * vault backup) never moves the channel's epoch: rotating past it would be
 * refused by every node (`key_epoch_too_far`) and brick the channel.
 * `confirmedOnly` also requires FINAL. `maxEpoch` is ALWAYS given (node
 * highest + {@link EPOCH_HEADROOM}): a malicious member can author a verified
 * wrap at any epoch.
 */
export function rotationBase(keys: ChannelKeys, scopeHex: string, confirmedOnly: boolean, maxEpoch: number): number {
  const v = keys.ring.latestVerified(scopeHex, { finalOnly: confirmedOnly, maxEpoch });
  v?.key.fill(0);
  return v?.epoch ?? 0;
}

/**
 * Target of the gated "move off a legacy epoch" rotation (send path and
 * cover path), or null when it must not run. The target is NEVER the raw
 * held epoch + 1: a hostile commitment-less wrap at epoch 100000 (served by
 * a node, or restored from a backup) would otherwise make us open 100001,
 * which honest nodes refuse (`key_epoch_too_far`) — bricking later rotations.
 * Like the heal path: max(verified rotation base, node highest, authenticated
 * highest) + 1. The escalation gate (once per channel per 10 min) is consumed
 * LAST, only when the move really starts.
 */
export function planLegacyMove(i: {
  /** The key we hold is a legacy (commitment-less) key we cannot use. */
  legacy: boolean;
  /** Rotation allowed (private / pinned) or a public seed we may make. */
  allowed: boolean;
  /** An establishment already runs for the channel. */
  busy: boolean;
  /** `rotationBase` — highest epoch with a TRUSTED key. */
  verifiedBase: number;
  /** The node's highest epoch (null = unreadable → no move). */
  nodeHighest: number | null;
  /** Highest AUTHENTICATED epoch (`EpochSession.highestSeen`). */
  highestSeen: number;
  gateOk: () => boolean;
}): number | null {
  if (!i.legacy || !i.allowed || i.busy || i.nodeHighest === null) return null;
  const target = Math.max(i.verifiedBase, i.nodeHighest, i.highestSeen) + 1;
  // UNIFIED CLIENT GUARD: never beyond what the node accepts (nodeHighest + 256).
  if (!Number.isSafeInteger(target) || target > i.nodeHighest + EPOCH_HEADROOM) return null;
  return i.gateOk() ? target : null;
}

/**
 * A channel that does not rotate keeps the key of its latest ARBITRATED epoch
 * (web 0.92.0): it is never moved on because of what this device holds (an
 * older legacy key, an unverified copy, nothing).
 */
export function keepsLatestKey(i: { rotateAllowed: boolean; latestState: KeyCommitmentInfo['state'] | null }): boolean {
  return !i.rotateAllowed && i.latestState === 'arbitrated';
}

/**
 * What a send reports when no held key is usable: `rekeying` while this device
 * works on it, `elsewhere` when the channel keeps a key this device did not get
 * (only for a client that may establish keys: the others always wait), else
 * `waiting`. `check` is the check of the held key, null without one; a key of
 * our own provenance the node could not confirm right now is not "missing".
 */
export function waitReason(i: {
  keepsKey: boolean; canEstablish: boolean; busy: boolean; legacy: boolean; check: KeyCheck | null;
}): 'rekeying' | 'elsewhere' | 'waiting' {
  if (i.busy) return 'rekeying';
  const missing = i.check === null || i.legacy || i.check === 'legacy' || i.check === 'unverified';
  return i.keepsKey && i.canEstablish && missing ? 'elsewhere' : 'waiting';
}

/** What the send path does with its latest held key (see {@link decideSend}). */
export type SendPlan =
  /** Encrypt under this key now (a COPY: the caller wipes it after use). */
  | { kind: 'send'; key: Uint8Array; epoch: number }
  /** Wait for the epoch's FINAL key: adopt / confirm it through the SDK. */
  | { kind: 'adopt'; epoch: number; drop: boolean }
  /** Move off an unusable legacy key: establish `target` (gate consumed). */
  | { kind: 'move'; target: number }
  | { kind: 'wait' };

/**
 * The send path after the latest held key (`best`, from
 * {@link latestCandidate}) was checked — the whole decision, injected so the
 * hostile-epoch cases are tested end to end:
 *  - `send` the highest TRUSTED + FINAL key ≤ node highest + 256
 *    (`bestForSend({finalOnly, maxEpoch})`) at or above the floor and not
 *    refused by the node (409); never an unconfirmed key (M19). An
 *    unverifiable latest key therefore falls back to an older final trusted
 *    key (a hostile key at a higher epoch must not block sending);
 *  - an unconfirmed / lost latest key is adopted (wait for FINAL);
 *  - an unverifiable LEGACY key moves the channel to {@link planLegacyMove}'s
 *    target — never `best.epoch + 1` (W1);
 *  - anything else waits.
 */
export function decideSend(i: {
  keys: ChannelKeys;
  scopeHex: string;
  best: { epoch: number; legacy: boolean };
  check: KeyCheck;
  effFloor: number;
  /** The node's highest epoch (the send bound is this + {@link EPOCH_HEADROOM}). */
  nodeHighest: number;
  moveAllowed: boolean;
  busy: boolean;
  highestSeen: number;
  /**
   * The channel does not rotate: an older trusted FINAL key stays in use until
   * the latest one is final too. Any member may open epochs there, so waiting
   * for each new one would let a single member stop everyone from sending.
   */
  useOlder?: boolean;
  gateOk: () => boolean;
}): SendPlan {
  const decision = sendDecision(i.check);
  const adopt: SendPlan | null = decision === 'adopt'
    ? { kind: 'adopt', epoch: i.best.epoch, drop: i.check === 'mismatch' }
    : null;
  if (adopt && !i.useOlder) return adopt;
  const maxEpoch = i.nodeHighest + EPOCH_HEADROOM;
  const t = i.keys.bestForSend(i.scopeHex, maxEpoch);
  if (t && t.epoch >= i.effFloor) {
    return { kind: 'send', key: t.key, epoch: t.epoch };
  }
  t?.key.fill(0);
  if (adopt) return adopt;
  if (decision === 'send' || !i.best.legacy || !i.moveAllowed || i.busy) return { kind: 'wait' };
  const target = planLegacyMove({
    legacy: true,
    allowed: i.moveAllowed,
    busy: i.busy,
    verifiedBase: rotationBase(i.keys, i.scopeHex, false, maxEpoch),
    nodeHighest: i.nodeHighest,
    highestSeen: i.highestSeen,
    gateOk: i.gateOk,
  });
  return target === null ? { kind: 'wait' } : { kind: 'move', target };
}
