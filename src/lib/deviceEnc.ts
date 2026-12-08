/**
 * Device encryption keys (E2E P0, protocol §2.4).
 *
 * Each browser device holds an X25519 *encryption* keypair, separate from the
 * wallet/device signing key. The wallet authorizes the binding by signing a
 * canonical claim, and the binding lets other users wrap message keys to this
 * device.
 *
 * `device_id` depends on the wallet source:
 *   - Klever Extension / K5: the delegated device signing key's public key
 *     (`ogd1…` key) — there IS a separate L2 device signer.
 *   - Built-in wallet: there is NO separate device signing key (L2 ops are
 *     signed with the wallet key directly), so we mint a stable random
 *     `device_id` instead — same model desktop uses. PER ACCOUNT, not per
 *     install (§5.5.1a) — see `getOrCreateDeviceId`. (The random-vs-derived
 *     choice is the accepted spec deviation; the per-account scope is not
 *     a deviation, it's required.)
 *
 * NOTE (P1 prerequisite): the enc private key is stored in IndexedDB (no OS keyring
 * on web). Before P3 ships, fold it into the wallet-encrypted key vault (§2.5).
 */
import {
  generateDeviceEncKeypair,
  encPublicKeyHex,
  buildDeviceEncBinding,
  buildDeviceEncRevoke,
  verifyEncKeyBinding,
  verifyEncKeyKem,
  kemPublicKeyHex,
  xwingRandomSeed,
  type WalletSignFn,
} from '@ogmara/sdk';
import {
  bindingAction, nodeSupportsSignedBindings, afterRebind, parseRebindState,
  rebindGate, staleRevocationCandidates, createSingleFlight,
  type RebindState,
} from './encBindingPolicy';
import {
  encVaultGet, encVaultGetAt, encVaultStoreAt, encSlotName, deviceVaultGetSigner,
  kemSlotName, kemVaultGetAt, kemVaultGetOrPutAt, retireDeviceKeysAt,
} from './vault';
import { getSetting, setSetting } from './settings';
import { signMessage } from './klever';
import { getActiveSigner } from './signerRef';
import { getClient, getCurrentNodeUrl, getKnownNodes } from './api';
import { OgmaraClient, validateNodeUrl } from '@ogmara/sdk';
import { clientNetwork } from './clientNetwork';
import { MAX_PEER_NODES, PEER_TIMEOUT_MS, peerHostAllowed } from './epochWiring';
import { getSwitchGeneration, getWalletScope, registerWalletSwitchReset, scopedGet, scopedSet } from './walletScope';
import { e2elog, withRetry, isRateLimit } from './e2eDebug';
import { nodePqState } from './pqNode';
import { ENC_KEY_REVOCATIONS_FULL, ENC_KEY_REVOKED, nodeErrorCode } from './pqPolicy';

const bytesToHex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/**
 * Stable device identifier (32-byte hex) for the BUILT-IN wallet model,
 * random rather than key-derived. Public.
 *
 * PER ACCOUNT, not per install — `deviceId` is in `settings.ts`'s
 * `PER_WALLET` set (§5.5.1a: sharing a `device_id` across accounts would
 * publicly link them), so `getSetting`/`setSetting` below transparently
 * resolve it to `ogmara.deviceId::<address>` via `walletScope.ts`. This
 * function has no scoping logic of its own — it relies entirely on
 * `settings.ts` already treating this key as account-scoped. Do not
 * "simplify" by switching to a raw storage key: that would silently make
 * it per-install again.
 *
 * ACCEPTED SPEC DEVIATION (protocol §2.4) — about DERIVATION, not scope:
 * §2.4 defines `device_id` as the device's Ed25519 *signing* key. A
 * built-in wallet has no separate device signing key (it signs with the
 * wallet key directly), so we mint a random stable `device_id` instead.
 * The node accepts this (router validation only checks the value is
 * 32-byte hex). Mirrors desktop. Behavior is intentional — do not "fix" by
 * deriving it from a key.
 */
export function getOrCreateDeviceId(): string {
  let id = getSetting('deviceId');
  if (!id) {
    id = bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
    setSetting('deviceId', id);
  }
  return id;
}

