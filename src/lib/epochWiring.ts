/**
 * Channel key-epoch establishment wiring onto the SDK's shared protocol
 * (`establishEpochKey`, `@ogmara/sdk` 0.67.0, l2-node 0.143.0
 * `key_commitment_v1`). web 0.85.0.
 *
 * The node arbitrates ONE winning key per `(channel scope, epoch)` — lowest
 * `(key_ts, key_commitment)` wins within a 120 s finality horizon — and this
 * client no longer runs a protocol of its own (the former `epochEstablish.ts`
 * stagger/tie-break could fork an epoch for good). Everything here is the
 * glue the SDK leaves to the caller:
 *
 *  - {@link EpochSession}: per-ACCOUNT state — the pending-key store, the
 *    escalation gate (one escalation per channel per 10 min), the shared
 *    token bucket, the highest AUTHENTICATED epoch per channel, and the
 *    single in-flight establishment per channel. Replaced (and the pending
 *    keys zeroed) on every account switch / disconnect, captured per flow.
 *  - The persisted EPOCH NUMBER being established (never the key), per
 *    wallet scope, so a restart resumes that epoch before moving higher.
 *  - Outcome handling: follow-up rotations (escalate / split / node_lagging /
 *    epoch too low / legacy), always bounded by the gate; user-visible issues.
 *  - {@link collectPeerCommitments}: the split check against the user's other
 *    known nodes.
 *  - {@link rotationAllowed}: rotation only for private-range ids or channels
 *    this account holds a creator pin for (a node can no longer make us rotate
 *    a public channel by reporting a floor).
 *
 * I/O is injected (`EpochIO`), so `epochWiring.test.ts` runs the real SDK
 * protocol against a local fake node under `node --test`.
 */
import {
  establishEpochKey,
  PendingEpochKeyStore,
  EscalationGate,
  TokenBucket,
  parseKeyCommitmentInfo,
  type EstablishEpochKeyOutcome,
  type EpochKeyTarget,
  type KeyCommitmentInfo,
  type VerifiedChannelKeyWrap,
  type PublishChannelKeyResult,
  type EstablishEpochKeyOptions,
} from '@ogmara/sdk';
import { scopedGet, scopedSet } from './walletScope.ts';
import { AccountChangedError, isPrivateRangeId, isValidNetworkName, type Guard } from './privateCover.ts';

// --- Small helpers -------------------------------------------------------------------

/** Per-dependency timeout: every injected async dep must end by itself (SDK contract). */
export const DEP_TIMEOUT_MS = 30_000;
/** Peer-node commitment reads are a best-effort side check: shorter. */
export const PEER_TIMEOUT_MS = 8_000;
/** At most this many other known nodes are asked for their commitment. */
export const MAX_PEER_NODES = 3;

/** Reject after `ms` (the underlying request keeps its own client timeout). */
export function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}: timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

/** HTTP status parsed from an SDK `API error (NNN): …` message, else null. */
export function httpStatusOf(e: unknown): number | null {
  const m = /API error \((\d{3})\)/.exec((e as { message?: string })?.message ?? '');
  return m ? Number(m[1]) : null;
}

/**
 * Rotation (re-keying to a new epoch) is allowed only for a private-range id
 * (>= 2^32, or not a clean public id) or a channel this account holds a
 * creator pin for. A public channel has no removal rotation: without this, a
 * node reporting a `key_epoch_floor` for a public encrypted channel would
 * make every member rotate it (effective floor = 0 for public channels).
 */
export function rotationAllowed(channelId: number, hasCreatorPin: boolean): boolean {
  return isPrivateRangeId(channelId) || hasCreatorPin;
}

// --- Per-account session -------------------------------------------------------------

/** Bound on the per-channel authenticated-epoch map (oldest written evicted). */
const MAX_SEEN_CHANNELS = 2048;

/**
 * Per-account epoch state. Create one per account; {@link EpochSession.clear}
 * on account switch / disconnect (zeroes every pending key) and replace it.
 */
export class EpochSession {
  readonly pending: PendingEpochKeyStore;
  readonly gate: EscalationGate;
  readonly bucket: TokenBucket;
  private readonly seen = new Map<number, number>();
  private readonly inflight = new Map<number, InflightSlot>();
  private cleared = false;
  /** The LOCAL clock (also the `key_ts` source). */
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;

