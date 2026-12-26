/**
 * Verify-before-cover for PRIVATE channels (protocol §3.9.2, clients spec
 * §8.4 item 5; web 0.85.0).
 *
 * Before this, a client wrapped a private channel's epoch key to every wallet
 * the node's member list named — so a node could get the key wrapped to a
 * wallet it merely CLAIMED was a member. Now every other member's membership
 * evidence is fetched (`member-proofs`) and re-verified locally with the SDK's
 * `filterVerifiedMembers`; only wallets that verify (plus our own wallet,
 * which we always cover) get the key. Everything else fails CLOSED: an
 * unverified, unavailable, truncated or unfetchable member is simply not
 * covered on this pass and is re-checked on the next one.
 *
 * Public (encrypted) channels are NOT changed: anyone may join them, so there
 * is nothing to verify.
 *
 * Per-wallet persisted state (through `walletScope`, so it is namespaced to
 * the active wallet and removed by `wipeWalletScope` on disconnect):
 *   - creator pin per channel — the first creator a verification established
 *     (or our own wallet when we created the channel). A pin always wins over
 *     whatever `ChannelCreate` a node serves later.
 *   - seen removals per channel (wallet -> newest verified Kick/Ban ts), so a
 *     removal seen once — from any node — keeps blocking that member even if
 *     the current node withholds it.
 *   Both are keyed `${network}:${channelId}` by the CLIENT-configured network;
 *   a node reporting another network defers the cover (`checkedNetwork`).
 *
 * ACCOUNT SWITCH: every flow captures the account (wallet + signer + scope
 * generation) FIRST and re-checks it after every await, before any write to
 * scoped state and before any publish (`makeGuard`). A switch mid-flow throws
 * `AccountChangedError` — nothing is published or persisted for the old
 * account under the new one.
 *
 * Import-free apart from `walletScope` / `accountGuard` (and SDK TYPES only),
 * so it runs under `node --test` (privateCover.test.ts); channelCrypto.ts
 * wires the real client.
 */
import type {
  DeviceEncKeyRecord,
  EncKeyBindingVerdict,
  FilterVerifiedMembersOptions,
  FilterVerifiedMembersResult,
} from '@ogmara/sdk';
import { scopedGet, scopedSet, scopedRemove } from './walletScope.ts';
import { stillSameAccount } from './accountGuard.ts';
import { PRIVATE_CHANNEL_ID_FLOOR } from './privateInvite.ts';

// --- Account capture / guard -----------------------------------------------------

/** The live account signals, read fresh on every check. */
export interface AccountNow {
  /** `walletAddress()` — what the UI shows. */
  wallet: string | null;
  /** `getWalletScope()` — where scoped writes land. */
  scope: string | null;
  /** `getSigner()` — the signer key envelopes are signed with. */
  signer: unknown;
  /** `getSwitchGeneration()` — catches an A -> B -> A round trip. */
  generation: number;
}

/** The account a flow started under. */
export interface CapturedAccount {
  readonly wallet: string;
  readonly signer: unknown;
  readonly generation: number;
}

/** Thrown when the account changed while a cover/establish flow was awaiting. */
export class AccountChangedError extends Error {
  constructor(step: string) {
    super(`account changed during ${step}`);
    this.name = 'AccountChangedError';
  }
}

/**
 * Capture the active account, or null when there is no fully settled account
 * (no wallet / no signer, or the scope does not name the wallet yet — e.g.
 * mid-connect). A null capture means "do nothing".
 */
export function captureAccount(now: AccountNow): CapturedAccount | null {
  if (!now.wallet || !now.signer || now.scope !== now.wallet) return null;
  return { wallet: now.wallet, signer: now.signer, generation: now.generation };
}

/** True only while every live signal still names the captured account. */
export function isSameAccount(c: CapturedAccount, now: AccountNow): boolean {
  return (
    stillSameAccount(c.wallet, now.wallet, now.scope) &&
    now.signer === c.signer &&
    now.generation === c.generation
  );
}

/** A guard: throws `AccountChangedError` unless the captured account is still active. */
export type Guard = (step: string) => void;

export function makeGuard(c: CapturedAccount, readNow: () => AccountNow): Guard {
  return (step) => {
    if (!isSameAccount(c, readNow())) throw new AccountChangedError(step);
  };
}