/** True when the connected wallet is an external Klever Extension / K5 wallet. */
function isExternalWallet(): boolean {
  const src = getSetting('walletSource');
  return src === 'klever-extension' || src === 'k5-delegation';
}

/**
 * The device id for the *current* wallet source. For external wallets it is the
 * delegated device signing key (`ogd1…`); for built-in wallets it is the stable
 * random per-install id. Returns null only if an external wallet has no device
 * signer yet (caller should skip).
 */
function currentDeviceId(): string | null {
  if (isExternalWallet()) {
    return deviceVaultGetSigner()?.publicKeyHex ?? null;
  }
  return getOrCreateDeviceId();
}

/**
 * A wallet-sign function over the canonical claim. The claim must be signed by
 * the WALLET key (the binding authority):
 *   - external wallet → `signMessage` (Extension/K5 signs as the wallet);
 *   - built-in wallet → the active signer IS the wallet key, sign directly.
 */
export function walletSignFn(): WalletSignFn {
  if (isExternalWallet()) {
    return (claim) => signMessage(claim);
  }
  return async (claim) => {
    const signer = getActiveSigner();
    if (!signer) throw new Error('no active signer for enc-key binding');
    return signer.signKleverMessage(new TextEncoder().encode(claim));
  };
}

export { currentDeviceId };

/** Load or create the device X25519 encryption keypair, persisting the secret. */
export async function getOrCreateEncKeypair(): Promise<{ privateKey: Uint8Array; publicKeyHex: string }> {
  // Captured ONCE, before any await, and written to explicitly below. Checking
  // only that a scope exists is not enough: `encVaultStore` re-resolved the
  // slot after the IndexedDB round-trip, so a wallet switch mid-call made the
  // mint land in the NEW wallet's slot and overwrite its live secret.
  const slot = encSlotName();
  const scopeAtEntry = getWalletScope();
  const existing = await encVaultGet();
  if (existing) {
    return { privateKey: existing, publicKeyHex: encPublicKeyHex(existing) };
  }
  if (!scopeAtEntry || getWalletScope() !== scopeAtEntry) {
    throw new Error('The active wallet changed — refusing to create a device encryption key');
  }
  // Reading the legacy device-global slot is fine — it is the pre-scoping key,
  // adopted by the first wallet that looks. CREATING into it is not: with no
  // wallet scoped there is no account to own the key, and the next wallet's
  // adoption path would claim it as its own identity, reintroducing the shared
  // `enc_pub` (and therefore cross-account envelope decryption) that scoping
  // exists to remove.
  //
  // The slot is resolved across IndexedDB awaits, so a disconnect landing
  // mid-call is exactly how this happened. Refuse; the caller retries once a
  // wallet is active.
  if (!getWalletScope()) {
    throw new Error('No wallet is active — refusing to create a device encryption key');
  }
  const kp = generateDeviceEncKeypair();
  try {
    await encVaultStoreAt(slot, kp.privateKey);
  } catch (e) {
    // Another tab minted first (single-transaction get-or-put, audit C2):
    // adopt the key that is on disk.
    // Read the CAPTURED slot (a wallet switch meanwhile must not hand back
    // another account's key — audit N-R3-2).
    const raced = await encVaultGetAt(slot);
    kp.privateKey.fill(0);
    if (raced) return { privateKey: raced, publicKeyHex: encPublicKeyHex(raced) };
    throw e;
  }
  return kp;
}

/** This account's device KEM key (X-Wing seed + its public key). */
export interface DeviceKem {
  seed: Uint8Array;
  kemPubHex: string;
}

/** `kem_pub` of the seed held per slot (the keygen is not free; a switch clears it). */
const kemPubMemo = new Map<string, DeviceKem>();
/** One creation in flight per slot, so concurrent callers never race the no-overwrite store. */
const kemCreating = new Map<string, Promise<DeviceKem>>();
registerWalletSwitchReset(() => {
  for (const k of kemPubMemo.values()) k.seed.fill(0);
  kemPubMemo.clear();
  kemCreating.clear();
});

/**
 * Load or create this account's device KEM key (clients §8.2 "Device KEM key
 * lifecycle"): a random X-Wing seed in its own per-account IndexedDB slot,
 * persisted (and read back) before it is ever used. Refuses with no wallet in
 * scope, and when the wallet changes before the mint. The returned `seed` is
 * a copy: the caller may wipe it.
 */
