/**
 * Encrypted PRIVATE channels (P2 OECK). A private channel has a single random
 * 32-byte `channel_key` per epoch, delivered to every member device via
 * `ChannelKeyEnvelope` (0x61, channel scope) and used to XChaCha20-Poly1305-encrypt
 * each message's TEXT (mentions/reply_to/content_rating stay plaintext, spec §3.3).
 *
 * Mirrors `dmCrypto.ts` but the key is a GROUP key (shared by all members, fetched
 * author-agnostically) instead of a per-sender DM key. Only the creator/mods
 * SEED the first epoch; regular members fetch + decrypt + cover new joiners.
 *
 * Epochs are node-arbitrated (l2-node 0.143.0 `key_commitment_v1`): every new
 * epoch is established or adopted through the SDK's `establishEpochKey`
 * (wiring in `epochWiring.ts`), and every channel-scope wrap carries the key's
 * `(key_ts, key_commitment)` pair — commitment-less envelopes are refused for
 * new epochs (`key_commitment_required`). The cache stores that pair with each
 * key, so a cover at an EXISTING epoch reuses exactly the same pair.
 *
 * Keys without a known pair (restored from the key vault, or fetched from our
 * own slot for decryption) recover it from the node's commitment, verified
 * locally (`H(scope, epoch, key_ts, key) == key_commitment`; a key fetched from
 * the node itself must also come from an author-verified wrap). A key of a
 * LEGACY (pre-arbitration) epoch has no pair and is never covered by this
 * client: new members of such a channel get a key through a rotation to a new
 * arbitrated epoch instead (rotate-when-needed, gated once per channel per
 * 10 min).
 *
 * Sending waits for a FINAL key (~120 s after a rotation; the UI shows
 * "re-keying…"). Only the very first key of a brand-new channel whose only
 * member is us is used as soon as the node records it (user decision).
 */
import { createSignal } from 'solid-js';
import {
  computeChannelScope,
  keyPredatesPqActivation,
  pqRequiredAt,
  pqRotationStaggerMs,
  verifyChannelKeyWrap,
  unwrapKeyForDevice,
  KeyScopeKind,
  DeviceNeedsUpdateError,
  InvalidKemKeyError,
  randomConvKey,
  decryptDmContent,
  buildChannelEpochKeyEnvelope,
  buildEncryptedChannelMessage,
  CHANNEL_TYPE_PRIVATE,
  MemberProofCache,
  filterVerifiedMembers,
  verifyEncKeyBinding,
  computeKeyCommitment,
  keyCommitmentFromHex,
  keyCommitmentsEqual,
  encPublicKeyHex,
  xwingKeygen,
  KeyCommitmentConflictError,
  KeyEnvelopeRateLimitedError,
  KeyEnvelopeRejectedError,
  MAX_KEY_ENVELOPE_RETRY_MS,
  OgmaraClient,
  validateNodeUrl,
  acceptFetchedEnvelope,
  type ChannelKeyInfo,
  type ChannelKeyExportToken,
  type ChannelKeyPutOptions,
  type ChannelKeyPutResult,
  type MediaDescriptor,
  type KeyCommitmentInfo,
  type EpochKeyTarget,
  type VerifiedChannelKeyWrap,
} from '@ogmara/sdk';
import { decode } from '@msgpack/msgpack';
import { getClient, getKnownNodes, getClientNodeUrl } from './api';
import { getSigner, walletAddress } from './auth';
import { e2elog, withRetry } from './e2eDebug';
import {
  deviceCtx, toHex, fromHex, targetKey, toBytes, unwrapForThisDevice,
  notifyKeyringChanged, requestVaultRestore,
  type DeviceCtx, type Target, type DmDisplay,
} from './dmCrypto';
import { getSwitchGeneration, getWalletScope, registerWalletSwitchReset } from './walletScope';
import {
  AccountChangedError, CoverDeferredError, captureAccount, coverAllowed, createSerialQueue,
  establishHint, makeGuard, makeMemberVerifier, publishEach, resolveCoverTargets, getCreatorPin,
  PRIVATE_COVER_THROTTLE_MS, PUBLIC_COVER_THROTTLE_MS,
  type AccountNow, type CoverDeps, type CoverResolution, type Guard,
} from './privateCover';
import {
  EpochSession, establishWithFollowUps, collectPeerCommitments, rotationAllowed as rotationRule,
  readEstablishing, shouldHeal, withinNodeBound, withTimeout, CoalescingThrottle, FLOOR_ROTATION_GAP_MS,
  AccountScopedThrottle, readBodyCapped, parsePeerCommitment, PEER_BODY_MAX_BYTES, planRotation, peerHostAllowed, DEP_TIMEOUT_MS, MAX_PEER_NODES, PEER_TIMEOUT_MS,
  type ChannelKeyIssue, type EpochKey, type EpochIO, type EstablishResult,
} from './epochWiring';
import { clientNetwork } from './clientNetwork';
import { requestOwnRebind } from './deviceEnc';
import { rowKemPub, wrapGate, type WrapGate } from './pqNode';
import { retiredDeviceKeys } from './vault';
import { clearChannelWrapAlgs, noteChannelWrapAlg } from './wrapAlgDiag';
import {
  ChannelKeys, checkEntryCore, coverAllowedFor, cacheEarlyKey, cacheEstablishedKey, latestCandidate, isLegacyEpoch,
  decryptAndNote, rotationBase, planLegacyMove, decideSend, bytesEq, wipeInfos, EPOCH_HEADROOM, nextPrunePlan, applyPrune,
  earlyUseAlone, keepsLatestKey, waitReason,
  type KeyCheck, type PruneLevel, type PrunePlan,
} from './channelKeyCore';

// --- Key store (shared sdk-js ChannelKeyring; client rules in channelKeyCore.ts) ----------

/**
 * Channel group keys: the shared `ChannelKeyring` (slots `${scopeHex}:${epoch}`,
 * primary + alternates), bound to the account-switch generation — every put
 * passes the generation captured BEFORE its network round trip, so a key that
 * outlived its account is refused (`'stale'`) on top of the flow's guard. The
 * vault backup is signalled when a key becomes exportable (a provisional
 * early-use key only once finalised).
 */
const channelKeys = new ChannelKeys(notifyKeyringChanged, getSwitchGeneration);
const ckey = (scopeHex: string, epoch: number) => `${scopeHex}:${epoch}`;

/** The switch generation each flow's guard was captured under (see {@link captureGuard}). */
const guardGeneration = new WeakMap<Guard, number>();
/** The generation `guard` was captured under (a guard of unknown origin gets -1: every put is refused as stale). */
const genOf = (guard: Guard): number => guardGeneration.get(guard) ?? -1;

/**
 * Prepare the vault `chan` record — TWO-STEP export (`prepareExport`): the
 * keyring's union, side-effect free. Pass the token to
 * {@link commitChannelExport} ONLY after the sealed vault was published, so a
 * failed publish leaves every key exactly as it was (still evictable).
 * @throws ChannelKeyringError `vault_too_large` / `opaque_overflow` — the
 *   backup is refused, never shrunk; keyVault.ts surfaces it as "backup paused".
 */
export function prepareChannelExport(): { chan: Record<string, Uint8Array>; token: ChannelKeyExportToken; generation: number } {
  const generation = getSwitchGeneration();
  const p = channelKeys.ring.prepareExport(generation);
  return { chan: p.chan, token: p.commitToken, generation };
}
/** Mark a published export's keys persisted (no-op, logged, when it no longer applies: account switch / clear). */
export function commitChannelExport(token: ChannelKeyExportToken, generation: number): void {
  try {
    channelKeys.ring.commitExport(token, generation);
  } catch (e) {
    e2elog('keyvault: channel export commit skipped', { err: (e as Error)?.message });
  }
}
/** No channel key and no kept unknown vault entry (cheap; no export built). */
export function channelKeyringEmpty(): boolean {
  return channelKeys.empty;
}
/** Dry run of the next prune level with something to remove, from `from` on (see `planPrune`). */
export function planChannelKeyPrune(generation: number, from?: PruneLevel): PrunePlan | null {
  return nextPrunePlan(channelKeys, generation, from);
}
/**
 * Apply a USER-CONFIRMED prune plan (its dry run was shown) for the account
 * it was confirmed for (`generation`: a mismatch throws
 * `ChannelKeyringError('stale')`). Removed keys stay removed for the session
 * (the SDK skips them on re-import).
 */
export function applyChannelKeyPrune(plan: PrunePlan, generation: number): number {
  return applyPrune(channelKeys, plan, generation).removedCount;
}
/**
 * Merge a vault `chan` record into the keyring (never clobbers a held key; a
 * different key becomes an alternate; unknown names are kept verbatim). The
 * vault holds keys only (no pair, no provenance): a restored key is `vault`,
 * decrypt-only until our own slot's wrap re-verifies it (see `checkEntry`).
 * No `maxEpoch` ceiling: the record spans every channel and the node's
 * highest epoch is known per channel only (sdk-js takes one ceiling).
 */
export function importChannelKeysFromVault(rec: Record<string, Uint8Array>): number {
  return channelKeys.importFromVault(rec, getSwitchGeneration());
}

/**
 * The node's highest epoch per channel as last read in THIS account session
 * (reset on every switch / disconnect): the bound for evidence queries made
 * where no fresh read is at hand (heal, resume, queued follow-ups).
 */
const nodeHighestSeen = new Map<number, number>();
const MAX_NODE_HIGHEST_ENTRIES = 4096;
function noteNodeHighest(channelId: number, epoch: number): void {
  if (!Number.isSafeInteger(epoch) || epoch < 0) return;
  if (nodeHighestSeen.size >= MAX_NODE_HIGHEST_ENTRIES && !nodeHighestSeen.has(channelId)) nodeHighestSeen.clear();
  nodeHighestSeen.set(channelId, epoch);
}
/**
 * `maxEpoch` for trusted-key queries (UNIFIED CLIENT GUARD): the node's
 * highest epoch (last read this session, at least `atLeast`) + 256. Never
 * unbounded: a malicious member can author a verified wrap at any epoch.
 */
function evidenceBound(channelId: number, atLeast = 0): number {
  return Math.max(nodeHighestSeen.get(channelId) ?? 0, atLeast) + EPOCH_HEADROOM;
}

/**
 * Early-use keys whose establishment is still running (`${scopeHex}:${epoch}`
 * → the key + pair). Only while a slot is listed may its PROVISIONAL key be
 * sent under; when the establishment ends the key is finalised in the
 * keyring as our own (backed up, kept) and later sends re-check it.
 */
const earlyLive = new Map<string, EpochKey>();

/** Put a key into the keyring (rules: `ChannelKeyring.put`; backup signal: `ChannelKeys.put`). */
function cacheChannelKey(scopeHex: string, epoch: number, key: Uint8Array, opts: ChannelKeyPutOptions): ChannelKeyPutResult {
  return channelKeys.put(scopeHex, epoch, key, opts);
}

// --- Per-account state ----------------------------------------------------------------

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Epoch-establishment state of the ACTIVE account (pending keys, escalation
 * gate, token bucket, authenticated epochs, in-flight establishments).
 * Replaced on every account switch / disconnect and captured per flow, so a
 * flow that started under one account can never feed the next one.
 */