// --- Channel type (B1: the node's word is never enough for a private-range id) ------

/**
 * True unless `id` is a positive safe integer BELOW `PRIVATE_CHANNEL_ID_FLOOR`
 * (2^32). Private channel ids live at/above the floor; anything else that is
 * not a clean public-range id (NaN, negative, unsafe) counts as private too —
 * fail closed. Same rule as `isInviteGatedChannel` (privateInvite.ts).
 */
export function isPrivateRangeId(id: number): boolean {
  return !(Number.isSafeInteger(id) && id > 0 && id < PRIVATE_CHANNEL_ID_FLOOR);
}

/**
 * The channel-type hint a caller may hand to the cover paths, derived from a
 * channel record. A private-range id is ALWAYS private, whatever the record
 * says (a node answering `channel_type: 0` for it is lying). Otherwise
 * `undefined` unless the record is usable for THIS channel.
 */
export function privateHintFor(
  channelId: number,
  recordUsable: boolean,
  channelType: unknown,
  privateChannelType: number,
): boolean | undefined {
  if (isPrivateRangeId(channelId)) return true;
  if (!recordUsable || typeof channelType !== 'number') return undefined;
  return channelType === privateChannelType;
}

/**
 * The hint an ESTABLISHMENT uses. Rotation only exists for private channels
 * (it re-keys after a removal), so a rotation ALWAYS verifies whatever the
 * caller passed; an initial seed follows the channel-type rule.
 */
export function establishHint(
  purpose: 'rotate' | 'seed',
  channelId: number,
  hint: boolean | undefined,
): boolean | undefined {
  if (purpose === 'rotate') return true;
  return isPrivateRangeId(channelId) ? true : hint;
}

// --- Cover throttle (W2/W3) ---------------------------------------------------------

/** Min gap between cover passes for a channel that is (or may be) private: each pass may hit member-proofs. */
export const PRIVATE_COVER_THROTTLE_MS = 60_000;
/** Min gap for a known-public channel (no member-proofs involved). */
export const PUBLIC_COVER_THROTTLE_MS = 10_000;
/** A member-change event may bypass the throttle, but at most once per this gap per channel. */
export const URGENT_COVER_MIN_GAP_MS = 5_000;

/**
 * May a cover pass run now? `urgent` = triggered by a membership-change event
 * (a joiner is waiting for the key): bypasses the normal throttle but is
 * itself bounded by {@link URGENT_COVER_MIN_GAP_MS}. A channel whose type is
 * unknown is throttled like a private one.
 */
export function coverAllowed(
  now: number,
  last: { pass: number; urgent: number },
  hint: boolean | undefined,
  urgent: boolean,
): boolean {
  if (urgent) return now - last.urgent >= URGENT_COVER_MIN_GAP_MS;
  const gap = hint === false ? PUBLIC_COVER_THROTTLE_MS : PRIVATE_COVER_THROTTLE_MS;
  return now - last.pass >= gap;
}

/**
 * The cover was DEFERRED (not failed): the channel type or network is not
 * known well enough to decide. The caller keeps its throttle — retrying in a
 * tight loop would only repeat the lookup (W3).
 */
export class CoverDeferredError extends Error {
  constructor(reason: string) {
    super(`cover deferred: ${reason}`);
    this.name = 'CoverDeferredError';
  }
}

// --- Per-wallet persisted state ----------------------------------------------------

const PINS_KEY = 'ogmara.pchanCreatorPins';
/** Seen removals: one key PER CHANNEL (`<base>.<network>:<id>`), plus an LRU index. */
const REMOVALS_BASE = 'ogmara.pchanSeenRemovals';
const REMOVALS_INDEX = 'ogmara.pchanSeenRemovalsIndex';
/** Pins are never evicted; past this many channels a new pin is simply not stored (re-derived each pass). */
const MAX_PINNED_CHANNELS = 2000;
/** Channels with stored removal knowledge (LRU — least recently written dropped first). */
export const MAX_REMOVAL_CHANNELS = 200;
/** Removal entries kept per channel (newest cutoffs win). */
export const MAX_REMOVALS_PER_CHANNEL = 256;
/** Byte cap on one channel's serialized removals (~256 entries of ~80 B fit). */
export const MAX_REMOVAL_BYTES_PER_CHANNEL = 24 * 1024;