export async function getOrCreateKemSeed(): Promise<DeviceKem> {
  const slot = kemSlotName();
  const scopeAtEntry = getWalletScope();
  if (!slot || !scopeAtEntry) throw new Error('No wallet is active — refusing to create a device KEM key');
  const copy = (k: DeviceKem): DeviceKem => ({ seed: k.seed.slice(), kemPubHex: k.kemPubHex });
  const memo = kemPubMemo.get(slot);
  if (memo) return copy(memo);
  let p = kemCreating.get(slot);
  if (!p) {
    p = (async (): Promise<DeviceKem> => {
      let seed = await kemVaultGetAt(slot);
      if (!seed) {
        if (getWalletScope() !== scopeAtEntry) {
          throw new Error('The active wallet changed — refusing to create a device KEM key');
        }
        // One transaction: another tab minting at the same time gets (and we
        // return) whichever seed is on disk, never an unsaved one (audit C2).
        const fresh = xwingRandomSeed();
        seed = await kemVaultGetOrPutAt(slot, fresh);
        fresh.fill(0);
      }
      return { seed, kemPubHex: kemPublicKeyHex(seed) };
    })().finally(() => {
      // Only our own entry (a rotation may have replaced it — audit N-R5-2).
      if (kemCreating.get(slot) === p) kemCreating.delete(slot);
    });
    kemCreating.set(slot, p);
  }
  const k = await p;
  // Memoized only while the slot still belongs to the active wallet.
  if (kemSlotName() === slot) kemPubMemo.set(slot, k);
  return copy(k);
}

/** The persisted "device keys rotated" time, per wallet scope. */
const ROTATED_KEY = 'ogmara.encKeyRotatedAt';
/** At most one automatic device-key rotation per account per day. */
const ROTATE_MIN_GAP_MS = 24 * 3_600_000;

/**
 * Does ANOTHER node also refuse `envelope` (our binding) as revoked? A single
 * node's `enc_key_revoked` is never enough to rotate (audit C1): the answer is
 * node-controlled, and acting on it makes wraps to our current keys useless
 * here and publishes a permanent revoke. Peers: the user's other known nodes
 * on the configured network (same selection rules as the key-commitment
 * check), at most {@link MAX_PEER_NODES}. A peer that ACCEPTS the binding (or
 * can't be asked) is no confirmation.
 */
async function revokeConfirmedByPeer(wallet: string, envelope: Uint8Array, stillOurs: () => boolean): Promise<boolean> {
  const norm = (u: string) => u.replace(/\/+$/, '').toLowerCase();
  const current = norm(getCurrentNodeUrl() || '');
  const peers: string[] = [];
  for (const raw of getKnownNodes()) {
    const u = typeof raw === 'string' ? validateNodeUrl(raw) : null;
    if (!u || !peerHostAllowed(u) || norm(u) === current || peers.some((x) => norm(x) === norm(u))) continue;
    peers.push(u.replace(/\/+$/, ''));
    if (peers.length >= MAX_PEER_NODES) break;
  }
  for (const u of peers) {
    if (!stillOurs()) return false;
    try {
      const client = new OgmaraClient({ nodeUrl: u, timeout: PEER_TIMEOUT_MS, expectedNetwork: clientNetwork() });
      // A v2 binding goes only to a node on our network that lists `pq_kem_v1`
      // (protocol §2.4; spec audit S5) — it is a real publish, not a probe.
      const h = await client.health();
      if (h.network !== clientNetwork() || !(Array.isArray(h.features) && h.features.includes('pq_kem_v1'))) continue;
      if (!stillOurs()) return false;
      await client.publishEncKeyEnvelope(wallet, envelope);
      return false; // the peer took our binding: not revoked there
    } catch (e) {
      if (nodeErrorCode(e) === ENC_KEY_REVOKED) return true;
      // unreachable / other refusal: ask the next peer
    }
  }
  return false;
}

