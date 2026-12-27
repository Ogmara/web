/**
 * Auth state — reactive Solid.js signals for wallet authentication.
 *
 * Module-level signals (idiomatic Solid.js) — every component that needs
 * auth state imports directly from this module.
 */

import { createSignal } from 'solid-js';
import type { WalletSigner } from '@ogmara/sdk';
import { buildDeviceClaim, normalizeWalletSig, randomNonceHex } from '@ogmara/sdk';
import {
  vaultInit,
  vaultStore,
  vaultGenerate,
  vaultWipe,
  vaultGetSigner,
  vaultGetAddress,
  deviceVaultInit,
  deviceVaultGenerate,
  deviceVaultGetSigner,
  deviceVaultAdoptFromMainIfEmpty,
} from './vault';
import { getClient, awaitNodeUrl, getCurrentNodeUrl, resetClient } from './api';
import { getSetting, setSetting } from './settings';
import { connectExtension, signMessage, setBuiltinWalletActive } from './klever';
import { setActiveSigner, getActiveSigner } from './signerRef';
import { ensureDeviceEncBinding } from './deviceEnc';
import {
  setWalletScope,
  wipeWalletScope,
  runWalletScopeMigrationOnce,
  runWalletSwitchResets,
  getSwitchGeneration,
} from './walletScope';
import { markFreshAccount } from './freshAccount';

/** Attach a signer to the API client AND record it as the active L2 signer so
 *  non-auth modules (api/ws/boot) can read it without an import cycle. */
function attachSigner(s: WalletSigner): void {
  getClient().withSigner(s);
  setActiveSigner(s);
}

export type AuthStatus = 'none' | 'loading' | 'locked' | 'ready';
export type WalletSource = 'builtin' | 'klever-extension' | 'k5-delegation' | null;

const [authStatus, setAuthStatus] = createSignal<AuthStatus>('none');
const [walletAddress, setWalletAddress] = createSignal<string | null>(null);
const [walletSource, setWalletSource] = createSignal<WalletSource>(null);
const [isRegistered, setIsRegistered] = createSignal(false);
/** The L2 signing address (device key). Same as walletAddress for built-in wallets. */
const [l2Address, setL2Address] = createSignal<string | null>(null);
/** True if device registration on the L2 node failed (degraded to device-key identity). */
const [deviceMappingFailed, setDeviceMappingFailed] = createSignal(false);
/** Error message from the last failed device registration attempt. */
const [deviceMappingError, setDeviceMappingError] = createSignal<string | null>(null);

export { authStatus, walletAddress, walletSource, isRegistered, l2Address, deviceMappingFailed, deviceMappingError };

/** Get the current signer (from vault or external). */
export function getSigner(): WalletSigner | null {
  // The active signer is whatever the current connect/restore path attached —
  // a built-in wallet key, or the extension/K5 device key. Single source of
  // truth (set via attachSigner), so it's correct regardless of mode.
  return getActiveSigner();
}