const WALLET_RE = /^klv1[02-9ac-hj-np-z]{58}$/;
const isWallet = (v: unknown): v is string => typeof v === 'string' && WALLET_RE.test(v);
const isTs = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function readJson(base: string): unknown {
  const raw = scopedGet(base);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readJsonObject(base: string): Record<string, unknown> {
  const v = readJson(base);
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function readPins(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(readJsonObject(PINS_KEY))) if (isWallet(v)) out[k] = v;
  return out;
}

const NETWORK_RE = /^[a-z0-9-]{1,32}$/;
/** Whether `network` is usable as a storage-key component (N3: anything else fails closed). */
export function isValidNetworkName(network: string): boolean {
  return typeof network === 'string' && NETWORK_RE.test(network);
}
const validChannel = (id: number) => Number.isSafeInteger(id) && id > 0;
/** Storage key for one channel: `${network}:${channelId}` (spec 05 §8.4 item 5). */
function chanKey(network: string, channelId: number): string | null {
  return isValidNetworkName(network) && validChannel(channelId) ? `${network}:${channelId}` : null;
}

/** The creator pinned for `channelId` on `network` under the active wallet, if any. */
export function getCreatorPin(network: string, channelId: number): string | undefined {
  const k = chanKey(network, channelId);
  return k ? readPins()[k] : undefined;
}

/**
 * Pin `creator` for `channelId` unless a pin already exists (an existing pin
 * always wins — it is never overwritten). The guard runs immediately before
 * the synchronous read-merge-write, so nothing lands in another account's
 * namespace. Returns true when the stored pin equals `creator`.
 */
export function pinCreatorIfAbsent(network: string, channelId: number, creator: string, guard: Guard): boolean {
  const id = chanKey(network, channelId);
  if (!id || !isWallet(creator)) return false;
  guard('creator pin write');
  const pins = readPins(); // merge INTO what is persisted, never a stale view
  if (pins[id]) return pins[id] === creator;
  if (Object.keys(pins).length >= MAX_PINNED_CHANNELS) return false;
  pins[id] = creator;
  scopedSet(PINS_KEY, JSON.stringify(pins));
  return true;
}

function readChannelRemovals(k: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [w, ts] of Object.entries(readJsonObject(`${REMOVALS_BASE}.${k}`))) {
    if (isWallet(w) && isTs(ts)) out[w] = ts;
  }
  return out;
}

function readRemovalsIndex(): string[] {
  const v = readJson(REMOVALS_INDEX);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, MAX_REMOVAL_CHANNELS * 2) : [];
}

/** A fresh, mutable copy of the seen-removals map for `channelId` (SDK `SeenRemovals`). Reads ONE channel's key. */
export function loadSeenRemovals(network: string, channelId: number): Map<string, number> {
  const k = chanKey(network, channelId);
  return new Map(k ? Object.entries(readChannelRemovals(k)) : []);
}

/**
 * Merge `seen` (as updated in place by the verifier) INTO the persisted
 * removals for `channelId`, keeping the max timestamp per wallet. Never
 * replaces the persisted map with the in-memory view. Bounded: newest
 * {@link MAX_REMOVALS_PER_CHANNEL} entries within
 * {@link MAX_REMOVAL_BYTES_PER_CHANNEL}, at most {@link MAX_REMOVAL_CHANNELS}
 * channels (LRU by write). Returns how many entries / channels were dropped
 * so the caller can log it (W4).
 */