/**
 * Mint a NEW enc key and KEM seed for this account. Used when the revoke of
 * our key is confirmed by a second node, or when our own row carries ANOTHER
 * wallet-signed KEM key for our enc_pub (a lost seed: clients §8.2 — a KEM key
 * is only ever replaced by a full device-key rotation). The old secrets are
 * archived, never deleted (`retireDeviceKeysAt`, all or nothing), and a failed
 * unwrap still tries them (`retiredDeviceKeys`). At most once per account per
 * {@link ROTATE_MIN_GAP_MS}; the latch is set only AFTER the retire succeeded.
 */
async function rotateDeviceKeys(
  walletAddress: string, stillOurs: () => boolean, why: string, judgedEnc: Uint8Array,
): Promise<'rotated' | 'changed' | 'skipped'> {
  const encSlot = encSlotName();
  const kemSlot = kemSlotName();
  if (!stillOurs() || getWalletScope() !== walletAddress) return 'skipped';
  const last = Number(scopedGet(ROTATED_KEY) ?? 0);
  const now = Date.now();
  if (Number.isFinite(last) && last > 0 && now - last < ROTATE_MIN_GAP_MS) {
    e2elog('binding: device-key rotation already ran recently (skipped)', { why });
    return 'skipped';
  }
  const r = await retireDeviceKeysAt(encSlot, kemSlot, now, bytesToHex(judgedEnc));
  if (kemSlot) {
    kemPubMemo.get(kemSlot)?.seed.fill(0);
    kemPubMemo.delete(kemSlot);
    // An in-flight creation may have read the retired seed (audit N-R4-3).
    kemCreating.delete(kemSlot);
  }
  if (r === 'changed') {
    // Another tab / connect path rotated first: bind the key now on disk.
    e2elog('binding: device keys were already rotated elsewhere', { why });
    return 'changed';
  }
  if (getWalletScope() === walletAddress) scopedSet(ROTATED_KEY, String(now));
  e2elog('binding: new device keys minted', { why });
  return 'rotated';
}

/**
 * Revoke any of MY OWN previously-published enc keys for `deviceId` whose
 * `enc_pub` differs from my current one — but ONLY rows whose wallet binding
 * signature verifies for OUR wallet and OUR device_id (`verifyEncKeyBinding`
 * → `bound`; the signed claim covers the device_id). A node can list any row
 * under our device_id; revoking an unsigned or foreign one would let a hostile
 * node make us retire ANOTHER device's key (web 0.85.0 rewire, item D). The node keys `device_enc_keys` by
 * `enc_pub` (not device_id), so a regenerated enc key would otherwise leave the
 * stale enc_pub *active* — and since `channel_keys` envelopes are keyed by
 * `device_id` (first-write-wins), a sender wrapping to BOTH enc_pubs of one
 * device can have the stale wrapping win, making messages undecryptable.
 * Revoking the stale enc_pub guarantees exactly one active enc_pub per device.
 * Best-effort: a failure just leaves the duplicate (defended in `establishMyKey`
 * by the newest-per-device dedup).
 */
async function revokeStaleEncKeys(
  wallet: string,
  deviceId: string,
  currentEncPub: string,
  sign: WalletSignFn,
  stillOurs: () => boolean,
): Promise<void> {
  try {
    const { keys } = await getClient().getEncKeys(wallet);
    const network = await getClient().getNetwork();
    if (!stillOurs()) return;
    const candidates = staleRevocationCandidates(keys, deviceId, currentEncPub);
    const stale: typeof candidates = [];
    for (const k of candidates) {
      if ((await verifyEncKeyBinding(k, wallet, network)).status === 'bound') stale.push(k);
      else e2elog('stale enc_pub NOT revoked (binding does not verify for this device)', { deviceId });
    }
    if (!stillOurs()) return;
    for (const k of stale) {
      if (!stillOurs()) return;
      const revoke = await buildDeviceEncRevoke({
        walletAddress: wallet,
        encPubHex: k.enc_pub,
        walletSign: sign,
        network,
      });
      if (!stillOurs()) return; // the wallet signature may have taken a while
      await withRetry(() => getClient().publishEncKeyEnvelope(wallet, revoke), 'revoke stale enc-key');
      e2elog('revoked stale enc_pub', { deviceId, staleEncPub: k.enc_pub });
    }
  } catch (e) {
    if (nodeErrorCode(e) === ENC_KEY_REVOCATIONS_FULL) {
      // The wallet holds the node's maximum of revoke records: retrying can't help.
      e2elog('stale enc_pub NOT revoked: the wallet has too many revoked keys (enc_key_revocations_full)');
      return;
    }
    console.warn('[deviceEnc] stale enc-key revoke skipped:', e);
  }
}