let session = new EpochSession(Date.now, sleep);
/** Floor-driven rotation throttle of the ACTIVE account (reset on switch: E3/E4). */
const floorThrottle = new AccountScopedThrottle(() => new CoalescingThrottle(Date.now, FLOOR_ROTATION_GAP_MS,
  (fn, ms) => setTimeout(fn, ms), (h) => clearTimeout(h as ReturnType<typeof setTimeout>)));

/** Which `(target, device)` we've wrapped the key to, per `${scopeHex}:${epoch}`. */
const wrappedToDevices = new Map<string, Set<string>>();
/** Raised by {@link noteNodeChanged}: a cover pass for the old node must not record its coverage for the new one. */
let nodeGeneration = 0;
/** Last normal / urgent cover pass per channel (see `coverAllowed`). */
const lastCover = new Map<number, { pass: number; urgent: number }>();
/** Last background adoption of a newer epoch's winner per channel, started by a send under an older key. */
const lastWinnerAdopt = new Map<number, number>();
const WINNER_ADOPT_GAP_MS = 60_000;
/** One bounded delayed retry when a pass could not fetch every member's proofs. */
const INCOMPLETE_RETRY_MS = 20_000;
const retryTimers = new Map<number, ReturnType<typeof setTimeout>>();
const retriedOnce = new Set<number>();

/**
 * Positive member-proof verdicts (SDK `MemberProofCache`), per account. REPLACED
 * (not cleared) on every wallet-scope change and on disconnect, and captured per
 * pass, so a pass that started under one account can never feed the next
 * account's cache.
 */
let proofCache = new MemberProofCache();
/** member-proofs calls run one at a time (node: 1 build in flight, 20/min per wallet). */
const proofQueue = createSerialQueue();
/** Persisted epochs already resumed in this session (`${channelId}:${epoch}`). */
const resumed = new Set<string>();
/** Authenticated clients for the other known nodes (peer commitment checks), per signer. */
const peerClients = new Map<string, { signer: unknown; network: string; client: OgmaraClient }>();

// "re-keying…" + key issues per channel, for the ACTIVE account (ChatView reads them).
const [rekeyingSig, setRekeyingSig] = createSignal<ReadonlySet<number>>(new Set());
const [issueSig, setIssueSig] = createSignal<ReadonlyMap<number, ChannelKeyIssue>>(new Map());

/** True while this account establishes / adopts a key epoch for the channel. */
export function channelRekeying(channelId: number): boolean {
  return rekeyingSig().has(channelId);
}
/** The last key problem for the channel that the user should know about, or null. */
export function channelKeyIssue(channelId: number): ChannelKeyIssue | null {
  return issueSig().get(channelId) ?? null;
}

/**
 * Member devices the last wrap pass for a channel could not wrap to because
 * they have no usable KEM key while the post-quantum gate is on (protocol
 * §8.1.6: "device needs update"), split into other members' and our own.
 */
const [needsUpdateSig, setNeedsUpdateSig] = createSignal<ReadonlyMap<number, { members: number; mine: number }>>(new Map());
export function channelDevicesNeedingUpdate(channelId: number): { members: number; mine: number } {
  return needsUpdateSig().get(channelId) ?? { members: 0, mine: 0 };
}
/** Record the devices of `targets` that can't take a wrap under `gate` (pass `s` to bind it to the account). */
function noteNeedsUpdate(s: EpochSession, channelId: number, self: string, gate: WrapGate, targets: readonly Target[]): void {
  if (s !== session) return;
  let members = 0;
  let mine = 0;
  if (gate.pqRequired) {
    for (const t of targets) {
      if (gate.hybrid && t.kemPub) continue;
      if (t.target === self) mine++;
      else members++;
    }
  }
  setNeedsUpdateSig((prev) => {
    const cur = prev.get(channelId);
    if (cur && cur.members === members && cur.mine === mine) return prev;
    const next = new Map(prev);
    next.set(channelId, { members, mine });
    return next;
  });
}
export type { ChannelKeyIssue };

function setRekeying(s: EpochSession, channelId: number, on: boolean): void {
  if (s !== session) return; // a flow of a previous account: its UI state is gone
  setRekeyingSig((prev) => {
    if (prev.has(channelId) === on) return prev;
    const next = new Set(prev);
    if (on) next.add(channelId);
    else next.delete(channelId);
    return next;
  });
}
function setIssue(s: EpochSession, channelId: number, issue: ChannelKeyIssue | null): void {
  if (s !== session) return;
  setIssueSig((prev) => {
    if ((prev.get(channelId) ?? null) === issue) return prev;
    const next = new Map(prev);
    if (issue) next.set(channelId, issue);
    else next.delete(channelId);
    return next;
  });
}

/** The epoch whose missing key each `elsewhere` notice is about: all a confirmed "new key" may replace. */
const elsewhereEpoch = new Map<number, number>();
function noteKeyElsewhere(s: EpochSession, channelId: number, epoch: number): void {
  if (s !== session) return;
  elsewhereEpoch.set(channelId, epoch);
  setIssue(s, channelId, 'elsewhere');
}
/** A usable key is here (again): drop the "this device has no key" notice. */
function clearKeyElsewhere(s: EpochSession, channelId: number): void {
  if (s === session && channelKeyIssue(channelId) === 'elsewhere') setIssue(s, channelId, null);
}

function resetCoverState(): void {
  proofCache = new MemberProofCache();
  for (const t of retryTimers.values()) clearTimeout(t);
  retryTimers.clear();
  retriedOnce.clear();
  lastCover.clear();
  lastWinnerAdopt.clear();
  peerClients.clear();
  resumed.clear();
  // Zero every pending epoch key of the departing account; in-flight calls see
  // `pending_lost` / fail their guard and publish nothing more.
  session.clear();
  session = new EpochSession(Date.now, sleep);
  setNeedsUpdateSig(new Map());
  floorThrottle.reset();
  nodeHighestSeen.clear();
  for (const k of earlyLive.values()) k.key.fill(0);
  earlyLive.clear();
  setRekeyingSig(new Set<number>());
  setIssueSig(new Map<number, ChannelKeyIssue>());
  elsewhereEpoch.clear();
}
registerWalletSwitchReset(resetCoverState);
/**
 * Defense in depth: every wallet-scope change also wipes the keyring and the
 * coverage record (disconnect already does). The keyring's generation check
 * refuses a stale flow's puts anyway; this makes sure no key of the previous
 * account is even held, decryptable or exported for the next one.
 */
function clearKeysOnSwitch(): void {
  for (const t of pqRotationTimers.values()) clearTimeout(t);
  pqRotationTimers.clear();
  channelKeys.clear();
  wrappedToDevices.clear();
}
registerWalletSwitchReset(clearKeysOnSwitch);

/**
 * The app moved to another node without a reload: what the old one said about
 * our keys, and which devices it holds wraps for, says nothing about this one.
 */
export function noteNodeChanged(): void {
  nodeGeneration++;
  channelKeys.checks.clear();
  wrappedToDevices.clear();
  lastCover.clear();
}

export function clearChannelKeyCache(): void {
  channelKeys.clear();
  for (const t of pqRotationTimers.values()) clearTimeout(t);
  pqRotationTimers.clear();
  clearChannelWrapAlgs();
  wrappedToDevices.clear();
  resetCoverState();
}

/** The live account signals the cover/establish guard compares against. */
const readAccountNow = (): AccountNow => ({
  wallet: walletAddress(),
  scope: getWalletScope(),
  signer: getSigner(),
  generation: getSwitchGeneration(),
});

/**
 * Capture the active account BEFORE any await, and return a guard that throws
 * `AccountChangedError` once it changes (wallet, scope, signer or switch
 * generation). Null when no settled account is active.
 */
function captureGuard(): { wallet: string; guard: Guard } | null {
  const captured = captureAccount(readAccountNow());
  if (!captured) return null;
  const guard = makeGuard(captured, readAccountNow);
  guardGeneration.set(guard, captured.generation);
  return { wallet: captured.wallet, guard };
}

/** Rotation is allowed only for a private-range id or a channel we hold a creator pin for (item C). */
function rotationAllowed(channelId: number): boolean {
  return rotationRule(channelId, getCreatorPin(clientNetwork(), channelId) !== undefined);
}

/** Channel type lookup for callers that could not say (fail closed: unknown → undefined). */
async function fetchIsPrivate(channelId: number): Promise<boolean | undefined> {
  try {
    const resp = await getClient().getChannel(channelId);
    const ch = resp?.channel;
    if (!ch || (ch.channel_id !== undefined && ch.channel_id !== channelId)) return undefined;
    return ch.channel_type === CHANNEL_TYPE_PRIVATE;
  } catch {
    return undefined;
  }
}

const asBytes = (v: unknown): Uint8Array | null =>
  v instanceof Uint8Array ? v : Array.isArray(v) ? Uint8Array.from(v as number[]) : null;

/** The verify-before-cover dependencies for one pass (real client, captured cache). */
function coverDepsFor(self: string, guard: Guard, isDone?: (t: Target) => boolean): CoverDeps {
  // Captured once: a switch replaces `proofCache`, and this pass must never write
  // its verdicts into the next account's cache.
  const cache = proofCache;
  return {
    self,
    guard,
    log: e2elog,
    isDone,
    resolveIsPrivate: fetchIsPrivate,
    getNetwork: () => getClient().getNetwork(),
    clientNetwork,
    listMembers: async (id) => {
      // Page through the full member set — a member we miss never gets the key and
      // permanently sees "can't decrypt", so we must not silently truncate at one page.
      const PAGE = 200;
      const members: string[] = [];
      for (let page = 1; page <= 50; page++) {
        const resp = await withRetry(
          () => getClient().getChannelMembers(id, { page, limit: PAGE }),
          'fetch channel members',
        );
        guard('member page');
        members.push(...resp.members.map((m) => m.address));
        if (resp.members.length < PAGE) break;
        if (page === 50) e2elog('channel targets: member pagination cap hit (>10k)', { channelId: id });
      }
      return members;
    },
    getEncKeys: async (address) =>
      (await withRetry(() => getClient().getEncKeys(address), 'fetch enc keys')).keys,
    // Serialized across channels; the account is re-checked when the queued call starts.
    filterVerified: (id, wallets, options) => proofQueue(() => {
      guard('member-proofs (queued)');
      return filterVerifiedMembers(getClient(), id, wallets, cache, options);
    }),
    verifyBinding: verifyEncKeyBinding,
    kemPubOf: rowKemPub,
  };
}

/**
 * The `(member, device)` set to wrap a channel key to (see `resolveCoverTargets`):
 * PRIVATE channels only cover our own wallet plus members whose signed membership
 * evidence verifies locally, and only bound enc keys (web 0.85.0, protocol §3.9.2).
 *
 * @param isPrivate the caller's view of the channel type; ignored (forced private)
 *   for a private-range id. `undefined` → looked up; still unknown → deferred.
 * @param guard the caller's account guard, captured before its first await.
 * @param isDone devices already covered for the epoch — skipped before any verification.
 */
async function getChannelTargets(
  channelId: number, isPrivate: boolean | undefined, self: string, guard: Guard,
  isDone?: (t: Target) => boolean,
): Promise<CoverResolution> {
  return resolveCoverTargets(channelId, isPrivate, coverDepsFor(self, guard, isDone));
}