/** Initialize auth on app startup. Loads vault, attaches signer to client. */
export async function initAuth(): Promise<void> {
  setAuthStatus('loading');
  try {
    // BEFORE any per-wallet read. The migration claims the pre-namespacing
    // global keys for whoever last owned them and must run exactly once, while
    // no wallet is active — running it later, with a different wallet
    // connected, would adopt the old account's channels and topic groups into
    // the new account's namespace irreversibly.
    runWalletScopeMigrationOnce();

    // `walletSource` / `walletAddress` are deliberately NOT per-wallet (they
    // say WHICH wallet is active), so they are readable before the scope is
    // set. Everything per-wallet below depends on the scope, so it is set
    // first.
    const savedSource = getSetting('walletSource') as WalletSource;
    const savedAddress = getSetting('walletAddress');
    setWalletScope(savedAddress || null);

    // Extension / K5: the L2 signer is the DEVICE key in its OWN vault slot.
    // Adopt a legacy device key from the shared KEY_PRIVATE slot if this user
    // predates the device slot (one-time, copy-only — the built-in wallet is
    // never touched), otherwise load the device slot directly.
    if (
      (savedSource === 'klever-extension' || savedSource === 'k5-delegation') &&
      savedAddress
    ) {
      const deviceSigner =
        (await deviceVaultAdoptFromMainIfEmpty()) ?? (await deviceVaultInit());
      if (deviceSigner) {
        deviceSigner.walletAddress = savedAddress;
        attachSigner(deviceSigner);
        const deviceAddr = deviceSigner.deviceAddress;
        setL2Address(deviceAddr);
        setWalletAddress(savedAddress);
        setWalletSource(savedSource);
        setBuiltinWalletActive(false);
        setAuthStatus('ready');
        // Re-register if the cache key was lost (e.g. localStorage cleared).
        ensureDeviceRegistered(deviceSigner, savedAddress, deviceAddr);
        checkRegistrationStatus();
        verifyDeviceMapping();
        // Re-assert the enc-key binding on restore (E2E P0, §2.4): if the enc
        // key was regenerated since the last connect, this republishes it and
        // revokes the stale enc_pub. Best-effort — needs a live extension to
        // sign, so on a cold reload it silently retries at the next connect.
        void ensureDeviceEncBinding(savedAddress).catch((e) =>
          console.warn('[deviceEnc] binding failed:', e),
        );
      } else {
        // No device key yet — reconnect the extension to mint one.
        setAuthStatus('none');
      }
      return;
    }

    // Built-in wallet (or unknown): the signer IS the wallet, from the main vault.
    const address = await vaultInit();
    if (address) {
      const signer = vaultGetSigner();
      if (signer) {
        attachSigner(signer);
        if (savedSource === 'builtin' && savedAddress) {
          // The vault's own address is authoritative here — it can differ from
          // the persisted one if the stored key changed. Scope before address,
          // as in every connect path.
          setWalletScope(address);
          setL2Address(address);
          setWalletAddress(address);
          setWalletSource('builtin');
          setBuiltinWalletActive(true);
          setAuthStatus('ready');
          checkRegistrationStatus();
          // Publish/repair this built-in wallet's enc-key binding on restore.
          void ensureDeviceEncBinding(address).catch((e) =>
            console.warn('[deviceEnc] binding failed:', e),
          );
        } else {
          // Vault has a key but no built-in source — orphaned; don't activate.
          setAuthStatus('none');
        }
        return;
      }
    }
    setAuthStatus('none');
  } catch {
    setAuthStatus('none');
  }
}

/** Reopen the live connection with the wallet just connected; without this it
 *  stays anonymous and gets no live direct messages until the next reload. */
function reopenSocket(): void {
  void import('./ws')
    .then(({ initWs }) => initWs(getActiveSigner() ?? undefined))
    .catch(() => { /* live updates are optional */ });
}

/** Connect with a hex-encoded private key (import). */
export async function connectWithKey(hexKey: string): Promise<string> {
  const address = await vaultStore(hexKey);
  const signer = vaultGetSigner()!;
  attachSigner(signer);
  // Scope FIRST, then the address (same order as connectKleverExtension and
  // desktop): per-wallet stores reset and reload on the scope flip, so by the
  // time `walletAddress()` changes and its effects run, every scoped read
  // already resolves to THIS account rather than the previous one.
  setWalletScope(address);
  setWalletAddress(address);
  setL2Address(address);
  setWalletSource('builtin');
  setBuiltinWalletActive(true);
  setSetting('walletSource', 'builtin');
  setSetting('walletAddress', address);
  setAuthStatus('ready');
  reopenSocket();
  checkRegistrationStatus();
  // Publish this built-in wallet's device encryption-key binding (E2E P0, §2.4)
  // so peers can wrap DM keys to it. Best-effort + idempotent; retries next login.
  void ensureDeviceEncBinding(address).catch((e) =>
    console.warn('[deviceEnc] binding failed:', e),
  );
  return address;
}

/** Generate a new wallet and connect. */
export async function generateWallet(): Promise<string> {
  const address = await vaultGenerate();
  const signer = vaultGetSigner()!;
  attachSigner(signer);
  // Scope first, then the address — see connectWithKey.
  setWalletScope(address);
  // A key minted just now has no history anywhere: let the Sidebar baseline
  // the default channel as read once its first live list arrives, instead of
  // opening with the channel's entire backlog as "unread". Set ONLY here, not
  // on import/extension connect (those accounts may have real unread state).
  markFreshAccount();
  setWalletAddress(address);
  setL2Address(address);
  setWalletSource('builtin');
  setBuiltinWalletActive(true);
  setSetting('walletSource', 'builtin');
  setSetting('walletAddress', address);
  setAuthStatus('ready');
  reopenSocket();
  checkRegistrationStatus();
  // Publish this built-in wallet's device encryption-key binding (E2E P0, §2.4).
  void ensureDeviceEncBinding(address).catch((e) =>
    console.warn('[deviceEnc] binding failed:', e),
  );
  return address;
}