/**
 * Ensure this device's encryption key is bound to the wallet on the node.
 * Idempotent: skips when already published for this (wallet, enc_pub). Best-effort —
 * a failure (offline, wallet rejected, PoW) leaves the marker unset so the next
 * connect retries. On a key change, supersedes the old enc_pub (revoke) so the
 * directory holds exactly one active enc_pub per device.
 */
export async function ensureDeviceEncBinding(
  walletAddress: string,
  opts: { fromRebindRequest?: boolean; afterRotation?: boolean } = {},
): Promise<void> {
  if (!walletAddress) return;
  const fromRequest = opts.fromRebindRequest === true;
  // W1: the epoch protocol's re-bind request never opens a wallet prompt
  // (it fires per send); the connect path prompts as before.
  if (fromRequest && isExternalWallet()) {
    e2elog('binding: re-bind request skipped for an external wallet (reconnect re-binds)');
    return;
  }
  // Account-switch invariant: capture scope + switch generation FIRST and
  // re-check after every await, before publishing, revoking or writing the marker.
  const generation = getSwitchGeneration();
  const stillOurs = () => getWalletScope() === walletAddress && getSwitchGeneration() === generation;
  const deviceId = currentDeviceId();
  if (!deviceId) return; // external wallet without a device signer yet — retry later

  const kp = await getOrCreateEncKeypair();
  // The keypair is resolved from the CURRENT wallet scope, which may have
  // changed while that await was outstanding — this runs un-awaited on connect,
  // and a disconnect/reconnect can land in the middle. Publishing then binds
  // the NEW account's enc_pub to the OLD account's wallet, and the revoke
  // below retires the old account's real key, making every envelope already
  // wrapped to it permanently undecryptable.
  if (!stillOurs()) return;

  // Post-quantum (web 0.88.0, clients §8.2): on a node that takes v2 bindings
  // (`pq_kem_v1`) our row must carry OUR verified X-Wing key. The seed is
  // minted (and persisted) before it is ever published.
  const pqState = await nodePqState();
  if (!stillOurs()) return;
  // Unknown node capability: decide nothing now (a v1 binding here would
  // downgrade a row that should carry our KEM key). Retried on the next connect.
  if (!pqState.reachable) {
    e2elog('binding: node /health unavailable — binding check postponed');
    return;
  }
  const pq = pqState.pqKem;
  const kem = pq ? await getOrCreateKemSeed() : null;
  if (!stillOurs()) {
    kem?.seed.fill(0);
    return;
  }
  kem?.seed.fill(0); // only the public key is needed below
  const marker = kem
    ? `v3:${walletAddress}:${kp.publicKeyHex}:${kem.kemPubHex.slice(0, 32)}`
    : `v2:${walletAddress}:${kp.publicKeyHex}`;
  const stored = getSetting('encKeyBound');
  // A v3 marker also covers a node without `pq_kem_v1` (audit W3): moving
  // between node types must not re-publish (a wallet prompt for Extension / K5).
  const markerSet = stored === marker || (!kem && stored.startsWith(`v3:${walletAddress}:${kp.publicKeyHex}:`));

  // Registry-verified (not just the local marker): the marker only records what
  // WE last published — it can't see that the node's enc_pub for our device_id
  // diverged from our current local enc_pub (the "can't decrypt" cause), nor
  // that our row carries no valid wallet signature (pre-0.142.0 `unbound`, which
  // private-channel cover now refuses — web 0.85.0). Confirm the node has THIS
  // device_id bound to our CURRENT enc_pub WITH a verifying wallet signature.
  let registryHasCurrentKey = false;
  let registryBound = false;
  let needsKem = false;
  let kemConflict = false;
  let network: string;
  try {
    network = await getClient().getNetwork();
    if (!stillOurs()) return;
    const { keys } = await getClient().getEncKeys(walletAddress);
    if (!stillOurs()) return;
    const mine = keys.find(
      (k) => (k.device_id ?? '').toLowerCase() === deviceId.toLowerCase()
        && (k.enc_pub ?? '').toLowerCase() === kp.publicKeyHex.toLowerCase(),
    );
    registryHasCurrentKey = !!mine;
    if (mine) registryBound = (await verifyEncKeyBinding(mine, walletAddress, network)).status === 'bound';
    if (mine && registryBound && kem) {
      const v = await verifyEncKeyKem(mine, walletAddress, network);
      const served = v.status === 'bound' ? Array.from(v.kemPub, (x) => x.toString(16).padStart(2, '0')).join('') : null;
      if (served === kem.kemPubHex) needsKem = false;
      else if (served) kemConflict = true; // another KEM key is bound to our enc_pub
      else needsKem = true;
    }
    if (!stillOurs()) return;
    e2elog('binding check', {
      deviceId, localEncPub: kp.publicKeyHex, registryHasCurrentKey, registryBound, markerSet,
      pq, needsKem, kemConflict,
    });
  } catch {
    // Registry unreachable (429/offline): fall back to the local marker so we
    // don't hammer the node; retry on the next login.
    if (markerSet) return;
    network = await getClient().getNetwork();
    if (!stillOurs()) return;
  }
  if (kemConflict) {
    // Our enc_pub carries ANOTHER wallet-signed KEM key: our seed was lost
    // (only our own wallet can sign it). A different kem_pub is never
    // published for one enc_pub (clients §8.2): rotate the whole device key.
    e2elog('binding: our enc_pub carries another KEM key on the node — rotating the device key', { deviceId });
    if (!opts.afterRotation && (await rotateDeviceKeys(walletAddress, stillOurs, 'kem_conflict', kp.privateKey)) !== 'skipped') {
      return ensureDeviceEncBinding(walletAddress, { ...opts, afterRotation: true });
    }
    return;
  }
  const backoffId = `${deviceId.toLowerCase()}:${kp.publicKeyHex.toLowerCase()}`;
  if (registryBound && !needsKem) clearRebindState(backoffId); // bound again: forget the backoff
  const action = bindingAction({ registryHasCurrentKey, registryBound, markerSet, external: isExternalWallet(), needsKem });
  if (action === 'skip') return;
  if (action === 'rebind-needs-prompt') {
    e2elog('binding: own enc key is not wallet-bound; re-bind skipped (needs a wallet prompt) — reconnect re-binds', {
      deviceId,
    });
    return;
  }
  // Gated publishes (`rebindGate`, W1): a RE-bind of our listed row (unbound,
  // or bound without our KEM key), and EVERY publish started by the epoch
  // protocol's re-bind request. Never against a node that cannot store signed
  // bindings (< 0.142.0 — the row would stay `unbound` whatever we publish),
  // never from the request path for an external wallet, and backed off
  // 1 h -> 4 h -> 24 h per (wallet, device, enc_pub), 1 h after a 429
  // (DeviceEnc: 10/h per wallet). So an Extension / K5 wallet sees at most
  // one v2 re-bind prompt per session.
  const needsRebind = registryHasCurrentKey && (!registryBound || needsKem);
  const gated = needsRebind || fromRequest;
  if (gated) {
    let health: { version?: unknown; features?: unknown } | null = null;
    try {
      health = await getClient().health();
    } catch {
      health = null;
    }
    if (!stillOurs()) return;
    const state = readRebindState(backoffId);
    const gate = rebindGate({
      fromRequest, external: isExternalWallet(), needsRebind,
      nodeSupports: nodeSupportsSignedBindings(health), state, now: Date.now(),
    });
    if (gate !== 'proceed') {
      e2elog('binding: gated publish skipped', { deviceId, gate, attempts: state?.attempts, nextAt: state?.nextAt });
      return;
    }
    e2elog('binding: (re-)binding own enc key', { deviceId, needsRebind, needsKem, fromRequest });
  }

  const sign = walletSignFn();
  const envelope = await buildDeviceEncBinding({
    walletAddress,
    encPubHex: kp.publicKeyHex,
    deviceIdHex: deviceId,
    walletSign: sign,
    network,
    // v2 claim (one wallet prompt, D5): binds the KEM key to this enc_pub + device.
    kemPubHex: kem?.kemPubHex,
  });
  if (!stillOurs()) return; // the wallet signature may have taken a while
  try {
    await withRetry(() => {
      if (!stillOurs()) throw new Error('account changed before publishing the enc-key binding');
      return getClient().publishEncKeyEnvelope(walletAddress, envelope);
    }, 'publish binding');
  } catch (e) {
    if (gated && stillOurs()) {
      writeRebindState(backoffId, afterRebind(readRebindState(backoffId), Date.now(), isRateLimit(e) ? 'rate_limited' : 'failed'));
    }
    if (nodeErrorCode(e) === ENC_KEY_REVOKED && !opts.afterRotation && stillOurs()) {
      // Our enc key (or KEM key) was revoked: bind a NEW one — only when a
      // second node confirms it (audit C1), and at most once.
      if (await revokeConfirmedByPeer(walletAddress, envelope, stillOurs)) {
        if ((await rotateDeviceKeys(walletAddress, stillOurs, 'enc_key_revoked', kp.privateKey)) !== 'skipped') {
          return ensureDeviceEncBinding(walletAddress, { ...opts, afterRotation: true });
        }
      } else {
        e2elog('binding: node says our enc key is revoked, no other node confirms — not rotating', { deviceId });
      }
    }
    throw e;
  }
  if (gated && stillOurs()) writeRebindState(backoffId, afterRebind(readRebindState(backoffId), Date.now(), 'published'));
  e2elog('published binding', { deviceId, encPub: kp.publicKeyHex, v2: !!kem });
  // Re-checked before the DESTRUCTIVE step: revocation is not reversible and
  // the publish above may itself have taken a while.
  if (!stillOurs()) return;
  // Retire any stale enc_pub for this device AFTER the new key is registered, so
  // there is never a window with zero active keys for the device.
  await revokeStaleEncKeys(walletAddress, deviceId, kp.publicKeyHex, sign, stillOurs);
  if (!stillOurs()) return;
  setSetting('encKeyBound', marker);
}