/** Fetch + unwrap MY wrapped channel key for `epoch` (latest if omitted). Author is
 *  the canonical empty string — channel keys are a group key, stored author-agnostic.
 *  `guard` (the caller's account guard) runs after the fetch, BEFORE the key is
 *  cached: a key fetched for one account is never cached into another's session.
 *  The key is NOT author-verified here (decryption only: `source: 'fetch'`, or
 *  `'legacy'` for a commitment-less row); it is verified before it is ever used
 *  to send or cover (`checkEntry`). An envelope labelled with another epoch
 *  than the one asked for is refused (`acceptFetchedEnvelope`; for a "latest"
 *  fetch, the epoch the node answered for). `'missing'` too when the keyring
 *  refused it (an unprotected node-served key beyond its caps, or above
 *  `maxEpoch` = the node's highest epoch + 256). */
type FetchResult = { epoch: number } | 'missing' | 'corrupt';
async function fetchChannelKey(
  ctx: DeviceCtx, channelId: number, scope: Uint8Array, scopeHex: string, epoch: number | undefined,
  guard: Guard, maxEpoch: number,
): Promise<FetchResult> {
  let resp;
  try {
    resp = await withRetry(() => getClient().getKeyEnvelope(scopeHex, ctx.deviceId, '', epoch), 'fetch channel key');
  } catch (e) {
    guard('fetch channel key');
    e2elog('channel fetchKey: network → missing', { channelId, epoch, err: (e as Error)?.message });
    return 'missing';
  }
  guard('fetch channel key');
  if (!resp.envelope) return 'missing';
  try {
    const env = resp.envelope;
    const requested = epoch ?? resp.epoch;
    if (!acceptFetchedEnvelope(requested ?? -1, env.epoch)) return 'missing';
    const ep = env.epoch;
    if (ep < 1) return 'corrupt';
    // Dispatch on wrap_alg (absent = classic, salt = channel scope; 1 = X-Wing,
    // bound to scope, kind, epoch and OUR device id). Never falls back.
    const key = await unwrapForThisDevice(
      ctx,
      {
        ephPub: fromHex(env.eph_pub),
        nonce: fromHex(env.nonce),
        wrapped: fromHex(env.wrapped),
        wrapAlg: env.wrap_alg ?? null,
        kemCt: typeof env.kem_ct === 'string' ? fromHex(env.kem_ct) : null,
      },
      { keyScope: scope, scopeKind: KeyScopeKind.Channel, epoch: ep, deviceId: ctx.deviceId },
    );
    noteChannelWrapAlg(scopeHex, ep, env.wrap_alg);
    let pair: { keyTs: number; commitment: Uint8Array } | undefined;
    if (env.key_commitment != null || env.key_ts != null) {
      const c = typeof env.key_commitment === 'string' ? keyCommitmentFromHex(env.key_commitment) : null;
      if (!c || !Number.isSafeInteger(env.key_ts) || (env.key_ts as number) < 0) {
        key.fill(0);
        return 'corrupt';
      }
      pair = { keyTs: env.key_ts as number, commitment: c };
    }
    // A node-served pair is only PAIR-consistent (re-hashed by the keyring), never author-verified.
    const r = cacheChannelKey(scopeHex, ep, key, pair
      ? { source: 'fetch', pair, verified: true, maxEpoch, generation: genOf(guard) }
      : { source: 'legacy', maxEpoch, generation: genOf(guard) });
    key.fill(0);
    if (r === 'invalid') return 'corrupt';
    if (r === 'stale') return 'missing'; // the account changed: nothing was cached for it
    if (r === 'refused' && !channelKeys.ring.holds(scopeHex, ep)) return 'missing';
    // The channel's latest key arrived (a send re-checks it); an old one changes nothing.
    if (ep >= (nodeHighestSeen.get(channelId) ?? Infinity)) clearKeyElsewhere(session, channelId);
    return { epoch: ep };
  } catch (e) {
    e2elog('channel fetchKey: unwrap FAILED → corrupt', { channelId, epoch, err: (e as Error)?.message });
    return 'corrupt';
  }
}

/**
 * `verifyChannelKeyWrap`, and when only the UNWRAP failed, again with each of
 * this account's retired device keys (web 0.88.1, mobile 0.62.0 security audit
 * W2): a wrap made to this device before a device-key rotation must keep
 * verifying — the node's slot for (device, epoch) already holds it, so nobody
 * re-wraps to the new key. Retired keys are wiped after use; no other check
 * is relaxed.
 */
async function verifyChannelKeyWrapAnyKey(
  env: Parameters<typeof verifyChannelKeyWrap>[0],
  ctx: Parameters<typeof verifyChannelKeyWrap>[1],
): Promise<Awaited<ReturnType<typeof verifyChannelKeyWrap>>> {
  const v = await verifyChannelKeyWrap(env, ctx);
  if (v.ok || v.reason !== 'unwrap_failed') return v;
  const retired = await retiredDeviceKeys().catch(() => ({ encPrivs: [] as Uint8Array[], kemSeeds: [] as Uint8Array[] }));
  try {
    // Classic wraps open with an old enc key; hybrid ones need only the seed.
    for (const encPriv of retired.encPrivs) {
      const r = await verifyChannelKeyWrap(env, { ...ctx, encPriv, kemSeed: undefined });
      if (r.ok) return r;
    }
    for (const kemSeed of retired.kemSeeds) {
      const r = await verifyChannelKeyWrap(env, { ...ctx, kemSeed });
      if (r.ok) return r;
    }
    return v;
  } finally {
    for (const b of [...retired.encPrivs, ...retired.kemSeeds]) b.fill(0);
  }
}

/**
 * Our own slot's wrap, author-verified — the SDK's `makeOwnWrapFetcher`,
 * composed here so a wrap from before a device-key rotation still verifies
 * (retired-key fallback, web 0.88.1).
 */
function ownWrapFetcher(
  ctx: DeviceCtx, channelId: number, network: string, isVerifiedMember: (w: string) => Promise<boolean>,
): (epoch: number) => Promise<VerifiedChannelKeyWrap | null> {
  const scopeHex = toHex(computeChannelScope(channelId));
  const vctx = {
    self: ctx.wallet, deviceId: ctx.deviceId, network, channelId, encPriv: ctx.encPriv,
    kemSeed: ctx.kemSeed ?? undefined, isVerifiedMember,
  };
  return async (epoch: number) => {
    // Re-read the client per call: a node switch resets it.
    const resp = await getClient().getKeyEnvelope(scopeHex, ctx.deviceId, '', epoch, { proof: true });
    if (!resp.envelope) return null;
    const v = await verifyChannelKeyWrapAnyKey(resp.envelope, { ...vctx, epoch });
    if (!v.ok) {
      e2elog('channel own wrap rejected', { channelId, reason: v.reason });
      return null;
    }
    noteChannelWrapAlg(scopeHex, epoch, resp.envelope.wrap_alg);
    return v.wrap;
  };
}

/** The node network, required to equal the client-configured one (else null: fail closed). */
async function checkedNodeNetwork(guard: Guard): Promise<string | null> {
  let network: string;
  try {
    network = await getClient().getNetwork();
  } catch {
    guard('network');
    return null;
  }
  guard('network');
  if (network !== clientNetwork()) {
    e2elog('channel key: node network differs from the client network — skipped');
    return null;
  }
  return network;
}

/**
 * Check the slot's primary key against the node's commitment for its epoch
 * (rules: `checkEntryCore`). A node-served or vault-restored key needs an
 * author-verified wrap of our own slot AND the node's winner (then it is
 * re-put as `wrap`); it never takes the "old node / lagging / legacy"
 * fallbacks (W2). Results for a not-yet-final key are reused for
 * `CHECK_TTL_MS` (client check state, bound to the key's bytes).
 */
async function checkEntry(
  ctx: DeviceCtx, channelId: number, scope: Uint8Array, scopeHex: string, epoch: number,
  hint: boolean | undefined, guard: Guard, maxEpoch: number,
): Promise<KeyCheck> {
  const p = channelKeys.primary(scopeHex, epoch);
  if (!p) return 'unverified';
  try {
    if (!(p.trusted && p.final)) {
      const hit = channelKeys.checks.cached(scopeHex, epoch, p.key, Date.now());
      if (hit) return hit;
    }
    const s = session;
    const result = await checkEntryCore(channelKeys, scopeHex, scope, epoch, {
      getCommitment: (e) => withTimeout(getClient().getKeyCommitment(channelId, e), DEP_TIMEOUT_MS, 'key commitment'),
      verifyOwnWrap: async (e) => {
        const network = await checkedNodeNetwork(guard);
        if (!network) return null;
        const verifier = makeMemberVerifier(channelId, hint, coverDepsFor(ctx.wallet, guard));
        return withTimeout(ownWrapFetcher(ctx, channelId, network, verifier)(e), DEP_TIMEOUT_MS, 'own wrap');
      },
      noteAuth: (e) => s.noteAuthEpoch(channelId, e),
      self: ctx.wallet,
      maxEpoch,
    }, guard, genOf(guard));
    guard('key check');
    channelKeys.checks.record(scopeHex, epoch, p.key, Date.now(), result);
    if (result === 'sendable') clearKeyElsewhere(s, channelId);
    return result;
  } finally {
    p.key.fill(0);
  }
}

/** Thrown inside a cover pass when the node says our key is not the epoch's winner. */
class CoverConflictError extends Error {
  constructor() {
    super('cached key is not the epoch winner (409)');
    this.name = 'CoverConflictError';
  }
}

/** Publish one cover envelope: 429 waits `retry_after_ms` (≤ one window) and retries the SAME bytes. */
async function publishCover(envelope: Uint8Array, guard: Guard): Promise<'covered' | { rejected: string }> {
  for (let attempt = 0; ; attempt++) {
    guard('publish channel key');
    try {
      await withTimeout(getClient().publishChannelKeyEnvelope(envelope), DEP_TIMEOUT_MS, 'publish channel key');
      return 'covered';
    } catch (e) {
      guard('publish channel key');
      if (e instanceof KeyEnvelopeRateLimitedError && attempt < 3) {
        await sleep(Math.min(Math.max(e.retryAfterMs, 1), MAX_KEY_ENVELOPE_RETRY_MS));
        continue;
      }
      if (e instanceof KeyCommitmentConflictError) throw new CoverConflictError();
      if (e instanceof KeyEnvelopeRejectedError) {
        e2elog('channel cover: target rejected by the node (skipped)', { code: e.code.slice(0, 64) });
        return { rejected: e.code };
      }
      throw e; // transient / repeated 429: the next pass retries
    }
  }
}

/**
 * Cover new member devices at an EXISTING epoch with the SAME `(key_ts,
 * key_commitment)` pair the key was established with (strict policy: the SDK
 * builder computes the commitment from the key). Guarded at every step.
 */