  // Plain fields (no TS parameter properties): the module runs under node's strip-only TS.
  constructor(now: () => number, sleep: (ms: number) => Promise<void>) {
    this.now = now;
    this.sleep = sleep;
    this.pending = new PendingEpochKeyStore();
    this.gate = new EscalationGate(now);
    this.bucket = new TokenBucket(now, sleep);
  }

  /**
   * Record AUTHENTICATED evidence that `epoch` exists for `channelId`: a
   * message we decrypted, a wrap we verified / key we established, or a
   * commitment another node reported. Never a raw `key_epoch` field.
   */
  noteAuthEpoch(channelId: number, epoch: number): void {
    if (this.cleared || !Number.isSafeInteger(epoch) || epoch < 1) return;
    const prev = this.seen.get(channelId) ?? 0;
    if (epoch <= prev) return;
    this.seen.delete(channelId);
    while (this.seen.size >= MAX_SEEN_CHANNELS) {
      const first = this.seen.keys().next().value;
      if (first === undefined) break;
      this.seen.delete(first);
    }
    this.seen.set(channelId, epoch);
  }

  /** Highest authenticated epoch for the channel (0 when none). */
  highestSeen(channelId: number): number {
    return this.seen.get(channelId) ?? 0;
  }

  /**
   * Run `fn(epoch)` as THE in-flight establishment for `channelId`, or join
   * the one already running (a double send never starts a second). When the
   * running one targets a LOWER epoch (e.g. a kick raised the floor while an
   * adopt/seed is in flight, N3), ONE follow-up is queued for the highest
   * requested epoch and started when the current one ends; further requests
   * only raise that queued epoch. The caller's `fn` re-checks whether it is
   * still needed when it starts.
   *
   * RESULT SEMANTICS for a joining or queueing caller: the returned promise is
   * the CURRENTLY running establishment's — it resolves with that (lower or
   * equal) epoch's result, NOT with the queued follow-up's. A caller that
   * needs the higher epoch must not treat it as done: send paths answer
   * "re-keying" and re-check the cache on the next attempt; the follow-up's
   * own outcome lands in the cache / issue state only.
   */
  run<T>(channelId: number, epoch: number, fn: (epoch: number) => Promise<T>): Promise<T> {
    const cur = this.inflight.get(channelId);
    if (cur) {
      if (epoch > cur.epoch && epoch > (cur.next?.epoch ?? 0)) cur.next = { epoch, fn };
      return cur.p as Promise<T>;
    }
    return this.start(channelId, epoch, fn);
  }

  private start<T>(channelId: number, epoch: number, fn: (epoch: number) => Promise<T>): Promise<T> {
    const slot: InflightSlot = { p: Promise.resolve(), epoch };
    const p = (async () => {
      try {
        return await fn(epoch);
      } finally {
        if (this.inflight.get(channelId) === slot) {
          this.inflight.delete(channelId);
          const next = slot.next;
          if (next && !this.cleared) this.start(channelId, next.epoch, next.fn).catch(() => undefined);
        }
      }
    })();
    slot.p = p;
    this.inflight.set(channelId, slot);
    return p;
  }

  /** Whether an establishment for `channelId` is running in this session. */
  busy(channelId: number): boolean {
    return this.inflight.has(channelId);
  }

  /** Resolves once nothing runs for `channelId` any more, queued follow-ups included. */
  async idle(channelId: number): Promise<void> {
    for (let cur = this.inflight.get(channelId); cur; cur = this.inflight.get(channelId)) {
      await cur.p.catch(() => undefined);
    }
  }

  get isCleared(): boolean {
    return this.cleared;
  }

  /** Zero and drop everything (account switch / sign-out). */
  clear(): void {
    this.cleared = true;
    this.pending.clear();
    this.seen.clear();
    this.inflight.clear();
  }
}

interface InflightSlot {
  p: Promise<unknown>;
  epoch: number;
  next?: { epoch: number; fn: (epoch: number) => Promise<unknown> };
}

// --- Persisted epoch number in progress (never the key) ----------------------------

const ESTABLISHING_KEY = 'ogmara.chanEpochEstablishing';
/** Channels with a persisted in-progress epoch (oldest written dropped past it). */
export const MAX_ESTABLISHING = 200;

function readEstablishingMap(): Record<string, number> {
  const raw = scopedGet(ESTABLISHING_KEY);
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, number> = {};
    for (const [k, e] of Object.entries(v as Record<string, unknown>)) {
      if (typeof e === 'number' && Number.isSafeInteger(e) && e >= 1) out[k] = e;
    }
    return out;
  } catch {
    return {};
  }
}