export function mergeSeenRemovals(
  network: string, channelId: number, seen: Map<string, number>, guard: Guard,
): { droppedEntries: number; droppedChannels: number } {
  const none = { droppedEntries: 0, droppedChannels: 0 };
  const k = chanKey(network, channelId);
  if (!k) return none;
  const input = [...seen.entries()].filter(([w, ts]) => isWallet(w) && isTs(ts));
  if (input.length === 0) return none;
  guard('seen-removals write');
  const cur = readChannelRemovals(k);
  let changed = false;
  for (const [w, ts] of input) {
    if (!(w in cur) || ts > cur[w]!) {
      cur[w] = ts;
      changed = true;
    }
  }
  if (!changed) return none;
  // Newest cutoffs win when over the count or byte cap.
  let entries = Object.entries(cur).sort((a, b) => b[1] - a[1]);
  let droppedEntries = Math.max(0, entries.length - MAX_REMOVALS_PER_CHANNEL);
  entries = entries.slice(0, MAX_REMOVALS_PER_CHANNEL);
  let json = JSON.stringify(Object.fromEntries(entries));
  while (json.length > MAX_REMOVAL_BYTES_PER_CHANNEL && entries.length > 0) {
    const cut = Math.max(1, Math.ceil(entries.length / 8));
    entries = entries.slice(0, entries.length - cut);
    droppedEntries += cut;
    json = JSON.stringify(Object.fromEntries(entries));
  }
  scopedSet(`${REMOVALS_BASE}.${k}`, json);
  // LRU index: this channel to the front; evict the least recently written.
  const index = [k, ...readRemovalsIndex().filter((x) => x !== k)];
  const evicted = index.slice(MAX_REMOVAL_CHANNELS);
  for (const old of evicted) scopedRemove(`${REMOVALS_BASE}.${old}`);
  scopedSet(REMOVALS_INDEX, JSON.stringify(index.slice(0, MAX_REMOVAL_CHANNELS)));
  return { droppedEntries, droppedChannels: evicted.length };
}

// --- Target resolution ---------------------------------------------------------------

/** One `(member wallet, device)` the channel key is wrapped to. */
export interface CoverTarget {
  target: string;
  deviceId: string;
  encPub: string;
  createdAt: number;
  /**
   * The device's X-Wing key, set ONLY when `verifyEncKeyKem` returned `bound`
   * for this row (web 0.88.0): the wrap is then hybrid v2.
   */
  kemPub?: Uint8Array;
}

/** Everything `resolveCoverTargets` needs from the outside world (injected for tests). */
export interface CoverDeps {
  /** Our own wallet (the captured account) — always covered. */
  self: string;
  /** Account guard; called after every await and before every scoped write. */
  guard: Guard;
  /** Dev diagnostic sink (the exportable e2e trace — never member addresses). */
  log: (step: string, data?: Record<string, unknown>) => void;
  /** The node's full member list (wallets). */
  listMembers: (channelId: number) => Promise<string[]>;
  /** Channel type lookup when the caller could not say: true private, false not, undefined unknown. */
  resolveIsPrivate: (channelId: number) => Promise<boolean | undefined>;
  getEncKeys: (address: string) => Promise<DeviceEncKeyRecord[]>;
  /** The NODE-reported network (envelope msg_ids bind to it). */
  getNetwork: () => Promise<string>;
  /**
   * The CLIENT-configured network. Creator pins and seen removals are keyed by
   * it (never by what a node reports), and a node reporting a different
   * network defers the cover (fail closed): a node must not be able to step
   * around a pin by claiming another network.
   */
  clientNetwork: () => string;
  /** SDK `filterVerifiedMembers` bound to the client + per-wallet MemberProofCache (serialized by the caller). */
  filterVerified: (
    channelId: number,
    wallets: string[],
    options: FilterVerifiedMembersOptions,
  ) => Promise<FilterVerifiedMembersResult>;
  /** SDK `verifyEncKeyBinding`. */
  verifyBinding: (record: DeviceEncKeyRecord, wallet: string, network: string) => Promise<EncKeyBindingVerdict>;
  /**
   * The row's verified X-Wing key (`verifyEncKeyKem` → `bound` for exactly
   * this row), or `undefined`. Asked only for the rows that are wrapped to.
   * Absent = no KEM keys (classic only).
   */
  kemPubOf?: (record: DeviceEncKeyRecord, wallet: string, network: string) => Promise<Uint8Array | undefined>;
  /** Devices already covered for the current epoch — skipped before any verification work (W2). */
  isDone?: (t: CoverTarget) => boolean;
}

/** Result of {@link resolveCoverTargets}. */
export interface CoverResolution {
  targets: CoverTarget[];
  /** Some members could not be verified because proofs could not be fetched (retry later). */
  incomplete: boolean;
  /** Listed device addresses that are no targets: somebody is behind them, so we are not alone. */
  skipped?: number;
}

const targetKeyOf = (t: { target: string; deviceId: string }) => `${t.target}:${(t.deviceId ?? '').toLowerCase()}`;