async function wrapKeyToMembers(
  ctx: DeviceCtx, channelId: number, scopeHex: string,
  entry: ChannelKeyInfo, epoch: number, targets: Target[], guard: Guard,
): Promise<void> {
  const meta = entry.pair;
  if (!meta) return;
  const s = session;
  // Throws PqNodeMismatchError: nothing is wrapped on a node that disagrees on activation.
  const gate = await wrapGate();
  guard('wrap gate');
  noteNeedsUpdate(s, channelId, ctx.wallet, gate, targets);
  const nodeGen = nodeGeneration;
  const covered = wrappedToDevices.get(ckey(scopeHex, epoch)) ?? new Set<string>();
  try {
    await publishEach(
      targets,
      guard,
      async (tg) => {
        await s.bucket.take();
        guard('cover rate bucket');
        try {
          return await buildChannelEpochKeyEnvelope(ctx.signer!, {
            channelId, epoch, key: entry.key, keyTs: meta.keyTs,
            target: tg.target, deviceId: tg.deviceId, encPub: fromHex(tg.encPub),
            kemPub: gate.hybrid ? tg.kemPub : undefined,
            network: clientNetwork(), pqRequired: gate.pqRequired,
          });
        } catch (e) {
          // No usable KEM key after activation: skip this device (it needs an
          // app update), never wrap it classic, never retry it in a loop.
          if (e instanceof DeviceNeedsUpdateError || e instanceof InvalidKemKeyError) {
            e2elog('channel cover: device needs update (skipped)', { channelId, why: e.name });
            return null;
          }
          throw e;
        }
      },
      async (envelope) => {
        // A permanently rejected target counts as done for this epoch (retrying
        // the same envelope cannot help); anything else propagates.
        const r = await publishCover(envelope, guard);
        // The node refuses a classic wrap after activation: surface it as a
        // key issue (never re-sent classic, never retried in a loop).
        if (r !== 'covered' && r.rejected === 'key_wrap_pq_required') setIssue(s, channelId, 'pq_required');
      },
      (tg) => covered.add(targetKey(tg)),
    );
  } catch (e) {
    if (e instanceof CoverConflictError) {
      // Our key lost this epoch: never cover or send with it again until a
      // fresh check says otherwise; the next send or cover re-checks and adopts
      // the winner. The keyring never lowers a key, so "lost" is client state.
      let same = true;
      try { guard('cover conflict'); } catch { same = false; }
      if (same) channelKeys.checks.markLost(scopeHex, epoch, entry.key);
    }
    throw e;
  } finally {
    // Record what WAS published even when a later target failed — unless the
    // account changed, in which case nothing is written for the new account.
    let same = true;
    try { guard('record coverage'); } catch { same = false; }
    if (same && nodeGeneration === nodeGen) wrappedToDevices.set(ckey(scopeHex, epoch), covered);
  }
}

// --- Epoch establishment (SDK protocol) --------------------------------------------------

/**
 * Readers for up to {@link MAX_PEER_NODES} OTHER nodes (PEER URL RULE): only
 * the user's known nodes, validated with `validateNodeUrl` WITHOUT private
 * hosts (loopback / RFC1918 / link-local / .local literals are rejected), the
 * current node excluded, and the commitment read with `redirect: 'error'` —
 * a peer can never bounce the authenticated request elsewhere. Non-2xx throws
 * `API error (NNN)` so `collectPeerCommitments` applies the peer rule.
 */
function peerReaders(ctx: DeviceCtx, channelId: number): Array<(epoch: number) => Promise<KeyCommitmentInfo>> {
  const signer = ctx.signer;
  if (!signer) return [];
  const norm = (u: string) => u.replace(/\/+$/, '').toLowerCase();
  const current = norm(getClientNodeUrl() || '');
  const urls: string[] = [];
  for (const raw of getKnownNodes()) {
    const u = typeof raw === 'string' ? validateNodeUrl(raw) : null;
    if (!u || !peerHostAllowed(u) || norm(u) === current || urls.some((x) => norm(x) === norm(u))) continue;
    urls.push(u.replace(/\/+$/, ''));
    if (urls.length >= MAX_PEER_NODES) break;
  }
  return urls.map((u) => {
    let pc = peerClients.get(u);
    // Keyed by the configured network too: a client built before the network
    // was pinned carries no (or another) `expectedNetwork` (audit N12).
    if (!pc || pc.signer !== signer || pc.network !== clientNetwork()) {
      // A peer reporting another network than the configured one is refused (web 0.88.0).
      pc = {
        signer, network: clientNetwork(),
        client: new OgmaraClient({ nodeUrl: u, timeout: PEER_TIMEOUT_MS, expectedNetwork: clientNetwork() }).withSigner(signer),
      };
      peerClients.set(u, pc);
    }
    const client = pc.client;
    return async (epoch: number) => {
      const path = `/api/v1/channels/${channelId}/key-commitment`;
      const headers = await client.authHeaders('GET', path);
      const resp = await fetch(`${u}${path}?epoch=${epoch}`, {
        headers: { ...headers }, redirect: 'error', cache: 'no-store',
        signal: AbortSignal.timeout(PEER_TIMEOUT_MS),
      });
      if (!resp.ok) {
        await resp.body?.cancel().catch(() => undefined);
        throw new Error(`API error (${resp.status}): peer key commitment`);
      }
      return parsePeerCommitment(await readBodyCapped(resp.body, PEER_BODY_MAX_BYTES), channelId, epoch);
    };
  });
}

/** The SDK protocol's I/O for one establishment, bound to the real client. */
function makeIO(
  ctx: DeviceCtx, channelId: number, scopeHex: string, hint: boolean | undefined, guard: Guard, network: string,
  gate: WrapGate,
): EpochIO {
  const verifier = makeMemberVerifier(channelId, hint, coverDepsFor(ctx.wallet, guard));
  const encPubHex = encPublicKeyHex(ctx.encPriv).toLowerCase();
  const myDevice = ctx.deviceId.toLowerCase();
  const ioSession = session;
  return {
    getCommitment: (e) => getClient().getKeyCommitment(channelId, e),
    fetchOwnWrap: ownWrapFetcher(ctx, channelId, network, verifier),
    isSelfBound: async () => {
      const { keys } = await getClient().getEncKeys(ctx.wallet);
      guard('own binding');
      const row = keys.find((k) => (k.device_id ?? '').toLowerCase() === myDevice
        && (k.enc_pub ?? '').toLowerCase() === encPubHex);
      return !!row && (await verifyEncKeyBinding(row, ctx.wallet, network)).status === 'bound';
    },
    listTargets: async () => {
      const { targets, incomplete } = await getChannelTargets(channelId, hint, ctx.wallet, guard);
      if (incomplete) scheduleIncompleteRetry(channelId, hint);
      noteNeedsUpdate(ioSession, channelId, ctx.wallet, gate, targets);
      const out: EpochKeyTarget[] = [];
      for (const t of targets) {
        if (!/^[0-9a-fA-F]{64}$/.test(t.encPub)) continue;
        out.push({
          target: t.target, deviceId: t.deviceId.toLowerCase(), encPub: fromHex(t.encPub),
          kemPub: gate.hybrid ? t.kemPub : undefined,
        });
      }
      return out;
    },
    // A NEW envelope (fresh timestamp → new msg_id) on every call, per the SDK contract.
    publish: async (tg, key, keyTs, epoch) => {
      guard('wrap');
      // DeviceNeedsUpdateError / InvalidKemKeyError are reported by the SDK as
      // rejected targets (never retried, never wrapped classic).
      const bytes = await buildChannelEpochKeyEnvelope(ctx.signer!, {
        channelId, epoch, key, keyTs, target: tg.target, deviceId: tg.deviceId, encPub: tg.encPub,
        kemPub: gate.hybrid ? tg.kemPub : undefined,
        network: clientNetwork(), pqRequired: gate.pqRequired,
      });
      guard('publish channel key');
      const r = await getClient().publishChannelKeyEnvelope(bytes);
      guard('publish channel key');
      if (r.status !== 'duplicate') {
        const k = ckey(scopeHex, epoch);
        const set = wrappedToDevices.get(k) ?? new Set<string>();
        set.add(`${tg.target}:${tg.deviceId}`);
        wrappedToDevices.set(k, set);
      }
      return r;
    },
    peerCommitments: (e) => collectPeerCommitments(e, peerReaders(ctx, channelId), e2elog),
    newKey: randomConvKey,
    log: e2elog,
  };
}

interface EstablishOpts {
  hint: boolean | undefined;
  purpose: 'seed' | 'rotate' | 'heal' | 'adopt';
  /** Another source references this epoch (SDK `epochKnownToExist`). */
  knownToExist: boolean;
  /** The user confirmed a new key in place of the one of this epoch ({@link createNewChannelKey}). */
  replaceEpoch?: number;
  /** EARLY USE: only for the first key of a brand-new channel with no other member. */
  onEarlyKey?: (k: EpochKey) => void;
}

/**
 * Start (or join) THE in-flight establishment for a channel: `establishEpochKey`
 * with follow-up rotations (bounded by the escalation gate), then cache the
 * key with its pair, surface issues and kick a cover pass. Never throws;
 * resolves null when the account changed or the network did not match.
 *
 * A request for a HIGHER epoch while one runs (a kick during an adopt/seed,
 * N3) is queued as ONE follow-up (`EpochSession.run`); when it starts it is
 * skipped if a confirmed key with a verified pair at or above it exists by then.
 */