/**
 * Ensure the device key is registered on the L2 node.
 * Called on session restore — re-registers if the cache key is missing.
 *
 * IMPORTANT: device registration requires a fresh wallet signature from the
 * Klever Extension via `signMessage()`. On a cold page reload the extension
 * is not yet initialized (`Provider not init yet`) and there is no wallet
 * signature to send (a device-signed claim is rejected by the node, so none is
 * attempted). We skip the call entirely when the extension isn't ready and
 * just mark the mapping as needing user attention. The user can fix it by clicking "Wallet
 * verbinden" again, which calls connectKleverExtension() with a hot
 * extension instance.
 */
async function ensureDeviceRegistered(
  signer: WalletSigner,
  walletAddr: string,
  deviceAddr: string,
): Promise<void> {
  const cacheKey = `${walletAddr}:${deviceAddr}`;
  const cached = getSetting('deviceRegistered');
  if (cached === cacheKey) return; // already registered

  // The Klever Extension injects window.klever / window.kleverWeb at page
  // load, but signMessage() throws "Provider not init yet" until the user
  // explicitly clicks "Wallet verbinden" and we call kleverWeb.initialize().
  // On a cold reload there's no way to get a real wallet signature without
  // that interaction (and a device-signed claim is rejected by the L2 node,
  // so none is sent). So we just attempt the register and treat the specific
  // "Provider not init" failure as an expected skip — not an error. The
  // user re-triggers registration by clicking "Wallet verbinden" later.
  try {
    await registerDeviceOnNode(signer, walletAddr);
    setSetting('deviceRegistered', cacheKey);
    setDeviceMappingFailed(false);
    setDeviceMappingError(null);
  } catch (e: any) {
    // Do NOT raise the device-mapping banner here. This is a SPECULATIVE
    // re-registration on session restore; on a cold reload the Klever
    // Extension isn't initialized yet ("Provider not init"), so this call is
    // expected to be skipped — that's not a failure. And the node may already
    // know this device via delegation gossip from the node we first
    // registered on, so a missing local re-registration doesn't mean the
    // mapping is broken. `verifyDeviceMapping()` (called right after in
    // initAuth) is the SOLE authority: it asks the node whether the mapping
    // is actually live and shows the banner only if it genuinely isn't.
    const errMsg = e?.message || String(e);
    console.debug('[auth] speculative device re-registration skipped/failed (verifyDeviceMapping decides):', errMsg);
  }
}

/**
 * Connect via Klever Extension.
 *
 * The extension provides address + signing, but we also generate a
 * local device key for L2 operations (messages, reactions, etc.).
 * After connecting, registers the device key on the L2 node so that
 * all data produced by this device is indexed under the wallet address.
 */