interface Row { t: CoverTarget; bound: boolean; ts: number; rec: DeviceEncKeyRecord }

/**
 * One wrap per `(member, device)`, chosen deterministically: a bound row
 * always beats an unbound one (an unbound row can never shadow a bound one,
 * B2), then the newest signed `ts`, then the newest `created_at`, then the
 * lexicographically larger enc_pub.
 */
function dedupe(rows: Row[]): Row[] {
  const better = (a: Row, b: Row): boolean => {
    if (a.bound !== b.bound) return a.bound;
    if (a.ts !== b.ts) return a.ts > b.ts;
    if (a.t.createdAt !== b.t.createdAt) return a.t.createdAt > b.t.createdAt;
    return a.t.encPub.toLowerCase() > b.t.encPub.toLowerCase();
  };
  const byDevice = new Map<string, Row>();
  for (const r of rows) {
    const k = targetKeyOf(r.t);
    const prev = byDevice.get(k);
    if (!prev || better(r, prev)) byDevice.set(k, r);
  }
  return [...byDevice.values()];
}

/** The deduped rows as targets, each with its verified KEM key (if any). */
async function withKem(rows: Row[], network: string, deps: CoverDeps): Promise<CoverTarget[]> {
  const out: CoverTarget[] = [];
  for (const r of dedupe(rows)) {
    const kemPub = deps.kemPubOf ? await deps.kemPubOf(r.rec, r.t.target, network) : undefined;
    deps.guard('kem key');
    out.push(kemPub ? { ...r.t, kemPub } : r.t);
  }
  return out;
}

const toRow = (wallet: string, k: DeviceEncKeyRecord, bound: boolean): Row => ({
  t: { target: wallet, deviceId: k.device_id, encPub: k.enc_pub, createdAt: k.created_at ?? 0 },
  bound,
  ts: isTs(k.ts) ? k.ts : 0,
  rec: k,
});