const estKey = (network: string, channelId: number): string | null =>
  isValidNetworkName(network) && Number.isSafeInteger(channelId) && channelId > 0 ? `${network}:${channelId}` : null;

/** The epoch this account was establishing for the channel when it last stopped, if any. */
export function readEstablishing(network: string, channelId: number): number | undefined {
  const k = estKey(network, channelId);
  return k ? readEstablishingMap()[k] : undefined;
}

/** Persist `epoch` as in progress (guard checked right before the synchronous write). */
export function writeEstablishing(network: string, channelId: number, epoch: number, guard: Guard): void {
  const k = estKey(network, channelId);
  if (!k || !Number.isSafeInteger(epoch) || epoch < 1) return;
  guard('persist establishing epoch');
  const m = readEstablishingMap(); // merge INTO what is persisted
  if (m[k] === epoch) return;
  delete m[k];
  const keys = Object.keys(m);
  for (let i = 0; i <= keys.length - MAX_ESTABLISHING; i++) delete m[keys[i]!];
  m[k] = epoch;
  scopedSet(ESTABLISHING_KEY, JSON.stringify(m));
}

/** Clear the persisted epoch, but only if it is still `epoch` (a newer one is kept). */
export function clearEstablishing(network: string, channelId: number, epoch: number, guard: Guard): void {
  const k = estKey(network, channelId);
  if (!k) return;
  guard('clear establishing epoch');
  const m = readEstablishingMap();
  if (m[k] === undefined || m[k]! > epoch) return;
  delete m[k];
  scopedSet(ESTABLISHING_KEY, JSON.stringify(m));
}

// --- Peer commitments (split check) ---------------------------------------------------

/**
 * Ask other known nodes for THIS epoch's commitment (SDK `peerCommitments`).
 * CROSS-CLIENT PEER RULE (identical in web, desktop and mobile):
 *  - 403 / 404 from a peer = "this node does not carry the channel / we are
 *    not a member there": that peer is SKIPPED — neither an answer nor a
 *    failure (the endpoint is member-only);
 *  - 401 (auth failure), network error, timeout, 5xx = FAILURE;
 *  - every commitment that came back is returned (the SDK compares winners);
 *  - `[]` when there are no peers, or every queried peer said 403/404 (no
 *    node carrying the channel can hold a split);
 *  - THROW only when peers were queried and NONE answered (neither a
 *    commitment nor a 403/404): the key then stays unconfirmed and the call
 *    is retried later.
 */
export async function collectPeerCommitments(
  epoch: number,
  peers: ReadonlyArray<(epoch: number) => Promise<KeyCommitmentInfo>>,
  log?: (step: string, data?: Record<string, unknown>) => void,
): Promise<KeyCommitmentInfo[]> {
  if (peers.length === 0) return [];
  const rs = await Promise.allSettled(peers.map((p) => withTimeout(p(epoch), PEER_TIMEOUT_MS, 'peer commitment')));
  const ok: KeyCommitmentInfo[] = [];
  let notHere = 0;
  let failed = 0;
  for (const r of rs) {
    if (r.status === 'fulfilled') ok.push(r.value);
    else {
      const st = httpStatusOf(r.reason);
      if (st === 403 || st === 404) notHere++;
      else failed++;
    }
  }
  if (ok.length > 0) return ok;
  if (failed === 0) return [];
  log?.('peer commitments: no peer answered', { failed, notHere });
  throw new Error('no peer node answered the commitment check');
}

// --- Establishment -------------------------------------------------------------------

/**
 * A commitment another node reports for the epoch we asked about is
 * authenticated evidence (SDK contract) — but only an actual commitment
 * (`legacy` / `arbitrated`): a peer saying `none` proves nothing (M8), and an
 * answer for a different epoch than asked is ignored.
 */
export function notePeerEvidence(
  s: EpochSession, channelId: number, epoch: number, peers: readonly KeyCommitmentInfo[],
): void {
  for (const c of peers) {
    if (c && c.epoch === epoch && (c.state === 'arbitrated' || c.state === 'legacy')) s.noteAuthEpoch(channelId, epoch);
  }
}