export async function connectKleverExtension(extensionAddress: string): Promise<void> {
  // Point per-wallet storage at this account FIRST. Registration below writes
  // `deviceRegistered`, which is per-wallet — setting the scope afterwards
  // would file it under whichever account was active before, or under the bare
  // key with none, and this account would re-register on every connect.
  setWalletScope(extensionAddress);
  // The extension provides the wallet; L2 ops are signed by a DEVICE key kept
  // in its OWN vault slot (separate from any built-in wallet in KEY_PRIVATE).
  // Load the existing device key or mint a fresh one. `signer`/`deviceAddress`
  // are `let` because the registration step may mint a fresh device key if the
  // current one is already bound to a different wallet (wallet switch / 409) —
  // and doing so NEVER touches the built-in wallet, so it's always safe.
  let signer = (await deviceVaultInit()) ?? (await deviceVaultGenerate());
  attachSigner(signer);

  // Device address uses ogd1... prefix (distinct from wallet's klv1...)
  let deviceAddress = signer.deviceAddress;

  // CRITICAL: set walletAddress on the signer BEFORE registerDeviceOnNode().
  //
  // The SDK's `signingAddress` getter returns `deviceAddress` (ogd1...) only
  // when `walletAddress` is set. Otherwise it returns `signer.address`, which
  // is the device key's own klv1-bech32 form — NOT the owning wallet's
  // address.
  //
  // If we leave walletAddress unset during register, the auth header sent on
  // the register call looks like:
  //   x-ogmara-address: klv1<device-self>       <- device's own klv1 form
  //
  // The l2-node register handler then fails its caller check at
  // routes.rs:2316:
  //   if auth_user.signing_address != device_address         // klv1<dev> != ogd1<dev>
  //     && auth_user.address != body.wallet_address          // klv1<dev> != klv1<wallet>
  //
  // both sides are true → 403 "caller must be the device or owning wallet".
  //
  // By setting walletAddress first, the auth header uses the ogd1 form, which
  // matches `device_address` derived from body.device_pubkey_hex, the
  // caller check passes, and registration proceeds.
  signer.walletAddress = extensionAddress;

  // Register device on L2 node (skip if already registered for this pair).
  const cached = getSetting('deviceRegistered');
  if (cached !== `${extensionAddress}:${deviceAddress}`) {
    // Device keys are EPHEMERAL and PER-WALLET. If this browser's existing
    // device key is already bound to a different wallet (i.e. you switched
    // wallets in the same browser), the node refuses to reassign it with a
    // 409 (cross-wallet hijack defense). The correct resolution is to mint a
    // FRESH device key for the new wallet and retry — NOT to steal the old
    // one (which would re-attribute the previous wallet's history). We retry
    // once after regenerating.
    let registered = false;
    for (let attempt = 0; attempt < 2 && !registered; attempt++) {
      try {
        await registerDeviceOnNode(signer, extensionAddress);
        registered = true;
      } catch (e: any) {
        const errMsg = e?.message || String(e);
        const conflict =
          errMsg.includes('409') || errMsg.includes('already linked');
        if (conflict && attempt === 0) {
          // This device key is bound to a different wallet (you switched
          // wallets). Mint a FRESH device key in the device slot and retry.
          // This only writes KEY_DEVICE_PRIVATE — the built-in wallet
          // (KEY_PRIVATE) is never touched — so it is unconditionally safe.
          signer = await deviceVaultGenerate();
          attachSigner(signer);
          signer.walletAddress = extensionAddress;
          deviceAddress = signer.deviceAddress;
          continue;
        }
        // Genuine failure (or the retry also failed) — continue without the
        // mapping. The node falls back to using the device key as identity.
        console.warn('Device registration failed, continuing without mapping:', errMsg);
        setDeviceMappingFailed(true);
        setDeviceMappingError(errMsg);
        // Never loop into a second wallet prompt: the retry exists only for the
        // 409 fresh-device case above (audit N4 — a refused/failed wallet
        // signature, DEVICE_LINK_SIG_REQUIRED, must not ask again).
        break;
      }
    }
    if (registered) {
      setSetting('deviceRegistered', `${extensionAddress}:${deviceAddress}`);
      setDeviceMappingFailed(false);
    }
  }

  // Extension address = on-chain identity, device key = L2 signing.
  setWalletAddress(extensionAddress);
  setL2Address(deviceAddress);
  setWalletSource('klever-extension');
  setBuiltinWalletActive(false);
  setSetting('walletSource', 'klever-extension');
  setSetting('walletAddress', extensionAddress);
  setAuthStatus('ready');
  reopenSocket();
  checkRegistrationStatus();
  verifyDeviceMapping();

  // Publish this device's encryption-key binding (E2E P0, §2.4). Best-effort +
  // idempotent: the wallet signs the claim (Extension/K5); retries next connect.
  void ensureDeviceEncBinding(extensionAddress).catch((e) =>
    console.warn('[deviceEnc] binding failed:', e),
  );
}

/**
 * One-off repair for wallets affected by the l2-node v0.15.0 migration bug
 * (server's JSON vs MessagePack format mismatch corrupts pre-v0.15 device
 * entries in WALLET_DEVICES). Symptom: `POST /devices/register` returns
 * `500 internal error` because `list_devices` fails to deserialize the
 * corrupted entry.
 *
 * Workaround: call `DELETE /api/v1/devices/{legacyDeviceAddress}` with auth
 * headers signed by the Klever Extension (as the owning wallet). The
 * `revoke_device` storage handler uses raw get_cf/delete_cf operations with
 * no deserialization, so it can clean up corrupted entries. After that, a
 * fresh register call succeeds.
 *
 * Usage from DevTools console:
 *   await window.__ogmaraRepair('ogd1vdmr0qmq...p7l0tu')
 *
 * Requires the Klever Extension to be connected to the owning wallet.
 */