function establishOnce(
  ctx: DeviceCtx, guard: Guard, channelId: number, epoch: number, opts: EstablishOpts,
): Promise<EstablishResult | null> {
  const s = session;
  return s.run(channelId, epoch, async (ep) => {
    const scope = computeChannelScope(channelId);
    const scopeHex = toHex(scope);
    // Still needed? (a queued follow-up may have been overtaken; a confirmed new
    // key was checked by its caller, and a key the node refused counts here too)
    if (opts.purpose !== 'adopt' && opts.replaceEpoch === undefined && rotationBase(channelKeys, scopeHex, true, evidenceBound(channelId, ep)) >= ep) return null;
    /** Early-use slots this run made live (finalised in `finally`). */
    const myEarly: string[] = [];
    setRekeying(s, channelId, true);
    setIssue(s, channelId, null);
    try {
      const network = await checkedNodeNetwork(guard);
      if (!network) return null;
      const signer = ctx.signer;
      if (!signer) return null;
      // Decided once, before anything is published: a node that disagrees on
      // the activation time gets no wrap (and no retry loop).
      let gate: WrapGate;
      try {
        gate = await wrapGate();
      } catch (e) {
        guard('wrap gate');
        e2elog('channel epoch: wrap gate refused on this node — not establishing', {
          channelId, why: (e as Error)?.name,
        });
        const name = (e as Error)?.name;
        if (name === 'PqNodeMismatchError') setIssue(s, channelId, 'pq_mismatch');
        else if (name === 'PqNodeNeedsUpdateError') setIssue(s, channelId, 'pq_node_update');
        return null;
      }
      guard('wrap gate');
      const io = makeIO(ctx, channelId, scopeHex, opts.hint, guard, network, gate);
      // Our own wrap is hybrid when the node takes hybrid wraps and this device
      // has a KEM key (fetchOwnWrap then opens it with our seed).
      const selfKemPub = gate.hybrid && ctx.kemSeed ? xwingKeygen(ctx.kemSeed) : undefined;
      // Public channels never rotate, and keep the key of an arbitrated epoch: a
      // new one, only because it did not reach THIS device, would lock every
      // member out until it is delivered. A public SEED may still leave a legacy
      // or too low epoch (any member may seed a public channel).
      const rotates = rotationAllowed(channelId);
      const allowRotate = rotates || opts.purpose === 'seed';
      const r = await establishWithFollowUps({
        session: s, io, guard, channelId, epoch: ep,
        self: {
          wallet: ctx.wallet,
          deviceId: ctx.deviceId.toLowerCase(),
          signingAddress: signer.signingAddress,
          encPub: fromHex(encPublicKeyHex(ctx.encPriv)),
          kemPub: selfKemPub,
        },
        network: clientNetwork(),
        keepKey: !rotates,
        replaceEpoch: opts.replaceEpoch,
        // A key we HOLD at this epoch proves it exists (for THIS epoch only).
        epochKnownToExist: opts.knownToExist || channelKeys.ring.holds(scopeHex, ep),
        onEarlyKey: opts.onEarlyKey
          ? (k) => {
            const key = cacheEarlyKey(channelKeys, scopeHex, k, guard, genOf(guard));
            if (key) {
              const slot = ckey(scopeHex, k.epoch);
              earlyLive.get(slot)?.key.fill(0);
              earlyLive.set(slot, { epoch: k.epoch, key: key.slice(), keyTs: k.keyTs, keyCommitment: k.keyCommitment.slice() });
              myEarly.push(slot);
              opts.onEarlyKey!({ ...k, key });
            }
          }
          : undefined,
      }, allowRotate);
      if (r.kind === 'key') {
        const stored = cacheEstablishedKey(channelKeys, scopeHex, r.key, r.confirmed, guard, genOf(guard));
        if (stored === 'invalid' || stored === 'stale') {
          e2elog('channel epoch: established key not stored', { channelId, epoch: r.key.epoch, result: stored });
        } else if (r.confirmed) {
          clearKeyElsewhere(s, channelId); // a send during this run may have set it
        }
        if (stored === 'conflict') {
          // A DIFFERENT final verified key is already held at this epoch: both are
          // kept (decryptable + backed up); rotate away from the split epoch, gated.
          e2elog('channel epoch: different key already held at this epoch (kept both)', { channelId, epoch: r.key.epoch });
          if (rotationAllowed(channelId) && s.gate.tryEscalate(channelId)) {
            void establishOnce(ctx, guard, channelId, r.key.epoch + 1, { hint: true, purpose: 'heal', knownToExist: false });
          }
        }
        if (r.adopted) {
          // We don't know which devices hold the adopted key; let a cover pass wrap
          // it to any device still uncovered (covered ones answer already_present).
          wrappedToDevices.delete(ckey(scopeHex, r.key.epoch));
          void coverChannelMembers(channelId, opts.hint, { urgent: true });
        } else if (r.uncovered > 0) {
          void coverChannelMembers(channelId, opts.hint, { urgent: true });
        }
      } else if (r.kind === 'issue') {
        guard('establish result');
        if (r.issue === 'elsewhere') noteKeyElsewhere(s, channelId, r.epoch ?? ep);
        else setIssue(s, channelId, r.issue);
        e2elog('channel epoch: issue', { channelId, epoch: ep, issue: r.issue, reason: r.reason });
        // Nobody can hand the key to a device without a bound encryption key either.
        if (r.issue === 'binding' || r.issue === 'elsewhere') requestOwnRebind(ctx.wallet);
      } else {
        guard('establish result');
        e2elog('channel epoch: not decided yet', { channelId, epoch: ep, result: r.kind, reason: 'reason' in r ? r.reason : '' });
      }
      return r;
    } catch (e) {
      if (!(e instanceof AccountChangedError)) {
        e2elog('channel epoch: establishment failed', { channelId, epoch: ep, err: (e as Error)?.message });
      }
      return null;
    } finally {
      // The early-use window ends with the establishment: later sends re-check
      // the key (FINAL only). A key that is still provisional is finalised as
      // OUR OWN key (trusted, not final) so it is kept and backed up — messages
      // were sent under it — and a winner that differs outranks it once final.
      // After an account change the put is refused ('stale') and nothing moves.
      for (const slot of myEarly) {
        const k = earlyLive.get(slot);
        if (!k) continue; // cleared by an account switch
        earlyLive.delete(slot);
        const held = channelKeys.ring.entriesAt(scopeHex, k.epoch);
        if (held.some((x) => x.provisional && bytesEq(x.key, k.key))) {
          channelKeys.put(scopeHex, k.epoch, k.key, {
            source: 'establish', verified: true, provisional: false,
            pair: { keyTs: k.keyTs, commitment: k.keyCommitment }, generation: genOf(guard),
          });
        }
        wipeInfos(held);
        k.key.fill(0);
      }
      setRekeying(s, channelId, false);
    }
  });
}

/**
 * Capture the account, then load the device context, and confirm the context
 * belongs to the captured account (deviceCtx itself awaits).
 */
async function guardedCtx(): Promise<{ ctx: DeviceCtx; guard: Guard } | null> {
  const cap = captureGuard();
  if (!cap) return null;
  const ctx = await deviceCtx();
  if (!ctx || ctx.wallet !== cap.wallet) return null;
  try {
    cap.guard('device context');
  } catch {
    return null;
  }
  return { ctx, guard: cap.guard };
}

/**
 * Resume an epoch this account was establishing when it last stopped (the
 * persisted epoch number, never the key): the SDK finds a winner our device
 * signed in our own slot and finishes covering with it. No-op when we already
 * hold a key at or above it, or an establishment is running.
 */
function resumePersisted(
  ctx: DeviceCtx, guard: Guard, channelId: number, scopeHex: string, hint: boolean | undefined,
): boolean {
  const persisted = readEstablishing(clientNetwork(), channelId);
  if (persisted === undefined || session.busy(channelId)) return false;
  // Trusted epochs only: a raw held key (hostile / laundered) at or above the
  // persisted epoch must not cancel the resume.
  if (rotationBase(channelKeys, scopeHex, false, evidenceBound(channelId, persisted)) >= persisted) return false;
  // Once per (channel, epoch) per session: a resume that cannot finish here
  // (node down, gated) must not keep every send in "re-keying"; the epoch
  // stays persisted for the next start.
  const rk = `${channelId}:${persisted}`;
  if (resumed.has(rk)) return false;
  if (resumed.size >= 1024) resumed.clear();
  resumed.add(rk);
  const rotate = rotationAllowed(channelId);
  e2elog('channel epoch: resuming persisted epoch', { channelId, epoch: persisted });
  void establishOnce(ctx, guard, channelId, persisted, {
    hint: rotate ? true : establishHint('seed', channelId, hint),
    purpose: rotate ? 'rotate' : 'seed',
    knownToExist: false,
  });
  return true;
}

/** One delayed retry after a pass that could not fetch every member's proofs. */
function scheduleIncompleteRetry(channelId: number, isPrivate: boolean | undefined): void {
  if (retryTimers.has(channelId) || retriedOnce.has(channelId)) return;
  retriedOnce.add(channelId);
  retryTimers.set(channelId, setTimeout(() => {
    retryTimers.delete(channelId);
    const last = lastCover.get(channelId);
    if (last) lastCover.set(channelId, { ...last, pass: 0 });
    void coverChannelMembers(channelId, isPrivate);
  }, INCOMPLETE_RETRY_MS));
}

/** Wrap the current channel key to any member device we haven't covered yet
 *  (new joiners), at the key's EXISTING epoch with its stored pair.
 *
 *  Throttled per channel: 60 s when the channel is (or may be) private — each
 *  pass may call member-proofs — 10 s for a known-public one. `urgent` (a
 *  membership-change event) bypasses that, bounded to one pass per 5 s.
 *
 *  A key of a LEGACY epoch cannot be covered (no pair): on a channel that may
 *  rotate, a missing member triggers a rotation to a new arbitrated epoch
 *  instead, at most once per channel per 10 min (escalation gate).
 *
 *  @param isPrivate the channel type as the caller knows it (`undefined` =
 *    unknown → looked up; a still-unknown type defers the cover). PRIVATE
 *    channels cover only members whose membership verifies (§3.9.2). */
export async function coverChannelMembers(
  channelId: number, isPrivate?: boolean, opts?: { urgent?: boolean },
): Promise<void> {
  const hint = establishHint('seed', channelId, isPrivate);
  const urgent = opts?.urgent === true;
  const g = await guardedCtx();
  if (!g) return;
  const { ctx, guard } = g;
  const now = Date.now();
  const last = lastCover.get(channelId) ?? { pass: 0, urgent: 0 };
  if (!coverAllowed(now, last, hint, urgent)) return;
  lastCover.set(channelId, urgent ? { pass: now, urgent: now } : { ...last, pass: now });
  const scope = computeChannelScope(channelId);
  const scopeHex = toHex(scope);
  try {
    resumePersisted(ctx, guard, channelId, scopeHex, hint);
    // Cover at the highest epoch we hold up to the node's highest + 256 (a
    // hostile key above that is never chosen).
    const hi = await nodeHighest(channelId, guard);
    const bound = hi ? hi.epoch + EPOCH_HEADROOM : evidenceBound(channelId);
    let latest = latestCandidate(channelKeys, scopeHex, bound);
    if (!latest) {
      const fetched = await fetchChannelKey(ctx, channelId, scope, scopeHex, undefined, guard, bound);
      if (typeof fetched === 'string') return; // I don't have the key myself yet
      latest = latestCandidate(channelKeys, scopeHex, bound);
      if (!latest) return;
    }
    const epoch = latest.epoch;
    latest.key.fill(0);
    // Post-quantum activation rotation, opened / background trigger: judged
    // on the TRUSTED FINAL key only; staggered, re-checked after the wait; a
    // pre-activation key is not covered meanwhile.
    const tf = trustedFinalKey(scopeHex, bound);
    if (tf && predatesPqActivation(channelId, tf.keyTs)) {
      schedulePqRotation(ctx.wallet, channelId, scope, isPrivate);
      return;
    }
    const done = wrappedToDevices.get(ckey(scopeHex, epoch)) ?? new Set<string>();
    const { targets, incomplete } = await getChannelTargets(
      channelId, hint, ctx.wallet, guard, (t) => done.has(targetKey(t)),
    );
    const missing = targets.filter((t) => !done.has(targetKey(t)));
    if (missing.length > 0) {
      const st = await checkEntry(ctx, channelId, scope, scopeHex, epoch, hint, guard, bound);
      const entry = channelKeys.primary(scopeHex, epoch);
      try {
        if (!entry) {
          e2elog('channel cover skipped: key no longer held', { channelId, epoch });
        } else if (entry.pair && predatesPqActivation(channelId, entry.pair.keyTs)) {
          // A pre-activation key that is not (yet) trusted-final escaped the
          // check above; it must not reach new devices either. (A legacy entry
          // has no pair and falls through to the rotate branch below.)
          e2elog('channel cover skipped: key predates PQ activation', { channelId, epoch });
        } else if (coverAllowedFor(st, entry) && !channelKeys.needsCheck(scopeHex, epoch, entry.key)) {
          await wrapKeyToMembers(ctx, channelId, scopeHex, entry, epoch, missing, guard);
          e2elog('channel cover: wrapped to new devices', { channelId, count: missing.length });
        } else if (isLegacyEpoch(channelKeys, scopeHex, epoch, entry) && rotationAllowed(channelId) && !session.busy(channelId)) {
          // Rotate-when-needed: a legacy epoch has no commitment pair to cover with.
          const target = await legacyMoveTarget(channelId, scopeHex, guard, true);
          if (target !== null) {
            e2elog('channel cover: legacy epoch, rotating so new members get a key', { channelId, epoch, target });
            void establishOnce(ctx, guard, channelId, target, { hint: true, purpose: 'rotate', knownToExist: false });
          }
        } else {
          e2elog('channel cover skipped: key not confirmed as the epoch winner', { channelId, epoch, check: st });
        }
      } finally {
        entry?.key.fill(0);
      }
    }
    if (incomplete) scheduleIncompleteRetry(channelId, isPrivate);
    else retriedOnce.delete(channelId);
  } catch (e) {
    if (e instanceof AccountChangedError) {
      // The maps were (or will be) cleared for the new account; touch nothing.
      e2elog('channel cover aborted: account changed', { channelId });
      return;
    }
    if (e instanceof CoverDeferredError) {
      // Keep the throttle (W3): retrying immediately only repeats the lookup.
      e2elog('channel cover deferred', { channelId, reason: e.message });
      return;
    }
    // Allow a retry after the PUBLIC gap, never a tight loop.
    const gap = hint === false ? PUBLIC_COVER_THROTTLE_MS : PRIVATE_COVER_THROTTLE_MS;
    const cur = lastCover.get(channelId) ?? last;
    lastCover.set(channelId, { ...cur, pass: now - gap + PUBLIC_COVER_THROTTLE_MS });
    e2elog('channel cover skipped', { channelId, err: (e as Error)?.message });
  }
}