/** Everything one establishment touches, injected (real client in channelCrypto.ts). */
export interface EpochIO {
  getCommitment: (epoch?: number) => Promise<KeyCommitmentInfo>;
  fetchOwnWrap: (epoch: number) => Promise<VerifiedChannelKeyWrap | null>;
  isSelfBound: () => Promise<boolean>;
  listTargets: () => Promise<EpochKeyTarget[]>;
  publish: (
    target: EpochKeyTarget, key: Uint8Array, keyTs: number, epoch: number, opts?: { fresh?: boolean },
  ) => Promise<PublishChannelKeyResult>;
  /** Other nodes' commitments for `epoch` ({@link collectPeerCommitments}). */
  peerCommitments: (epoch: number) => Promise<KeyCommitmentInfo[]>;
  newKey: () => Uint8Array;
  log: (step: string, data?: Record<string, unknown>) => void;
}

/** A key the establishment produced, with its arbitration pair. */
export interface EpochKey {
  epoch: number;
  key: Uint8Array;
  keyTs: number;
  keyCommitment: Uint8Array;
}

/** User-visible problem with a channel's key (ChatView shows it). */
export type ChannelKeyIssue =
  /** This node cannot take the epoch (`epochTooHigh`, `node_lagging` unrecoverable here). */
  | 'node'
  /** Our own enc key is not wallet-bound; a re-bind was requested. */
  | 'binding'
  /** Members could not agree on a key yet (`unconfirmed_exhausted`, refused publish). */
  | 'agree'
  /**
   * The channel has a key this device did not get yet, and a channel that does
   * not rotate keeps its key (web 0.92.0): another device or member hands it
   * over, or the user confirms a new one (`createNewChannelKey`).
   */
  | 'elsewhere'
  /** The node's post-quantum activation value differs from this client's: nothing is wrapped (web 0.88.0). */
  | 'pq_mismatch'
  /** The node cannot store hybrid wraps while the gate is on: "node needs update" (web 0.88.0). */
  | 'pq_node_update'
  /** The node refused a wrap as classic after activation (`key_wrap_pq_required`, web 0.88.0). */
  | 'pq_required';

export interface EstablishParams {
  session: EpochSession;
  io: EpochIO;
  guard: Guard;
  channelId: number;
  epoch: number;
  self: EstablishSelf;
  /** Client-configured network (persisted-epoch key). */
  network: string;
  /** Whether another source already references this epoch (SDK `epochKnownToExist`). */
  epochKnownToExist: boolean;
  /**
   * EARLY USE — only for the first key of a brand-new channel with no other
   * member (user decision): receives a copy of our key as soon as the node
   * records it, before finality. Never set for rotations or joins.
   */
  onEarlyKey?: (k: EpochKey) => void;
  targetCount?: number;
  /**
   * The channel does not rotate: never leave an ARBITRATED epoch (`escalate`:
   * its wrap did not reach this device; `split`: nodes disagree on the winner;
   * `node_lagging`). A legacy or too low epoch is still left.
   */
  keepKey?: boolean;
  /** `keepKey`: the user confirmed replacing the key of THIS epoch (and older ones), never a later one. */
  replaceEpoch?: number;
  options?: Partial<EstablishEpochKeyOptions>;
}

/** Whether the key of `p.epoch` must stay in place ({@link EstablishParams.keepKey}). */
export function keepsKey(p: Pick<EstablishParams, 'epoch' | 'keepKey' | 'replaceEpoch'>): boolean {
  return p.keepKey === true && !(p.replaceEpoch !== undefined && p.epoch <= p.replaceEpoch);
}

export interface EstablishSelf {
  wallet: string;
  deviceId: string;
  signingAddress: string;
  encPub: Uint8Array;
  /** This device's X-Wing key when our own wrap is hybrid (web 0.88.0). */
  kemPub?: Uint8Array;
}

/** Classified result of one establishment call. */
export type EstablishResult =
  | { kind: 'key'; key: EpochKey; confirmed: boolean; adopted: boolean; uncovered: number }
  /**
   * Rotate to `nextEpoch`. `gated: true` means the SDK already consumed the
   * escalation gate for it (escalate / split / node_lagging); otherwise the
   * caller must pass `session.gate.tryEscalate` first.
   */
  | { kind: 'rotate'; nextEpoch: number; reason: string; gated: boolean }
  /** Nothing decided — call again later (the pending key / persisted epoch resume). */
  | { kind: 'pending'; reason: string }
  | { kind: 'issue'; issue: ChannelKeyIssue; reason: string; /** `elsewhere`: the epoch whose key is missing. */ epoch?: number };