async function repairLegacyDevice(legacyDeviceAddress: string): Promise<void> {
  // The current walletAddress signal holds the owning klv1 wallet.
  const wallet = walletAddress();
  if (!wallet) {
    throw new Error('No wallet connected. Connect Klever Extension first, then run repair.');
  }
  if (!legacyDeviceAddress.startsWith('ogd1')) {
    throw new Error(`Expected an ogd1... device address, got "${legacyDeviceAddress}"`);
  }

  const timestamp = Date.now();
  const path = `/api/v1/devices/${legacyDeviceAddress}`;

  // Use same-origin so the Vite dev proxy (or the real node in prod) forwards
  // transparently.
  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  // Host-bound auth (audit 2026-06-07): bind the signature to the node's
  // {network, node_id} + a fresh single-use nonce. Fetch the binding from
  // /health (same node we're about to call).
  const healthResp = await fetch(`${origin}/api/v1/health`);
  if (!healthResp.ok) throw new Error(`health fetch failed: ${healthResp.status}`);
  const health = await healthResp.json() as { node_id?: string; network?: string };
  if (!health.node_id || !health.network) {
    throw new Error('node /health did not return node_id/network — node too old for host-bound auth');
  }
  const nonce = randomNonceHex();
  const authString =
    `ogmara-auth:${health.network}:${health.node_id}:${nonce}:${timestamp}:DELETE:${path}`;

  // Ask the Klever Extension to sign the auth string AS THE WALLET.
  // This uses the user's klv1... wallet key (not the local device key),
  // which is the only identity that can authorize revoking a device it owns.
  // Normalize across wallet encodings (Extension returns hex, K5 returns
  // base64-of-hex) → 64 raw signature bytes, then base64 for the auth header.
  const sigBytes = normalizeWalletSig(await signMessage(authString));
  const sigB64 = btoa(String.fromCharCode(...sigBytes));

  const url = `${origin}${path}`;

  console.info(`[repair] DELETE ${path} — wallet: ${wallet}, legacy device: ${legacyDeviceAddress}`);
  const resp = await fetch(url, {
    method: 'DELETE',
    headers: {
      'x-ogmara-auth': sigB64,
      'x-ogmara-address': wallet, // sign as the wallet, not the device
      'x-ogmara-timestamp': String(timestamp),
      'x-ogmara-nonce': nonce,
    },
  });

  const respText = await resp.text().catch(() => '');
  if (!resp.ok) {
    throw new Error(`Repair failed: ${resp.status} ${resp.statusText}: ${respText.slice(0, 200)}`);
  }
  console.info(`[repair] ✓ Server accepted revoke: ${respText}`);

  // Clear the cached registration flag so the next connect re-registers.
  setSetting('deviceRegistered', '');
  console.info('[repair] Cleared deviceRegistered cache. Disconnect + reconnect to re-register.');
}

// Expose the repair helper on window in dev mode only (DevTools console).
// Remove once the l2-node v0.15.0 migration is fully resolved.
if (typeof window !== 'undefined' && import.meta.env.DEV) {
  (window as any).__ogmaraRepair = repairLegacyDevice;
}

/**
 * Sentinel error message: the wallet did not (or could not) sign the device
 * claim. Since l2-node 0.142.0 the node rejects a device-signed claim (401),
 * so there is no fallback — the UI shows `device_link_sig_required` instead of
 * the raw error.
 */
export const DEVICE_LINK_SIG_REQUIRED = 'wallet-signature-required';

/**
 * Register a device key on the L2 node under a wallet address.
 *
 * 1. Builds the claim string: "ogmara-device-claim:{network}:{pubkey}:{wallet}:{ts}"
 * 2. The WALLET (Klever Extension / K5) signs it (Klever message format)
 * 3. Submits to the node via POST /api/v1/devices/register
 *
 * The wallet signature is mandatory (spec 05 §8.4 item 5): the node no longer
 * accepts a claim the device signed for itself, so when the wallet cannot sign
 * this throws `DEVICE_LINK_SIG_REQUIRED` and the device stays unlinked.
 */