/**
 * The latest key we hold up to `maxEpoch` (node highest + 256), else the one
 * the node serves from our slot (then held as `fetch` / `legacy`), or null.
 * Any key: NOT a send key — the send decision is `decideSend`.
 */
async function sendCandidate(
  ctx: DeviceCtx, channelId: number, scope: Uint8Array, scopeHex: string, guard: Guard, maxEpoch: number,
): Promise<ChannelKeyInfo & { epoch: number } | null> {
  const held = latestCandidate(channelKeys, scopeHex, maxEpoch);
  if (held) return held;
  const fetched = await fetchChannelKey(ctx, channelId, scope, scopeHex, undefined, guard, maxEpoch);
  return typeof fetched === 'string' ? null : latestCandidate(channelKeys, scopeHex, maxEpoch);
}

/**
 * Target of a gated move off a legacy epoch (`planLegacyMove`): max(verified
 * base, node highest, authenticated highest) + 1, the gate consumed last.
 */
async function legacyMoveTarget(channelId: number, scopeHex: string, guard: Guard, allowed: boolean): Promise<number | null> {
  const s = session;
  const info = await nodeHighest(channelId, guard);
  return planLegacyMove({
    legacy: true,
    allowed,
    busy: s.busy(channelId),
    verifiedBase: rotationBase(channelKeys, scopeHex, false, info ? info.epoch + EPOCH_HEADROOM : evidenceBound(channelId)),
    nodeHighest: info ? info.epoch : null,
    highestSeen: s.highestSeen(channelId),
    gateOk: () => s.gate.tryEscalate(channelId),
  });
}

/** The node's HIGHEST known epoch for the channel, or null when it cannot be read. */
async function nodeHighest(channelId: number, guard: Guard): Promise<KeyCommitmentInfo | null> {
  try {
    const info = await withTimeout(getClient().getKeyCommitment(channelId), DEP_TIMEOUT_MS, 'key commitment');
    guard('highest key epoch');
    noteNodeHighest(channelId, info.epoch);
    return info;
  } catch (e) {
    guard('highest key epoch');
    e2elog('channel key: highest epoch unavailable', { channelId, err: (e as Error)?.message });
    return null;
  }
}

/**
 * Whether the key held at `epoch` must be rotated away from because it was
 * established before the post-quantum activation (protocol §8.1.6): only on a
 * channel that rotates (private-range id or creator pin — public / ReadPublic
 * channels are never forced), only once the activation has passed on the
 * CONFIGURED network, judged by the key's `key_ts` (none = legacy =
 * pre-activation). Mainnet (activation 0) never rotates.
 */
function predatesPqActivation(channelId: number, keyTs: number | undefined): boolean {
  if (!rotationAllowed(channelId)) return false;
  const network = clientNetwork();
  if (!pqRequiredAt(network, Date.now())) return false;
  return keyPredatesPqActivation(network, keyTs);
}

/**
 * The channel's TRUSTED FINAL key within the node bound (what a send would use,
 * `ChannelKeys.bestForSend`) — the only key the activation check judges
 * (protocol §8.1.6, 05 §8.4 5a): an unverified node-served key must neither
 * trigger nor suppress a rotation, nor push its target. Key material wiped.
 */
function trustedFinalKey(scopeHex: string, maxEpoch: number): { epoch: number; keyTs: number | undefined } | null {
  const t = channelKeys.bestForSend(scopeHex, maxEpoch);
  if (!t) return null;
  t.key.fill(0);
  return { epoch: t.epoch, keyTs: t.pair?.keyTs };
}

/** The `key_ts` of the exact key about to be sent (its pair; none = legacy). */
function sendKeyTs(scopeHex: string, epoch: number, key: Uint8Array): number | undefined {
  for (const e of channelKeys.ring.entriesAt(scopeHex, epoch)) {
    const same = e.key.length === key.length && e.key.every((b, i) => b === key[i]);
    e.key.fill(0);
    if (same) return e.pair?.keyTs;
  }
  return undefined;
}

/** Pending staggered activation rotations, per channel. */
const pqRotationTimers = new Map<number, ReturnType<typeof setTimeout>>();

/**
 * A channel activation rotation triggered by opening the channel or by
 * background work waits `pqRotationStaggerMs(scope, wallet)` (spreads the
 * members over 10 min), then re-checks whether someone already rotated; a
 * user send rotates at once (see `ensureKeyInternal`).
 */
function schedulePqRotation(wallet: string, channelId: number, scope: Uint8Array, isPrivate?: boolean): void {
  if (pqRotationTimers.has(channelId)) return;
  const delay = pqRotationStaggerMs(scope, wallet);
  e2elog('channel: key predates the post-quantum activation — rotation scheduled', { channelId, delayMs: delay });
  pqRotationTimers.set(channelId, setTimeout(() => {
    pqRotationTimers.delete(channelId);
    void (async () => {
      const g = await guardedCtx();
      if (!g || g.ctx.wallet !== wallet) return;
      const scopeHex = toHex(scope);
      const hi = await nodeHighest(channelId, g.guard).catch(() => null);
      if (!hi) return;
      const tf = trustedFinalKey(scopeHex, hi.epoch + EPOCH_HEADROOM);
      // Someone else may have rotated meanwhile: only rotate if still needed,
      // and only above the TRUSTED final key (never pushed by an unverified one).
      if (tf && predatesPqActivation(channelId, tf.keyTs)) void rotateChannelKey(channelId, tf.epoch + 1, isPrivate);
    })().catch(() => undefined);
  }, delay));
}

/**
 * P2d rotation: establish a fresh epoch ≥ `floor` and wrap it to the CURRENT members
 * only (a removed member is no longer in the member set, and the node rejects a
 * channel key wrapped to a non-member — so they can't obtain the new key). No-op if
 * we already hold a key at ≥ floor. ANY member may rotate (not just mods): the node
 * bounds key flow to members, and the floor (set node-side on removal) caps the
 * target epoch, so a member can't over-rotate or grief.
 *
 * NO-OP for a channel that may not rotate (item C): only a private-range id or
 * a channel this account holds a creator pin for — a node must not be able to
 * make members rotate a PUBLIC encrypted channel by reporting a floor.
 *
 * Rotation always verifies members (`establishHint('rotate')`). It first asks the
 * node for its highest epoch: an epoch someone else already opened at ≥ floor is
 * ADOPTED (the SDK waits for the winner's wrap); a persisted epoch this account was
 * establishing is RESUMED; otherwise the next epoch is established. The node
 * arbitrates concurrent rotators (one key per epoch); members wait for the key to
 * become final (~120 s, "re-keying…").
 *
 * @param _isPrivate accepted for call-site symmetry; rotation always verifies.
 */
export async function rotateChannelKey(channelId: number, floor: number, _isPrivate?: boolean): Promise<void> {
  if (!Number.isSafeInteger(floor) || floor <= 0) return;
  if (!rotationAllowed(channelId)) {
    e2elog('channel rotate ignored: channel may not rotate (public id, no creator pin)', { channelId });
    return;
  }
  // The floor is node-supplied: at most one rotation per channel per 60 s;
  // requests inside the gap collapse into one deferred run at the highest floor.
  floorThrottle.request(channelId, floor, (f) => { void rotateNow(channelId, f, _isPrivate); });
}

async function rotateNow(channelId: number, floor: number, _isPrivate?: boolean): Promise<void> {
  const g = await guardedCtx();
  if (!g) return;
  const { ctx, guard } = g;
  const scopeHex = toHex(computeChannelScope(channelId));
  try {
    const info = await nodeHighest(channelId, guard);
    if (!info) return;
    // Only TRUSTED keys up to node highest + 256 count: a held hostile /
    // laundered key at a huge epoch must neither suppress the rotation nor
    // push its target there.
    const cached = rotationBase(channelKeys, scopeHex, false, info.epoch + EPOCH_HEADROOM);
    if (cached >= floor) return; // already rotated (by us or anyone)
    const plan = planRotation({
      floor, verifiedBase: cached, nodeHighest: info.epoch, nodeState: info.state,
      persisted: readEstablishing(clientNetwork(), channelId),
    });
    if (plan.kind === 'done') return;
    if (plan.kind === 'blocked') {
      // A node-supplied floor beyond nodeHighest + 256 is never trusted (UNIFIED CLIENT GUARD).
      e2elog('channel rotate refused: floor/target beyond the node bound', { channelId, floor, nodeHighest: info.epoch });
      setIssue(session, channelId, 'node');
      return;
    }
    const target = plan.target;
    await establishOnce(ctx, guard, channelId, target, {
      hint: establishHint('rotate', channelId, _isPrivate), purpose: 'rotate', knownToExist: false,
    });
    e2elog('channel rotate: done', { channelId, target });
  } catch (e) {
    if (!(e instanceof AccountChangedError)) e2elog('channel rotate failed', { channelId, err: (e as Error)?.message });
  }
}

/**
 * Heal trigger (split the peer check could not see): a message at OUR
 * CONFIRMED epoch that our key cannot decrypt means another member confirmed a
 * different key — rotate to a new epoch. Anyone can send garbage ciphertext,
 * so the escalation gate (once per channel per 10 min) is what bounds it; and
 * only channels that may rotate (item C) heal.
 */
function maybeHeal(ctx: DeviceCtx, guard: Guard, channelId: number, epoch: number, entry: ChannelKeyInfo, scopeHex: string): void {
  const s = session;
  if (!shouldHeal(s, channelId, {
    rotationAllowed: rotationAllowed(channelId),
    keyConfirmed: entry.trusted && entry.final,
    // Bounded by the node's highest epoch as read this session; unknown → no heal (fail closed).
    isLatestEpoch: nodeHighestSeen.has(channelId)
      && rotationBase(channelKeys, scopeHex, true, evidenceBound(channelId)) === epoch,
  })) return;
  e2elog('channel heal: undecryptable message at our confirmed epoch, rotating', { channelId, epoch });
  void (async () => {
    try {
      const info = await nodeHighest(channelId, guard);
      const target = Math.max(epoch, info?.epoch ?? 0, s.highestSeen(channelId)) + 1;
      await establishOnce(ctx, guard, channelId, target, { hint: true, purpose: 'heal', knownToExist: false });
    } catch (e) {
      if (!(e instanceof AccountChangedError)) e2elog('channel heal failed', { channelId, err: (e as Error)?.message });
    }
  })();
}