// --- Re-bind backoff state (per wallet scope; key = device:enc_pub) ------------------

const REBIND_KEY = 'ogmara.encRebindBackoff';
/** Rows kept (a device has one current enc_pub; old entries are dropped first). */
const MAX_REBIND_ROWS = 16;

function readRebindMap(): Record<string, RebindState> {
  try {
    const raw = scopedGet(REBIND_KEY);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, RebindState> = {};
    for (const [k, st] of Object.entries(v as Record<string, unknown>)) {
      const p = parseRebindState(st);
      if (p) out[k] = p;
    }
    return out;
  } catch {
    return {};
  }
}

function readRebindState(id: string): RebindState | null {
  return readRebindMap()[id] ?? null;
}

function writeRebindState(id: string, st: RebindState): void {
  const m = readRebindMap();
  delete m[id];
  const keys = Object.keys(m);
  for (let i = 0; i <= keys.length - MAX_REBIND_ROWS; i++) delete m[keys[i]!];
  m[id] = st;
  scopedSet(REBIND_KEY, JSON.stringify(m));
}

function clearRebindState(id: string): void {
  const m = readRebindMap();
  if (!(id in m)) return;
  delete m[id];
  scopedSet(REBIND_KEY, JSON.stringify(m));
}

/** Re-bind requests: one in flight per wallet, and at most one per minute after it ended. */
const REBIND_REQUEST_GAP_MS = 60_000;
const rebindFlight = createSingleFlight<string>(REBIND_REQUEST_GAP_MS, Date.now);

/**
 * The epoch protocol found our own enc-key row not wallet-bound
 * (`needs_binding`): run the binding check again for `walletAddress`.
 * SINGLE-FLIGHT per wallet (several channels at once collapse into one
 * attempt), never a wallet prompt for an external wallet, and every publish
 * it starts goes through the node-version gate and the persisted backoff
 * (`rebindGate`, W1). Only while that wallet is still the active scope.
 */
export function requestOwnRebind(walletAddress: string): void {
  if (!walletAddress || getWalletScope() !== walletAddress) return;
  rebindFlight(walletAddress, () => ensureDeviceEncBinding(walletAddress, { fromRebindRequest: true }).catch((e) => {
    e2elog('binding: re-bind request failed', { err: (e as Error)?.message });
  }));
}