/**
 * How far past a node's highest known epoch it accepts a new one (mirrors the
 * SDK's / l2-node's bound; `key_epoch_too_far` beyond it).
 */
export const NODE_EPOCH_MAX_AHEAD = 256;

/** UNIFIED CLIENT GUARD: is `epoch` within what the node accepts (`<= nodeHighest + 256`)? */
export function withinNodeBound(epoch: number, nodeHighest: number): boolean {
  return Number.isSafeInteger(epoch) && Number.isSafeInteger(nodeHighest) && nodeHighest >= 0
    && epoch <= nodeHighest + NODE_EPOCH_MAX_AHEAD;
}

/** Plan for a FLOOR-driven rotation ({@link planRotation}). */
export type RotationPlan =
  | { kind: 'done' }
  /** The floor or the target is beyond the node's bound: never trusted, nothing published. */
  | { kind: 'blocked' }
  | { kind: 'establish'; target: number };

/**
 * Target of a floor-driven rotation. The floor is NODE-supplied (channel
 * record, `channel_members_changed`): one larger than `nodeHighest + 256` is
 * never trusted (a hostile floor of 100000 on a private channel would make
 * every member open an epoch honest nodes refuse). Only keys with a VERIFIED
 * pair count as "already rotated" / as the base.
 */
export function planRotation(i: {
  floor: number;
  verifiedBase: number;
  nodeHighest: number;
  nodeState: 'none' | 'legacy' | 'arbitrated';
  persisted?: number;
}): RotationPlan {
  if (i.verifiedBase >= i.floor) return { kind: 'done' };
  if (!withinNodeBound(i.floor, i.nodeHighest)) return { kind: 'blocked' };
  let target: number;
  if (i.persisted !== undefined && i.persisted >= i.floor && i.persisted >= i.nodeHighest) target = i.persisted;
  else if (i.nodeHighest >= i.floor && i.nodeState !== 'none') target = i.nodeHighest;
  else target = Math.max(Math.max(i.nodeHighest, i.verifiedBase) + 1, i.floor);
  return withinNodeBound(target, i.nodeHighest) ? { kind: 'establish', target } : { kind: 'blocked' };
}

/** `establishEpochKey` with the client wiring; never resolves with a key it did not get from the SDK. */
export async function runEstablish(p: EstablishParams): Promise<EstablishResult> {
  const { session: s, io, guard, channelId, epoch } = p;
  if (s.isCleared) throw new AccountChangedError('establish (session cleared)');
  guard('establish start');
  const t = <T>(x: Promise<T>, label: string) => withTimeout(x, DEP_TIMEOUT_MS, label);
  // UNIFIED CLIENT GUARD: refuse locally (blocked, nothing persisted or
  // published) any plan beyond the node's bound — whatever produced it (a
  // hostile floor, a legacy move, a heal, a follow-up).
  let highest: KeyCommitmentInfo;
  try {
    highest = await t(io.getCommitment(undefined), 'highest key epoch');
  } catch {
    guard('highest key epoch');
    return { kind: 'pending', reason: 'commitment_unavailable' };
  }
  guard('highest key epoch');
  if (!withinNodeBound(epoch, highest.epoch)) {
    io.log('channel epoch: plan beyond the node bound refused locally', { channelId, epoch, nodeHighest: highest.epoch });
    return { kind: 'issue', issue: 'node', reason: 'epoch_beyond_node_bound' };
  }
  writeEstablishing(p.network, channelId, epoch, guard);
  // An AccountChangedError (guard / fatal) propagates: the session is gone,
  // nothing more is published or written for it.
  const out: EstablishEpochKeyOutcome = await establishEpochKey({
      channelId,
      epoch,
      self: p.self,
      getCommitment: (e) => t(io.getCommitment(e), 'key commitment'),
      fetchOwnWrap: (e) => t(io.fetchOwnWrap(e), 'own wrap'),
      isSelfBound: () => t(io.isSelfBound(), 'own binding'),
      listTargets: () => t(io.listTargets(), 'cover targets'),
      publish: (tg, key, keyTs, e, opts) => t(io.publish(tg, key, keyTs, e, opts), 'publish key'),
      peerCommitments: async (e) => {
        const peers = await io.peerCommitments(e);
        notePeerEvidence(s, channelId, e, peers);
        return peers;
      },
      pending: s.pending,
      newKey: io.newKey,
      now: s.now, // the LOCAL clock (also the key_ts source)
      sleep: s.sleep,
      bucket: s.bucket,
      guard,
      isFatalError: (e) => e instanceof AccountChangedError,
      // A move that is refused below must not spend the slot a confirmed one needs.
      escalationGate: keepsKey(p) ? undefined : s.gate,
      epochKnownToExist: p.epochKnownToExist,
      highestEpochSeen: s.highestSeen(channelId),
      targetCount: p.targetCount,
      log: io.log,
      onUnconfirmed: p.onEarlyKey
        ? (u) => {
          if (u.role !== 'established') { u.key.fill(0); return; } // early use: OUR first key only
          p.onEarlyKey!({ epoch: u.epoch, key: u.key, keyTs: u.keyTs, keyCommitment: u.keyCommitment });
        }
        : undefined,
      options: { confirmMode: 'final', ...(p.options ?? {}) },
  });
  guard('establish outcome');
  return classify(p, out);
}