/** Why a send has no key right now (see {@link ensureChannelKeyForSend}). */
export type ChannelKeyWait = 'waiting' | 'rekeying' | 'key_elsewhere';

/** Turn a {@link waitReason} into the send's answer; `elsewhere` also shows the notice. The caller checked its guard. */
function reportWait(
  ctx: DeviceCtx, channelId: number, latest: KeyCommitmentInfo | null, why: ReturnType<typeof waitReason>,
): ChannelKeyWait {
  if (why !== 'elsewhere' || !latest) return why === 'rekeying' ? why : 'waiting';
  e2elog('channel send: the channel has a key this device did not get yet — not replacing it', { channelId, epoch: latest.epoch });
  noteKeyElsewhere(session, channelId, latest.epoch);
  // Nobody can hand the key to a device without a bound encryption key (rate-limited, no-op when bound).
  requestOwnRebind(ctx.wallet);
  return 'key_elsewhere';
}

/**
 * The user confirmed "create a new key" for a channel whose key never reached
 * this device (everyone who has it is gone). Waits once more for the existing
 * key, then opens the next epoch (the SDK's escalation, once per channel per
 * 10 min). Never call it without that confirmation, and call it in the same
 * turn: the confirmation covers the epoch the notice is about at that moment.
 * Runs in the background; `channelRekeying` / `channelKeyIssue` show the
 * progress. False: not started (node unreachable, or a new key was already
 * tried in the last 10 min).
 *
 * @param wallet the account the confirmation was given for.
 */
export async function createNewChannelKey(channelId: number, isPrivate: boolean | undefined, wallet: string): Promise<boolean> {
  const confirmed = elsewhereEpoch.get(channelId);
  if (confirmed === undefined || channelKeyIssue(channelId) !== 'elsewhere') return true; // the key arrived meanwhile
  const g = await guardedCtx();
  if (!g) return false;
  const { ctx, guard } = g;
  if (ctx.wallet !== wallet) return true;
  const s = session;
  try {
    let info: KeyCommitmentInfo | null;
    do {
      // Never join a running establishment: it would drop the confirmed plan.
      await s.idle(channelId);
      guard('new channel key');
      info = await nodeHighest(channelId, guard);
    } while (s.busy(channelId));
    if (!info) {
      noteKeyElsewhere(s, channelId, confirmed); // the user can try again
      return false;
    }
    const scopeHex = toHex(computeChannelScope(channelId));
    const hasKey = () => {
      const t = channelKeys.bestForSend(scopeHex, info.epoch + EPOCH_HEADROOM);
      if (!t) return false;
      t.key.fill(0);
      return t.epoch >= info.epoch;
    };
    if (info.state !== 'arbitrated' || hasKey()) {
      clearKeyElsewhere(s, channelId); // nothing to replace: the next send seeds / moves / uses the key
      return true;
    }
    // A new epoch this device already began is finished, not begun again.
    // One the node would refuse (left over from another node) is ignored.
    const stored = readEstablishing(clientNetwork(), channelId) ?? 0;
    const begun = withinNodeBound(stored, info.epoch) ? stored : 0;
    const epoch = Math.max(info.epoch, begun);
    if (epoch <= confirmed && s.gate.remainingMs(channelId) > 0) {
      noteKeyElsewhere(s, channelId, confirmed);
      return false;
    }
    e2elog('channel: the user asked for a new key', { channelId, epoch, confirmed });
    void establishOnce(ctx, guard, channelId, epoch, {
      hint: establishHint('seed', channelId, isPrivate), purpose: 'seed',
      knownToExist: epoch === info.epoch, replaceEpoch: confirmed,
    }).then((r) => {
      // Not decided (node down): show the notice again, unless a key is here or
      // the new epoch was already begun (the next send resumes it).
      if (s !== session || (r && r.kind !== 'pending') || channelKeyIssue(channelId) !== null) return;
      if ((readEstablishing(clientNetwork(), channelId) ?? 0) > info.epoch || hasKey()) return;
      noteKeyElsewhere(s, channelId, info.epoch);
    });
    return true;
  } catch (e) {
    if (e instanceof AccountChangedError) return true; // another account now: nothing to report
    e2elog('channel new key: not started', { channelId, err: (e as Error)?.message });
    return false;
  }
}

type SendKey = { convKey: Uint8Array; epoch: number; ctx: DeviceCtx; guard: Guard };

async function ensureKeyInternal(
  channelId: number, canEstablish: boolean, floor: number, isPrivate: boolean | undefined,
): Promise<SendKey | ChannelKeyWait | null> {
  const g = await guardedCtx();
  if (!g) return null;
  const { ctx, guard } = g;
  const scope = computeChannelScope(channelId);
  const scopeHex = toHex(scope);
  const hint = establishHint('seed', channelId, isPrivate);
  // Item C: a channel that may not rotate has no rotation floor.
  const effFloor = rotationAllowed(channelId) ? floor : 0;

  if (resumePersisted(ctx, guard, channelId, scopeHex, hint)) return 'rekeying';

  // The send bound (UNIFIED CLIENT GUARD): the node's highest epoch + 256. A
  // node we cannot read now falls back to what it said earlier this session;
  // never read → wait (no key is sent unbounded).
  const hi = await nodeHighest(channelId, guard);
  const nodeHi = hi ? hi.epoch : nodeHighestSeen.get(channelId) ?? null;
  if (nodeHi === null) return 'waiting';
  const rotates = rotationAllowed(channelId);
  const keeps = keepsLatestKey({ rotateAllowed: rotates, latestState: hi ? hi.state : null });
  const bound = nodeHi + EPOCH_HEADROOM;
  let best = await sendCandidate(ctx, channelId, scope, scopeHex, guard, bound);
  if (best && hi && keeps && hi.epoch > best.epoch) {
    // Holding an older key must not hide the current one: it may be in our slot already.
    const fetched = await fetchChannelKey(ctx, channelId, scope, scopeHex, hi.epoch, guard, bound);
    if (typeof fetched !== 'string') {
      best.key.fill(0);
      best = latestCandidate(channelKeys, scopeHex, bound);
    }
  }
  if (best && best.epoch >= effFloor) {
    const bestEpoch = best.epoch;
    // EARLY USE: our provisional first key, only while its establishment runs.
    if (best.provisional && earlyLive.has(ckey(scopeHex, bestEpoch))) return { convKey: best.key, epoch: bestEpoch, ctx, guard };
    best.key.fill(0);
    const st = await checkEntry(ctx, channelId, scope, scopeHex, bestEpoch, hint, guard, nodeHi + EPOCH_HEADROOM);
    const checked = channelKeys.primary(scopeHex, bestEpoch);
    const legacy = !!checked && isLegacyEpoch(channelKeys, scopeHex, bestEpoch, checked);
    checked?.key.fill(0);
    // The whole decision is `decideSend` (channelKeyCore): the highest TRUSTED
    // + FINAL key up to node highest + 256 (`bestForSend`); never an
    // unconfirmed or unverified (node-served / vault-restored) key (W2, M19);
    // a legacy move targets max(verified base, node highest, seen) + 1 (W1).
    // A channel that keeps its key moves only while the node says that its latest epoch has none to keep.
    const moveAllowed = rotates || (canEstablish && hint === false && !!hi && !keeps);
    const s = session;
    const plan = decideSend({
      keys: channelKeys, scopeHex, best: { epoch: bestEpoch, legacy }, check: st, effFloor, nodeHighest: nodeHi,
      moveAllowed, busy: s.busy(channelId), highestSeen: s.highestSeen(channelId),
      useOlder: !rotates,
      gateOk: () => s.gate.tryEscalate(channelId),
    });
    try {
      guard('send plan');
    } catch (e) {
      if (plan.kind === 'send') plan.key.fill(0);
      throw e;
    }
    switch (plan.kind) {
      case 'send':
        // Post-quantum activation rotation (protocol §8.1.6, web 0.89.0): a
        // private channel never sends under a key established before the
        // activation (the PQ floor) — it moves to epoch + 1 first, at once
        // (a user send is never staggered).
        if (predatesPqActivation(channelId, sendKeyTs(scopeHex, plan.epoch, plan.key))) {
          plan.key.fill(0);
          e2elog('channel send: key predates the post-quantum activation — rotating', { channelId, epoch: plan.epoch });
          void rotateChannelKey(channelId, plan.epoch + 1, isPrivate);
          return 'rekeying';
        }
        clearKeyElsewhere(s, channelId);
        // The send goes on under the older key, but another key won the newer
        // epoch: nothing else would ever fetch that one.
        if (st === 'mismatch' && plan.epoch < bestEpoch && !s.busy(channelId)
          && Date.now() - (lastWinnerAdopt.get(channelId) ?? 0) >= WINNER_ADOPT_GAP_MS) {
          lastWinnerAdopt.set(channelId, Date.now());
          void establishOnce(ctx, guard, channelId, bestEpoch, { hint, purpose: 'adopt', knownToExist: true });
        }
        void coverChannelMembers(channelId, isPrivate);
        return { convKey: plan.key, epoch: plan.epoch, ctx, guard };
      case 'adopt':
        // A lost key is never deleted: the adopted winner becomes the primary
        // and the lost key stays an alternate (decryptable, backed up).
        void establishOnce(ctx, guard, channelId, plan.epoch, { hint, purpose: 'adopt', knownToExist: true });
        return 'rekeying';
      case 'move':
        e2elog('channel send: unverifiable legacy key, moving to an arbitrated epoch', { channelId, epoch: bestEpoch, target: plan.target });
        void establishOnce(ctx, guard, channelId, plan.target, {
          hint: rotationAllowed(channelId) ? true : hint, purpose: rotationAllowed(channelId) ? 'rotate' : 'seed', knownToExist: false,
        });
        return 'rekeying';
      case 'wait':
        // E.g. only an unverified copy (backup) or an older legacy key, in a
        // channel that keeps its key: the wrap for THIS device is missing.
        return reportWait(ctx, channelId, hi, waitReason({ keepsKey: keeps, canEstablish, busy: s.busy(channelId), legacy, check: st }));
    }
  }

  if (best) {
    best.key.fill(0);
    // We hold a key but it's below the rotation floor (compromised after a removal).
    // Rotate (any member may) in the background; send once the new key is final.
    void rotateChannelKey(channelId, effFloor, isPrivate);
    return 'rekeying';
  }

  // No key at all: is there an epoch on the node? (read above; unreadable now → wait)
  const info = hi;
  if (!info) return 'waiting';
  if (info.epoch >= 1) {
    if (effFloor > info.epoch) {
      void rotateChannelKey(channelId, effFloor, isPrivate);
      return 'rekeying';
    }
    // Public channel whose latest epoch predates arbitration: rewired members
    // cannot cover us there, and any member may seed a public channel — open
    // the next (arbitrated) epoch, at most once per channel per 10 min.
    if (info.state === 'legacy' && canEstablish && !rotationAllowed(channelId) && hint === false
        && session.gate.tryEscalate(channelId)) {
      const target = Math.max(info.epoch, rotationBase(channelKeys, scopeHex, false, info.epoch + EPOCH_HEADROOM), session.highestSeen(channelId)) + 1;
      void establishOnce(ctx, guard, channelId, target, { hint, purpose: 'seed', knownToExist: false });
      return 'rekeying';
    }
    // Our own establishment for it is still running (e.g. a seed before its
    // early key is out): that is "re-keying", not "waiting for a cover". Else a
    // key exists that we were not given yet: wait for a member to cover us.
    const why = waitReason({ keepsKey: keeps, canEstablish, busy: session.busy(channelId), legacy: false, check: null });
    if (why !== 'rekeying') requestVaultRestore();
    return reportWait(ctx, channelId, info, why);
  }

  // Brand-new channel → INITIAL seed (mods only).
  if (!canEstablish) return 'waiting';
  // A seed is already running (double send): it publishes no second key; only
  // its early-use key — cached as soon as the node records it — may be used.
  if (session.busy(channelId)) {
    const cur = channelKeys.ring.latest(scopeHex);
    if (cur && cur.provisional && earlyLive.has(ckey(scopeHex, cur.epoch))) return { convKey: cur.key, epoch: cur.epoch, ctx, guard };
    cur?.key.fill(0);
    return 'rekeying';
  }
  const targetEpoch = Math.max(1, effFloor);
  // EARLY USE only for the very first key while we are the channel's only member.
  let alone = false;
  if (targetEpoch === 1) {
    try {
      const { targets, incomplete, skipped } = await getChannelTargets(channelId, hint, ctx.wallet, guard);
      // Only a COMPLETE member set proves we are alone (an incomplete proof pass
      // may have dropped other members; then the first key waits for FINAL).
      alone = earlyUseAlone(targets, incomplete || (skipped ?? 0) > 0, ctx.wallet);
    } catch (e) {
      if (e instanceof AccountChangedError) throw e;
      alone = false;
    }
  }
  if (!alone) {
    // Other members exist: the first key is used only once FINAL, like a rotation.
    void establishOnce(ctx, guard, channelId, targetEpoch, { hint, purpose: 'seed', knownToExist: false });
    return 'rekeying';
  }
  let resolveEarly!: (k: EpochKey) => void;
  const early = new Promise<EpochKey>((r) => { resolveEarly = r; });
  const chain = establishOnce(ctx, guard, channelId, targetEpoch, {
    hint, purpose: 'seed', knownToExist: false,
    onEarlyKey: (k) => resolveEarly(k),
  });
  const first = await Promise.race([
    chain.then((r) => ({ r })),
    early.then((k) => ({ k })),
  ]);
  guard('establish before send');
  if ('k' in first) return { convKey: first.k.key, epoch: first.k.epoch, ctx, guard };
  const r = first.r;
  if (r && r.kind === 'key' && r.confirmed) {
    // Only when the keyring's primary there is a trusted FINAL key (ours, or a winner that outranks it).
    const e = channelKeys.primary(scopeHex, r.key.epoch);
    if (e && e.trusted && e.final) return { convKey: e.key, epoch: r.key.epoch, ctx, guard };
    e?.key.fill(0);
  }
  return r && r.kind === 'pending' ? 'rekeying' : 'waiting';
}