async function registerDeviceOnNode(
  signer: WalletSigner,
  walletAddress: string,
  /** Asked after the wallet signed (the popup may stay open for long): false = the account changed, send nothing. */
  stillCurrent: () => boolean = () => true,
): Promise<void> {
  const { claimString, timestamp } = buildDeviceClaim(
    signer.publicKeyHex,
    walletAddress,
    await getClient().getNetwork(),
  );

  let sigHex: string;
  try {
    const result = await signMessage(claimString);
    // Normalize across wallet encodings (Extension hex / K5 base64-of-hex) → hex.
    sigHex = Array.from(normalizeWalletSig(result), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
  } catch (e: any) {
    const errMsg = e?.message || String(e);
    // "Provider not init yet" = Klever Extension installed but not yet
    // initialize()-d (e.g. cold page reload, no user interaction). Expected
    // on session restore; the caller treats it as a skip.
    if (errMsg.includes('Provider not init') || errMsg.includes('not available')) {
      throw new Error('Provider not init yet');
    }
    // No device-signed fallback: the node rejects it (401). Ask the user to
    // let the wallet sign instead.
    console.warn('[register] wallet did not sign the device claim:', errMsg);
    throw new Error(DEVICE_LINK_SIG_REQUIRED);
  }
  if (!sigHex) throw new Error(DEVICE_LINK_SIG_REQUIRED);
  // The request below is signed by the client's ACTIVE signer.
  if (!stillCurrent()) throw new Error('account changed');

  console.info(
    `[register] POST /devices/register — sig source: wallet, ` +
    `wallet: ${walletAddress.slice(0, 12)}…${walletAddress.slice(-6)}, ` +
    `device pubkey: ${signer.publicKeyHex.slice(0, 12)}…, ` +
    `auth header address: ${signer.walletAddress ? signer.deviceAddress : signer.address}`,
  );

  // Submit to the L2 node
  await getClient().registerDevice(sigHex, walletAddress, timestamp);
}

/** Disconnect wallet and wipe vault. */
export async function disconnectWallet(): Promise<void> {
  const source = walletSource();
  // Capture BEFORE anything clears it — the wipe below needs to know which
  // namespace to remove, and `walletAddress()` is nulled part-way through.
  const leaving = walletAddress();
  // Cancel armed settings-sync uploads before tearing anything down. A timer
  // that fires mid-teardown resolves the key via `vaultExportKey()` and would
  // seal this account's topic groups / channel org under whatever key is
  // current by then, or upload them after the vault is gone.
  runWalletSwitchResets();
  if (source === 'klever-extension' || source === 'k5-delegation') {
    // Keep the device key — only clear the extension/delegation association
    // so the same L2 identity is reused on reconnect
  } else {
    // Built-in wallet: wipe everything
    await vaultWipe();
  }
  setSetting('walletSource', '');
  setSetting('walletAddress', '');
  setSetting('deviceRegistered', '');
  // Clear the enc-key binding marker so reconnect re-publishes (idempotent). The
  // enc key itself follows the device key: kept for extension/K5, dropped by the
  // built-in vaultWipe above.
  setSetting('encKeyBound', '');
  // Drop the cached own avatar so a different account doesn't inherit it.
  await import('./ownAvatar').then(({ clearOwnAvatar }) => clearOwnAvatar()).catch(() => {});
  // AWAITED, not fire-and-forget. These ran un-awaited at the very end, after
  // the scope had already been cleared — so on the extension path, where
  // disconnect-then-reconnect IS the account-switch gesture, account B could
  // start while A's content-key caches and decrypted-media object URLs were
  // still live, and a late-resolving clear could then wipe B's fresh caches.
  await Promise.all([
    import('./dmCrypto').then(({ clearDmKeyCache }) => clearDmKeyCache()),
    import('./channelCrypto').then(({ clearChannelKeyCache }) => clearChannelKeyCache()),
    import('./keyVault').then(({ clearKeyVaultSession }) => clearKeyVaultSession()),
    // Revoke decrypted-media object URLs so another account can't read them.
    import('./mediaCrypto').then(({ clearMediaUrlCache }) => clearMediaUrlCache()),
  ]).catch(() => {
    /* a cache that refuses to clear must not strand the user mid-disconnect */
  });

  // Wipe this account's namespaced data. Namespacing alone would keep it
  // addressable in the browser forever; this is what makes a deliberate
  // disconnect actually leave nothing behind — the reported bug was topic
  // groups and channel lists surviving into the next wallet.
  if (leaving) wipeWalletScope(leaving);
  setActiveSigner(null);
  // Swap the signed socket for an anonymous one, or the signed-out page keeps
  // receiving the departed account's direct messages.
  reopenSocket();
  // Detach the signer from the shared API client too. The SDK has no
  // "remove signer" call, so drop the instance: the next `getClient()` builds
  // a fresh one with no signer (or the next account's, via attachSigner).
  // Without this the signed-out page kept signing requests as the departed
  // account, and its per-instance response caches stayed live for the next.
  resetClient();
  setWalletAddress(null);
  setL2Address(null);
  setWalletSource(null);
  setBuiltinWalletActive(false);
  setAuthStatus('none');
  setIsRegistered(false);
  // Clear the scope LAST: it fires the store resets, which reload each signal
  // from the (now empty) namespace, so the UI drops the previous account's
  // lists in the same tick instead of at the next reload.
  setWalletScope(null);
}

/** Raised by every check and every known result: an older check still running must not
 *  overwrite a newer answer (a node may not know a registration made just now). */
let registrationRun = 0;

/** Update on-chain registration status. */
export function setRegistrationStatus(registered: boolean): void {
  registrationRun++;
  setIsRegistered(registered);
}

/**
 * Check on-chain registration status by querying the L2 node's user profile.
 * A user is "verified" when `registered_at > 0` (set by the chain scanner
 * from a SC UserRegistered event, not from a ProfileUpdate).
 */
export async function checkRegistrationStatus(): Promise<void> {
  const addr = walletAddress();
  if (!addr) return;
  const run = ++registrationRun;
  const outdated = () => run !== registrationRun || walletAddress() !== addr;
  // Wait for a node, then retry transient failures. CRITICAL: never latch
  // `isRegistered=false` just because the node wasn't ready yet (boot race) or
  // a fetch blipped — only set the value from an actual successful response.
  // Otherwise the verify-tick disappears until a manual reload.
  for (let attempt = 0; attempt < 4; attempt++) {
    await awaitNodeUrl();
    if (outdated()) return;
    if (!getCurrentNodeUrl()) {
      await new Promise((r) => setTimeout(r, 1000));
      continue; // no node landed yet — keep waiting, don't latch
    }
    try {
      const resp = await getClient().getUserProfile(addr);
      // One account's answer must not mark the one that replaced it.
      if (outdated()) return;
      setIsRegistered(resp.user.registered_at > 0);
      // Cache the user's OWN avatar image locally while we're (presumably) on a
      // node that has it, so it keeps rendering after switching to a node
      // without IPFS / without this user's media. Best-effort, fire-and-forget.
      import('./ownAvatar').then(({ ensureOwnAvatarCached }) =>
        ensureOwnAvatarCached(resp.user.avatar_cid),
      ).catch(() => { /* non-critical */ });
      return; // definitive answer recorded
    } catch {
      // Transient (network / node blip). Back off and retry; do NOT latch false.
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  // Exhausted retries on persistent failure — leave isRegistered as-is rather
  // than asserting "unverified" on a flaky connection.
}

/**
 * Re-attempt device → wallet registration on the L2 node.
 *
 * Used by the device-mapping banner: clears the deviceRegistered cache,
 * re-runs `registerDeviceOnNode` with the current extension session, then
 * re-verifies. The user must have an active Klever Extension popup
 * available (we'll prompt for a signature). Returns true on success.
 */
export async function relinkDevice(): Promise<boolean> {
  const source = walletSource();
  const wallet = walletAddress();
  if (source !== 'klever-extension' || !wallet) return false;
  // Every await below can outlive this account (an open wallet popup, a switch):
  // then nothing may be written, attached or marked for the one that replaced it.
  const gen = getSwitchGeneration();
  const current = () => walletAddress() === wallet && getSwitchGeneration() === gen;
  // After a page reload the extension can't sign before it is initialized; also
  // make sure that it has THIS wallet selected.
  try {
    const selected = await connectExtension();
    if (!current()) return false;
    if (selected !== wallet) throw new Error('Another account is selected in the Klever Extension');
  } catch (e: any) {
    if (!current()) return false;
    setDeviceMappingFailed(true);
    setDeviceMappingError(e?.message || String(e));
    return false;
  }
  // The L2 signer is the device key (its own slot); load or mint one.
  let signer = deviceVaultGetSigner() ?? (await deviceVaultInit());
  if (!current()) return false;
  if (!signer) signer = await deviceVaultGenerate();
  if (!current()) return false;
  // Bust the cache so registerDeviceOnNode actually runs
  setSetting('deviceRegistered', '');
  for (let attempt = 0; attempt < 2; attempt++) {
    signer.walletAddress = wallet;
    attachSigner(signer);
    try {
      await registerDeviceOnNode(signer, wallet, current);
      if (!current()) return false;
      setSetting('deviceRegistered', `${wallet}:${signer.deviceAddress}`);
      setL2Address(signer.deviceAddress);
      // The node ties a socket to a wallet when it signs in, so sign in again.
      reopenSocket();
      setDeviceMappingFailed(false);
      setDeviceMappingError(null);
      await verifyDeviceMapping();
      return current() && !deviceMappingFailed();
    } catch (e: any) {
      if (!current()) return false;
      const errMsg = e?.message || String(e);
      const conflict =
        errMsg.includes('409') || errMsg.includes('already linked');
      if (conflict && attempt === 0) {
        // Device key bound to another wallet — mint a fresh one (device slot
        // only; never touches the built-in wallet) and retry.
        signer = await deviceVaultGenerate();
        if (!current()) return false;
        continue;
      }
      setDeviceMappingFailed(true);
      setDeviceMappingError(errMsg);
      return false;
    }
  }
  return false;
}

/**
 * Verify that the L2 node has the current device → wallet mapping live.
 *
 * Authenticates as the device key and calls `GET /api/v1/devices`. The node's
 * auth middleware resolves the signing device address through DEVICES CF and
 * returns the resolved wallet plus the device list. If the resolution returns
 * our connected wallet AND our device is in the list, the mapping is live.
 *
 * If not (registration call silently failed, node lost the mapping, cache
 * lied) we mark `deviceMappingFailed` so the UI can surface a banner. Without
 * this check, the user appears authenticated but every read/write is keyed to
 * the orphan device address — invisible private channels, missing DMs, every
 * advanced action rejected with "on-chain registration required".
 *
 * Only meaningful for `klever-extension` and `k5-delegation` modes; built-in
 * wallets sign as themselves and never need a mapping.
 *
 * Returns the node's answer: `unknown` when it gave none (network error, or the
 * account changed while asking).
 */
export async function verifyDeviceMapping(): Promise<DeviceLinkState> {
  const source = walletSource();
  if (source !== 'klever-extension' && source !== 'k5-delegation') {
    setDeviceMappingFailed(false);
    setDeviceMappingError(null);
    return walletAddress() ? 'linked' : 'unknown';
  }
  const expectedWallet = walletAddress();
  const expectedDevice = l2Address();
  if (!expectedWallet || !expectedDevice) return 'unknown';
  // An answer for a previous account must not mark the one that replaced it.
  const changed = () => walletAddress() !== expectedWallet || l2Address() !== expectedDevice;
  try {
    const resp = await getClient().listDevices();
    if (changed()) return 'unknown';
    const walletMatches = resp.wallet_address === expectedWallet;
    const deviceListed = resp.devices.some((d) => d.device_address === expectedDevice);
    if (walletMatches && deviceListed) {
      setDeviceMappingFailed(false);
      setDeviceMappingError(null);
      return 'linked';
    } else {
      setDeviceMappingFailed(true);
      setDeviceMappingError(
        walletMatches
          ? 'Device key not in wallet device list'
          : 'Node resolved a different wallet for this device key',
      );
      return 'unlinked';
    }
  } catch (e: any) {
    if (changed()) return 'unknown';
    // Network errors don't necessarily mean broken mapping — only flip the
    // flag for a clear "unauthorized" signal. Other errors leave existing
    // state untouched.
    const msg = e?.message || String(e);
    if (msg.includes('401') || msg.includes('403')) {
      setDeviceMappingFailed(true);
      setDeviceMappingError(msg);
      return 'unlinked';
    }
    return 'unknown';
  }
}

/** The node's answer to "is this device linked to the connected wallet?". */
export type DeviceLinkState = 'linked' | 'unlinked' | 'unknown';

/**
 * Make sure this device is linked to the wallet before it joins a channel.
 *
 * An unlinked device acts under its own address (`ogd1…`): the node would record
 * THAT as the member, nobody could wrap the channel key to it, and the user
 * would wait for the key forever. `prompt`: ask the wallet to sign the link when
 * it is missing (only for an explicit user action, never in the background).
 */
export async function ensureDeviceLinked(prompt: boolean): Promise<DeviceLinkState> {
  const wallet = walletAddress();
  const state = await verifyDeviceMapping();
  if (state !== 'unlinked' || !prompt || walletAddress() !== wallet) return state;
  if (walletSource() !== 'klever-extension') return 'unlinked';
  const ok = await relinkDevice();
  if (walletAddress() !== wallet) return 'unknown';
  return ok ? 'linked' : 'unlinked';
}