function classify(p: EstablishParams, out: EstablishEpochKeyOutcome): EstablishResult {
  const { session: s, guard, channelId, network, io } = p;
  const done = () => clearEstablishing(network, channelId, p.epoch, guard);
  switch (out.kind) {
    case 'established':
    case 'adopted': {
      s.noteAuthEpoch(channelId, out.epoch);
      const key: EpochKey = { epoch: out.epoch, key: out.key, keyTs: out.keyTs, keyCommitment: out.keyCommitment };
      if (out.confirmed) done();
      io.log('channel epoch: key', {
        channelId, epoch: out.epoch, kind: out.kind, confirmed: out.confirmed,
        uncovered: out.kind === 'established' ? out.uncovered.length : 0,
        rejected: out.kind === 'established' ? out.rejected.length : 0,
      });
      return {
        kind: 'key', key, confirmed: out.confirmed, adopted: out.kind === 'adopted',
        uncovered: out.kind === 'established' ? out.uncovered.length : 0,
      };
    }
    case 'legacy':
      done();
      return { kind: 'rotate', nextEpoch: out.epoch + 1, reason: 'legacy', gated: false };
    case 'needs_binding':
      return { kind: 'issue', issue: 'binding', reason: 'needs_binding' };
    case 'escalate':
      done();
      if (keepsKey(p)) return { kind: 'issue', issue: 'elsewhere', reason: 'escalate', epoch: out.epoch };
      return { kind: 'rotate', nextEpoch: out.epoch + 1, reason: 'escalate', gated: true };
    case 'split':
      done();
      // This node and another one settled on different keys for good. Waiting
      // changes nothing: only a new key, which the user confirms, reaches the
      // members on both (as in desktop and mobile).
      if (keepsKey(p)) return { kind: 'issue', issue: 'elsewhere', reason: 'split', epoch: out.epoch };
      io.log('channel epoch: SPLIT across nodes, rotating', { channelId, epoch: out.epoch });
      return { kind: 'rotate', nextEpoch: out.epoch + 1, reason: 'split', gated: true };
    case 'node_lagging':
      done();
      if (out.unrecoverableHere || keepsKey(p)) return { kind: 'issue', issue: 'node', reason: 'node_lagging' };
      return { kind: 'rotate', nextEpoch: out.recoveryEpoch, reason: 'node_lagging', gated: true };
    case 'unconfirmed_exhausted':
      done();
      return { kind: 'issue', issue: 'agree', reason: `unconfirmed_exhausted:${out.lastReason}` };
    case 'waiting':
      return { kind: 'pending', reason: out.reason };
    case 'failed':
      if (out.epochTooHigh) { done(); return { kind: 'issue', issue: 'node', reason: out.reason }; }
      if (out.epochTooLow) { done(); return { kind: 'rotate', nextEpoch: out.epoch + 1, reason: out.reason, gated: false }; }
      if (out.retryable) return { kind: 'pending', reason: out.reason };
      done();
      return { kind: 'issue', issue: 'agree', reason: out.reason };
  }
}

/** Follow-up rotations allowed after one call (the escalation gate bounds them further). */
export const MAX_FOLLOW_UPS = 2;

/**
 * {@link runEstablish}, then at most {@link MAX_FOLLOW_UPS} follow-up
 * rotations when the outcome asks for one. A follow-up the SDK did not gate
 * itself (legacy, epoch too low) passes `session.gate.tryEscalate` first; a
 * refused gate ends the chain as `pending`. `allowRotate` false (a channel
 * that may not rotate) turns every follow-up into an `issue`.
 */