/**
 * Ensure a channel key for sending. Returns the key, `'rekeying'` while a key
 * epoch is being established/confirmed (~2 min after a rotation), `'waiting'`
 * when none exists yet and this client may not establish (a non-mod member
 * must wait for a mod to seed/cover the key), `'key_elsewhere'` when the
 * channel has a key this device did not get yet and keeps it because it does
 * not rotate ({@link createNewChannelKey}), or `null` if the device isn't ready.
 *
 * Enforces the rotation floor (P2d): we never send under an epoch below `floor`
 * (a removed member still holds those keys). If our latest key is below the floor we
 * rotate to a fresh epoch first. A channel that may not rotate (public id, no
 * creator pin) has no floor (item C).
 *
 * @param canEstablish creator/mods only — gates SEEDING the first epoch (client policy
 *   matching the node's group-key model; see l2-node 0.72.0). Rotation to the floor is
 *   NOT gated (any member may, per `rotateChannelKey`).
 * @param floor lowest epoch we may encrypt under (from the channel's `key_epoch_floor`).
 * @param isPrivate the channel type as the caller knows it (`undefined` = unknown);
 *   private channels only wrap to verified members.
 * @throws AccountChangedError when the account changes while establishing.
 */
export async function ensureChannelKeyForSend(
  channelId: number, canEstablish: boolean, floor = 0, isPrivate?: boolean,
): Promise<{ convKey: Uint8Array; epoch: number } | ChannelKeyWait | null> {
  const r = await ensureKeyInternal(channelId, canEstablish, floor, isPrivate);
  if (typeof r === 'string' || r === null) return r;
  return { convKey: r.convKey, epoch: r.epoch };
}

/** Build a signed, encrypted ChatMessage for a private channel. `floor` is the
 *  channel's `key_epoch_floor` (P2d) — the message is encrypted at ≥ floor.
 *  Signed with the signer of the account captured BEFORE the key work, after a
 *  final account check — never with whatever signer is active by then.
 *  `'rekeying'`: a key epoch is being established (show "re-keying…", retry). */
export async function buildEncryptedChannelMsg(
  channelId: number, canEstablish: boolean, text: string,
  opts?: {
    replyTo?: string; mentions?: string[];
    contentRating?: 'general' | 'teen' | 'mature' | 'explicit';
    attachments?: Array<{ cid: string; mime_type: string; size_bytes: number; filename?: string; thumbnail_cid?: string }>;
    /** Encrypted-media descriptors (P5) — sealed inside the content; only stripped
     *  `{cid,size}` reaches the wire. Preferred over plaintext `attachments`. */
    media?: MediaDescriptor[];
    /**
     * Set when this message IS a button press (protocol §3.3). Forwarded
     * verbatim to the SDK, which stamps it into the PLAINTEXT outer payload
     * (never sealed) — feed-suppression rendering hints work identically to
     * a plaintext channel's messages.
     */
    viaButton?: boolean;
  },
  floor = 0,
  isPrivate?: boolean,
): Promise<Uint8Array | ChannelKeyWait> {
  const established = await ensureKeyInternal(channelId, canEstablish, floor, isPrivate);
  if (typeof established === 'string') return established;
  if (!established) throw new Error('device not ready for encrypted channels');
  established.guard('build channel message');
  const signer = established.ctx.signer;
  try {
    if (!signer) throw new Error('no signer');
    return await buildEncryptedChannelMessage(signer, {
      channelId, convKey: established.convKey, epoch: established.epoch,
      text, replyTo: opts?.replyTo, mentions: opts?.mentions,
      contentRating: opts?.contentRating, attachments: opts?.attachments,
      media: opts?.media, viaButton: opts?.viaButton,
    });
  } finally {
    // The keyring hands out COPIES: wipe ours once the message is sealed.
    established.convKey.fill(0);
  }
}

/** The i18n key for a {@link ChannelKeyWait}. */
export function channelKeyWaitMessage(w: ChannelKeyWait) {
  switch (w) {
    case 'rekeying': return 'channel_rekeying' as const;
    case 'key_elsewhere': return 'channel_key_elsewhere' as const;
    default: return 'channel_waiting_for_key' as const;
  }
}

interface RawChannelPayload {
  content?: unknown;
  enc_content?: unknown;
  enc_nonce?: unknown;
  key_epoch?: number;
}

/**
 * Decrypt a channel message for rendering. v1 plaintext (`content` set, no
 * `enc_content`) returns as-is; v2 fetches the channel key for the message's epoch.
 *
 * A successful decrypt is AUTHENTICATED evidence that the epoch exists (it
 * feeds `highestEpochSeen`); a raw `key_epoch` field never is. A message at
 * our CONFIRMED latest epoch that our key cannot decrypt fires the gated heal
 * trigger.
 */
export async function decryptChannelMessage(
  payload: number[] | Uint8Array | string, channelId: number,
): Promise<DmDisplay> {
  const bytes = toBytes(payload);
  if (!bytes) return { kind: 'error' };
  let decoded: RawChannelPayload;
  try {
    decoded = decode(bytes) as RawChannelPayload;
  } catch {
    return { kind: 'error' };
  }
  const enc = asBytes(decoded.enc_content);
  if (!enc) {
    // v1 plaintext (or empty/attachment-only) message.
    return { kind: 'plain', text: typeof decoded.content === 'string' ? decoded.content : '' };
  }
  const nonce = asBytes(decoded.enc_nonce);
  if (!nonce) return { kind: 'error' };
  const epoch = decoded.key_epoch ?? 1;
  if (!Number.isSafeInteger(epoch) || epoch < 1) return { kind: 'error' };

  const g = await guardedCtx();
  if (!g) return { kind: 'waiting' };
  const { ctx, guard } = g;
  const s = session;
  const scope = computeChannelScope(channelId);
  const scopeHex = toHex(scope);
  let held = channelKeys.ring.entriesAt(scopeHex, epoch);
  const fromCache = held.length > 0;
  if (!fromCache) {
    let fetched: FetchResult;
    try {
      // The ceiling for a node-served key: the node's highest epoch + 256, read now
      // when this session has not read it yet (unreadable → "waiting", never unbounded).
      let ceiling = nodeHighestSeen.get(channelId);
      if (ceiling === undefined) ceiling = (await nodeHighest(channelId, guard))?.epoch;
      if (ceiling === undefined) return { kind: 'waiting' };
      fetched = await fetchChannelKey(ctx, channelId, scope, scopeHex, epoch, guard, ceiling + EPOCH_HEADROOM);
    } catch {
      return { kind: 'waiting' }; // account changed mid-fetch: render nothing for it
    }
    if (fetched === 'missing') {
      // Pull the wallet-encrypted vault in the background (forward-only joiners
      // won't have old epoch keys on the node); next retry finds the restored key.
      requestVaultRestore();
      return { kind: 'waiting' };
    }
    if (fetched === 'corrupt') return { kind: 'error' };
    held = channelKeys.ring.entriesAt(scopeHex, epoch);
    if (held.length === 0) return { kind: 'waiting' };
  }
  try {
    const used = held[0]!;
    // Evidence only after a SUCCESSFUL decrypt under the PRIMARY key when it is
    // TRUSTED (author-verified + pair-consistent; never the raw `key_epoch`,
    // never a legacy / vault / fetched key, never an alternate).
    const res = decryptAndNote(
      () => decryptDmContent(used.key, scope, epoch, enc, nonce),
      () => { if (s === session && used.trusted) s.noteAuthEpoch(channelId, epoch); },
    );
    if (res.ok) return { kind: 'text', text: res.value.text, media: res.value.media };
    // Different keys kept for this epoch (never-overwrite rule): try them too.
    for (const alt of held.slice(1)) {
      try {
        const pt = decryptDmContent(alt.key, scope, epoch, enc, nonce);
        return { kind: 'text', text: pt.text, media: pt.media };
      } catch { /* next */ }
    }
    if (fromCache) {
      try {
        guard('heal trigger');
        maybeHeal(ctx, guard, channelId, epoch, used, scopeHex);
      } catch { /* account changed: nothing for it */ }
    }
    return { kind: 'error' };
  } finally {
    wipeInfos(held);
  }
}