/** Summarize rejection reasons for the dev trace (counts only, bounded; never addresses). */
function reasonCounts(rejected: { reason: string }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rejected) {
    const k = r.reason.slice(0, 48);
    if (k in out || Object.keys(out).length < 16) out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

/**
 * Whether `channelId` must go through verification (B1). A private-range id,
 * an explicit `true`, or a channel we hold a creator pin for → always. An
 * explicit `false` (or a lookup answering "not private") is honoured ONLY for
 * an id below the private floor — that is the only case that reaches it. An
 * unknown type defers the cover instead of guessing.
 */
async function needsVerification(
  network: string, channelId: number, hint: boolean | undefined, deps: CoverDeps,
): Promise<boolean> {
  if (isPrivateRangeId(channelId) || hint === true || getCreatorPin(network, channelId) !== undefined) return true;
  if (hint === false) return false;
  const resolved = await deps.resolveIsPrivate(channelId);
  deps.guard('channel type lookup');
  if (resolved === undefined) throw new CoverDeferredError('channel type unknown');
  return resolved;
}

/** Fetch keys for `wallet`, dropping rows for devices already covered. Null = fetch failed. */
async function uncoveredRows(wallet: string, deps: CoverDeps): Promise<DeviceEncKeyRecord[] | null> {
  let keys: DeviceEncKeyRecord[];
  try {
    keys = await deps.getEncKeys(wallet);
  } catch {
    deps.guard('enc keys');
    return null; // covered on the next pass
  }
  deps.guard('enc keys');
  if (!Array.isArray(keys)) return [];
  return keys.filter((k) => !deps.isDone?.({
    target: wallet, deviceId: k.device_id, encPub: k.enc_pub, createdAt: k.created_at ?? 0,
  }));
}

/**
 * The `(member, device)` set to wrap a channel key to, minus the devices the
 * caller already covered (`isDone`).
 *
 * Public channels: every listed member's devices (unchanged).
 * Private channels: our own wallet plus the members that pass
 * `filterVerifiedMembers` — and only members that still HAVE an uncovered
 * device are sent for verification (W2). Each device row's enc-key binding
 * must verify as `bound`; `unbound` and `invalid` rows are never wrapped to
 * (B2, pre-mainnet: no legacy exception).
 *
 * @throws AccountChangedError when the account changes mid-flow.
 * @throws CoverDeferredError when the type or network cannot be decided.
 */
/**
 * The network to verify against and key pins by: the node's must be a usable
 * name AND equal the client-configured one, else the cover is deferred.
 */
async function checkedNetwork(
  channelId: number,
  deps: Pick<CoverDeps, 'getNetwork' | 'clientNetwork' | 'guard' | 'log'>,
): Promise<string> {
  const network = await deps.getNetwork();
  deps.guard('network');
  if (!isValidNetworkName(network)) {
    // N3: never silently drop pins/removals because of a garbled name — fail closed.
    deps.log('pchan cover: unusable network name, cover deferred', { channelId });
    throw new CoverDeferredError('invalid network name');
  }
  if (network !== deps.clientNetwork()) {
    deps.log('pchan cover: node network differs from the client network, cover deferred', { channelId });
    throw new CoverDeferredError('network mismatch');
  }
  return network;
}

/**
 * Verify `wallets` (none of them us) for a PRIVATE channel through
 * `filterVerified`, persisting seen removals and pinning the creator on first
 * contact. Returns the verified subset and whether proofs were incomplete.
 */
async function verifyPrivateWallets(
  network: string, channelId: number, wallets: string[], deps: CoverDeps,
): Promise<{ verified: string[]; incomplete: boolean }> {
  const { guard, log } = deps;
  const pin = getCreatorPin(network, channelId);
  const seen = loadSeenRemovals(network, channelId);
  const res = await deps.filterVerified(channelId, wallets, {
    network,
    pinnedCreator: pin,
    // The web client keeps no copy of a channel's own ChannelCreate, so it
    // can never assert that "our stored create has no derivation" — never
    // opt into trust-on-first-use of an underived create.
    allowUnderivedCreator: false,
    seenRemovals: seen,
  });
  guard('member verification');
  // Persist right after the guard: both writes are synchronous.
  const dropped = mergeSeenRemovals(network, channelId, seen, guard);
  if (dropped.droppedEntries > 0 || dropped.droppedChannels > 0) {
    log('pchan cover: seen-removals storage cap reached, oldest dropped', { channelId, ...dropped });
  }
  if (pin === undefined && res.creator) {
    const stored = pinCreatorIfAbsent(network, channelId, res.creator, guard);
    log('pchan cover: creator pinned', { channelId, source: res.creatorSource, stored });
  }
  if (res.rejected.length > 0) {
    log('pchan cover: members NOT covered (unverified, fail closed)', {
      channelId,
      rejected: res.rejected.length,
      incomplete: res.incomplete,
      reasons: reasonCounts(res.rejected),
    });
  }
  return { verified: res.verified, incomplete: res.incomplete };
}

/**
 * Member check for the AUTHOR of a key wrap we would adopt (SDK
 * `verifyChannelKeyWrap` `isVerifiedMember`). Our own wallet is always a
 * member. Public channels: the node's member list. Private channels: the
 * author's signed membership evidence must verify (`filterVerified`), exactly
 * like a cover target. Every failure is `false` (fail closed). Verdicts are
 * memoized for the verifier's lifetime — create one per establishment.
 */
export function makeMemberVerifier(
  channelId: number,
  isPrivateHint: boolean | undefined,
  deps: CoverDeps,
): (wallet: string) => Promise<boolean> {
  let context: Promise<{ network: string; priv: boolean; members: Set<string> }> | null = null;
  const verdicts = new Map<string, Promise<boolean>>();
  const ctx = () => (context ??= (async () => {
    const network = await checkedNetwork(channelId, deps);
    const priv = await needsVerification(network, channelId, isPrivateHint, deps);
    const members = new Set(await deps.listMembers(channelId));
    deps.guard('member list');
    return { network, priv, members };
  })());
  return (wallet: string) => {
    if (wallet === deps.self) return Promise.resolve(true);
    let v = verdicts.get(wallet);
    if (!v) {
      v = (async () => {
        const c = await ctx();
        if (!c.priv) return c.members.has(wallet);
        const r = await verifyPrivateWallets(c.network, channelId, [wallet], deps);
        return r.verified.includes(wallet);
      })().catch((e) => {
        if (e instanceof AccountChangedError) throw e;
        return false;
      });
      verdicts.set(wallet, v);
    }
    return v;
  };
}

export async function resolveCoverTargets(
  channelId: number,
  isPrivateHint: boolean | undefined,
  deps: CoverDeps,
): Promise<CoverResolution> {
  const { guard, log, self } = deps;
  guard('cover start');
  const network = await checkedNetwork(channelId, deps);
  const priv = await needsVerification(network, channelId, isPrivateHint, deps);
  const members = await deps.listMembers(channelId);
  guard('member list');

  if (!priv) {
    const rows: Row[] = [];
    let skipped = 0;
    for (const m of new Set(members)) {
      // Only wallets hold keys. A device address (`ogd1…`) is what a join left
      // behind when the device was not linked to its wallet yet: the node answers
      // with the WALLET's rows, which never verify for the device address, and
      // the member would show up as "needs an app update".
      if (!m.startsWith('klv1')) {
        skipped++;
        continue;
      }
      const keys = await uncoveredRows(m, deps);
      for (const k of keys ?? []) rows.push(toRow(m, k, k.bound === true));
    }
    return { targets: await withKem(rows, network, deps), incomplete: false, skipped };
  }

  // --- PRIVATE: compute what is still missing FIRST, then verify only those wallets ---
  const candidates = [self, ...[...new Set(members)].filter((m) => m !== self)];
  const pending = new Map<string, DeviceEncKeyRecord[]>();
  for (const w of candidates) {
    const keys = await uncoveredRows(w, deps);
    if (keys && keys.length > 0) pending.set(w, keys);
  }
  const toVerify = [...pending.keys()].filter((w) => w !== self);
  const verified = new Set<string>([self]);
  let incomplete = false;
  if (toVerify.length > 0) {
    const res = await verifyPrivateWallets(network, channelId, toVerify, deps);
    for (const w of res.verified) verified.add(w);
    incomplete = res.incomplete;
  }

  const rows: Row[] = [];
  let unbound = 0;
  let invalid = 0;
  for (const [wallet, keys] of pending) {
    if (!verified.has(wallet)) continue;
    for (const k of keys) {
      const verdict = await deps.verifyBinding(k, wallet, network);
      guard('enc key binding');
      if (verdict.status === 'bound') rows.push(toRow(wallet, k, true));
      else if (verdict.status === 'unbound') unbound++;
      else invalid++;
    }
  }
  if (unbound > 0 || invalid > 0) {
    // B2: a node can mint an unbound row for any wallet — never wrap to one.
    // The member's own client re-binds on its next connect (deviceEnc.ts).
    log('pchan cover: enc keys NOT wrapped (no valid wallet binding)', { channelId, unbound, invalid });
  }
  return { targets: await withKem(rows, network, deps), incomplete };
}

/**
 * Build + publish one key envelope per target with the account guard checked
 * before each build, between build and send, and after each send (the send
 * callback re-checks per retry itself). A switch at any point stops the loop:
 * nothing further is built, signed or published, and `done` is not recorded
 * for the target in flight.
 *
 * @throws AccountChangedError
 */
export async function publishEach<T, E>(
  items: readonly T[],
  guard: Guard,
  build: (item: T) => Promise<E | null>,
  send: (envelope: E) => Promise<void>,
  done: (item: T) => void,
): Promise<void> {
  for (const item of items) {
    guard('wrap');
    const envelope = await build(item);
    // `null`: this target can't be wrapped to now (e.g. it needs an app
    // update, web 0.88.0) — skipped, not recorded as done, the loop goes on.
    if (envelope === null) continue;
    guard('publish');
    await send(envelope);
    guard('publish');
    done(item);
  }
}

// --- Serial queue for member-proofs (node: 1 build in flight, 20/min per wallet) ---

/**
 * Run `fn` after every previously queued call settled. Concurrent cover passes
 * for different channels otherwise race each other into the node's per-wallet
 * "one build in flight" limit and starve (429). Bounded: past `maxQueued`
 * waiting calls a new one is rejected instead of queued.
 */
export function createSerialQueue(maxQueued = 16): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  return <T>(fn: () => Promise<T>): Promise<T> => {
    if (waiting >= maxQueued) return Promise.reject(new CoverDeferredError('member-proofs queue full'));
    waiting++;
    const run = tail.then(() => {
      waiting--;
      return fn();
    }, () => {
      waiting--;
      return fn();
    });
    tail = run.catch(() => undefined);
    return run;
  };
}