export async function establishWithFollowUps(
  p: EstablishParams,
  allowRotate: boolean,
): Promise<EstablishResult> {
  let cur = p;
  for (let i = 0; ; i++) {
    const r = await runEstablish(cur);
    if (r.kind !== 'rotate') return r;
    if (!allowRotate) return { kind: 'issue', issue: 'agree', reason: `no_rotation:${r.reason}` };
    if (i >= MAX_FOLLOW_UPS) return { kind: 'pending', reason: `follow_up_cap:${r.reason}` };
    if (!r.gated && !cur.session.gate.tryEscalate(cur.channelId)) {
      return { kind: 'pending', reason: `escalation_gated:${r.reason}` };
    }
    cur.io.log('channel epoch: follow-up rotation', { channelId: cur.channelId, from: cur.epoch, to: r.nextEpoch, reason: r.reason });
    // A follow-up is a rotation into a NEW epoch: never early use, never "known".
    cur = { ...cur, epoch: r.nextEpoch, epochKnownToExist: false, onEarlyKey: undefined };
  }
}

/**
 * Heal trigger decision (SDK caller contract): a channel message at OUR
 * CONFIRMED latest epoch that our key cannot decrypt means another member
 * confirmed a different key (a split the peer check could not see) → rotate.
 * Anyone can send garbage ciphertext, so the escalation gate (once per
 * channel per 10 min, shared with escalations) is what bounds it; only a
 * channel that may rotate heals, and never while an establishment runs.
 * Returns true when the caller should rotate now (the gate slot is consumed).
 */
export function shouldHeal(
  session: EpochSession,
  channelId: number,
  c: { rotationAllowed: boolean; keyConfirmed: boolean; isLatestEpoch: boolean },
): boolean {
  if (!c.rotationAllowed || !c.keyConfirmed || !c.isLatestEpoch) return false;
  if (session.isCleared || session.busy(channelId)) return false;
  return session.gate.tryEscalate(channelId);
}

/** Min spacing between two floor-driven rotations of one channel. */
export const FLOOR_ROTATION_GAP_MS = 60_000;

/**
 * Coalescing per-channel throttle for FLOOR-driven rotations (the floor comes
 * from node-supplied `channel_members_changed` events / channel records, so a
 * node can fire it at will). At most one run per channel per `gapMs`; requests
 * inside the gap collapse into ONE deferred run with the HIGHEST value seen.
 * Together with `EpochSession.run` (one in flight + one queued follow-up) this
 * bounds what a hostile or noisy node can make a client do.
 */
export class CoalescingThrottle {
  private readonly last = new Map<number, number>();
  private readonly pending = new Map<number, { value: number; timer: unknown }>();
  private readonly now: () => number;
  private readonly gapMs: number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;
  private readonly maxKeys: number;

  constructor(
    now: () => number, gapMs: number,
    setTimer: (fn: () => void, ms: number) => unknown, clearTimer: (h: unknown) => void, maxKeys = 512,
  ) {
    this.now = now;
    this.gapMs = gapMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.maxKeys = maxKeys;
  }

  /** Run now (`'run'`), or fold into the one deferred run (`'deferred'`). */
  request(id: number, value: number, run: (value: number) => void): 'run' | 'deferred' {
    const t = this.now();
    const last = this.last.get(id);
    const p = this.pending.get(id);
    if (p) {
      p.value = Math.max(p.value, value);
      return 'deferred';
    }
    if (last === undefined || t - last >= this.gapMs) {
      this.mark(id, t);
      run(value);
      return 'run';
    }
    const entry = { value, timer: undefined as unknown };
    entry.timer = this.setTimer(() => {
      this.pending.delete(id);
      this.mark(id, this.now());
      run(entry.value);
    }, this.gapMs - (t - last));
    this.pending.set(id, entry);
    return 'deferred';
  }

  private mark(id: number, t: number): void {
    this.last.delete(id);
    while (this.last.size >= this.maxKeys) {
      const first = this.last.keys().next().value;
      if (first === undefined) break;
      this.last.delete(first);
    }
    this.last.set(id, t);
  }

  /** Cancel every deferred run and forget the history (account switch). */
  clear(): void {
    for (const p of this.pending.values()) this.clearTimer(p.timer);
    this.pending.clear();
    this.last.clear();
  }
}

/**
 * {@link CoalescingThrottle} bound to the ACTIVE account: {@link reset} (on
 * account switch / disconnect) cancels every deferred run (E3) and bumps a
 * generation, so a deferred run of the previous account that still fires
 * (a timer that could not be cancelled) never rotates under the new
 * account (E4).
 */
export class AccountScopedThrottle {
  private gen = 0;
  private inner: CoalescingThrottle;
  private readonly make: () => CoalescingThrottle;

  constructor(make: () => CoalescingThrottle) {
    this.make = make;
    this.inner = make();
  }

  request(id: number, value: number, run: (value: number) => void): 'run' | 'deferred' {
    const g = this.gen;
    return this.inner.request(id, value, (v) => {
      if (g === this.gen) run(v);
    });
  }

  reset(): void {
    this.inner.clear();
    this.gen++;
    this.inner = this.make();
  }
}

/** Largest peer `key-commitment` body read (the real one is a few hundred bytes). */
export const PEER_BODY_MAX_BYTES = 16 * 1024;

/**
 * Read a response body as text, enforcing `max` WHILE streaming: the read is
 * cancelled (and throws) as soon as more than `max` bytes arrived — a peer
 * cannot make us buffer an unbounded body.
 */
export async function readBodyCapped(body: ReadableStream<Uint8Array> | null, max: number): Promise<string> {
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`peer body exceeds ${max} bytes`);
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.byteLength; }
  return new TextDecoder().decode(all);
}

/**
 * Parse a peer's `key-commitment` body. It must validate (`parseKeyCommitmentInfo`)
 * AND be for exactly the channel and epoch we asked (F5): anything else is a
 * malformed answer (counted as a FAILURE by the peer rule), never an answer.
 */
export function parsePeerCommitment(text: string, channelId: number, epoch: number): KeyCommitmentInfo {
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { body = null; }
  const info = parseKeyCommitmentInfo(body);
  if (!info || info.channel_id !== channelId || info.epoch !== epoch) throw new Error('peer key commitment: malformed');
  return info;
}

/** Expand a (URL-normalized) IPv6 literal to 8 hextets, or null. */
function expandIpv6(h: string): number[] | null {
  let s = h.replace(/^\[|\]$/g, '').toLowerCase();
  if (!s.includes(':') || s.includes('%')) return null;
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (v4) {
    const b = v4.slice(1).map(Number);
    if (b.some((x) => x > 255)) return null;
    s = s.slice(0, v4.index) + `${((b[0]! << 8) | b[1]!).toString(16)}:${((b[2]! << 8) | b[3]!).toString(16)}`;
  }
  const parts = s.split('::');
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (parts.length === 1 ? head.length !== 8 : fill < 0) return null;
  const all = [...head, ...Array(parts.length === 2 ? fill : 0).fill('0'), ...tail];
  const out = all.map((x) => (/^[0-9a-f]{1,4}$/.test(x) ? parseInt(x, 16) : NaN));
  return out.length === 8 && out.every((x) => Number.isInteger(x)) ? out : null;
}

/**
 * PEER URL RULE on top of `validateNodeUrl` (which the caller runs first):
 * additionally reject hostnames with a trailing dot, IPv4 multicast /
 * reserved (224.0.0.0/4 and above), and IPv6 ::/96 (IPv4-compatible, incl.
 * :: and ::1), 64:ff9b::/96 (NAT64 — reaches arbitrary IPv4, incl. private),
 * fec0::/10 (site-local), plus every non-global IPv6 range validateNodeUrl
 * may miss (fc00::/7, fe80::/10, ff00::/8, ::ffff:0:0/96).
 */
export function peerHostAllowed(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (u.username || u.password) return false;
  const host = u.hostname;
  if (!host || host.endsWith('.')) return false;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4 && Number(v4[1]) >= 224) return false;
  if (host.startsWith('[') || host.includes(':')) {
    const w = expandIpv6(host);
    if (!w) return false;
    if (w.slice(0, 6).every((x) => x === 0)) return false; // ::/96
    if (w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0xffff) return false; // ::ffff:0:0/96
    if (w[0] === 0x64 && w[1] === 0xff9b && w.slice(2, 6).every((x) => x === 0)) return false; // 64:ff9b::/96
    if ((w[0]! & 0xffc0) === 0xfec0) return false; // fec0::/10
    if ((w[0]! & 0xffc0) === 0xfe80) return false; // fe80::/10
    if ((w[0]! & 0xfe00) === 0xfc00) return false; // fc00::/7
    if ((w[0]! & 0xff00) === 0xff00) return false; // ff00::/8
  }
  return true;
}
