/**
 * E2E key-recovery vault wiring (P3, protocol §2.5). Persists this wallet's symmetric
 * content keys — DM `conv_key`s and channel epoch `channel_key`s — to the node, sealed
 * under a backup key derived from `signMessage("ogmara-keyvault-v1")`, so a fresh
 * device / reinstall can restore full message history. The node stores the blob
 * opaquely (it never holds the backup key).
 *
 * Flow (state machine in lib/keyVaultCore.ts `createVaultController`):
 *  - **Backup:** whenever a content key is cached, `scheduleBackup` debounces a
 *    `sealKeyVault` → `syncKeyVault` publish (one LWW record per wallet) — but only
 *    once restore is `done` for this account, so a publish never overwrites a vault
 *    this session hasn't read (or confirmed verifiably empty).
 *  - **Restore:** a decrypt-miss (key wrapped only to a prior device) triggers a
 *    session-once background pull → `openKeyVault` → merge into the in-memory caches.
 *  - **Merge before seal:** every publish first RE-OPENS the remote vault and merges
 *    it into the in-memory caches, then seals the union (`runPublish`): the vault
 *    is one last-write-wins record, so a seal without it would overwrite keys
 *    another device of this wallet added since our restore.
 *  - **Blocked:** a vault our own key can't open, or a 404 for a vault this device has
 *    seen before, pauses backups until the user confirms "Replace backup"
 *    (`KeyVaultBanner`).
 *  - **Paused:** the channel keyring refuses to export (`ChannelKeyringError`
 *    `vault_too_large` — the keys that must be kept exceed the node's vault size
 *    budget — or `opaque_overflow` — the vault holds more unknown entries than this
 *    client keeps): no backup is made (it would shrink the vault) and the banner
 *    says so. Never silently continued as if backed up.
 *
 * The wallet backup key is derived ONCE per session (a `signMessage` popup for
 * external wallets; silent for built-in), and only from a signature VERIFIED to come
 * from the connected wallet (lib/walletSigVerify.ts). If the extension signs as a
 * different account, nothing is derived and the wallet is not asked again until the
 * user presses Retry or the session changes.
 */
import { createSignal } from 'solid-js';
import * as ed from '@noble/ed25519';
import { keccak_256 } from '@noble/hashes/sha3.js';
import {
  deriveVaultKeksFromSig,
  sealKeyVault,
  openKeyVault,
  normalizeWalletSig,
  addressToPubkey,
  VAULT_SIGN_CLAIM,
  ChannelKeyringError,
  type VaultKeyring,
} from '@ogmara/sdk';
import { getClient } from './api';
import { walletAddress } from './auth';
import { walletSignFn } from './deviceEnc';
import {
  setKeyringChangeListener,
  setVaultRestoreRequester,
  exportConvKeysForVault,
  importConvKeysFromVault,
} from './dmCrypto';
import {
  prepareChannelExport,
  commitChannelExport,
  channelKeyringEmpty,
  importChannelKeysFromVault,
  planChannelKeyPrune,
  applyChannelKeyPrune,
} from './channelCrypto';
import type { PruneLevel, PrunePlan } from './channelKeyCore';
import { e2elog } from './e2eDebug';
import { classifyVaultExportError } from './channelKeyCore';
import { getSwitchGeneration, getWalletScope } from './walletScope';
import { knownNetwork } from './clientNetwork';
import { createVaultNetworkGate } from './vaultNetworkGate';
import {
  MARKER_SEEN, MARKER_V2_NUDGE, MARKER_V2_RECOVERY, MARKER_V2_SEEN, readMarker, readSeen, writeMarker, writeSeen,
} from './vaultMarkers';
import { verifyWalletSig, type WalletSigCrypto } from './walletSigVerify';
import {
  createBackupKeySource,
  createVaultController,
  usable,
  type PublishOutcome,
  type AccountStamp,
} from './keyVaultCore';
import { createV2Engine, type V2ActionResult, type V2Status } from './keyVaultV2Core';
import { confirmV2AbsentOnPeers } from './keyVaultV2Peers';
import { nodePqState } from './pqNode';

const sigCrypto: WalletSigCrypto = {
  keccak256: keccak_256,
  ed25519Verify: (sig, msg, pub) => ed.verifyAsync(sig, msg, pub),
  addressToPubkey,
  normalize: normalizeWalletSig,
};

/**
 * What the user needs to act on, if anything (drives `KeyVaultBanner`).
 * `too-large` / `overflow`: backups paused because the channel keyring refused
 * to export (see the module comment); Replace cannot help there.
 */
export type KeyVaultIssueKind =
  | 'wallet-mismatch' | 'unreadable' | 'missing' | 'too-large' | 'overflow'
  // Vault v2 (web 0.88.0, clients §8.5.1), each separate from the v1 state:
  | 'v2-unreadable' | 'v2-missing' | 'v2-needs-update'
  /** Our recovery code's slot vanished from the v2 header: create a new code. */
  | 'v2-code-invalid';
export interface KeyVaultIssue {
  kind: KeyVaultIssueKind;
  /** The connected wallet the issue is about. */
  wallet: string;
}

const [issueRaw, setIssueRaw] = createSignal<KeyVaultIssue | null>(null);

/** Why the last export was refused, for the wallet it was refused for (null = exports work). */
let exportPause: { kind: 'too-large' | 'overflow'; wallet: string; generation: number } | null = null;

/**
 * The current key-vault problem for the connected wallet, or null. Reactive
 * (Solid signal); an issue recorded for another wallet reads as null.
 */
export function keyVaultIssue(): KeyVaultIssue | null {
  const issue = issueRaw();
  const w = walletAddress();
  return issue && w && issue.wallet === w ? issue : null;
}

const keySource = createBackupKeySource({
  currentWallet: walletAddress,
  generation: getSwitchGeneration,
  sign: () => walletSignFn()(VAULT_SIGN_CLAIM),
  verify: (wallet, raw) => verifyWalletSig(sigCrypto, wallet, VAULT_SIGN_CLAIM, raw),
  // One verified signature → the v1 key AND the v2 SIG-slot KEK (no extra prompt).
  derive: deriveVaultKeksFromSig,
  log: e2elog,
  onIssueChange: () => refreshIssue(),
});

/**
 * The keyring to seal. A `ChannelKeyringError` (`vault_too_large`,
 * `opaque_overflow`, `stale`) propagates — `classifySnapshotError` maps it —
 * after recording the pause for the banner; a successful export clears it.
 */
/** The commit token of each prepared snapshot (two-step export), until it is published. */
const exportTokens = new WeakMap<VaultKeyring, { token: Parameters<typeof commitChannelExport>[0]; generation: number }>();

function currentKeyring(): VaultKeyring {
  let chan: Record<string, Uint8Array>;
  let prepared: ReturnType<typeof prepareChannelExport>;
  try {
    prepared = prepareChannelExport();
    chan = prepared.chan;
  } catch (e) {
    const w = walletAddress();
    if (e instanceof ChannelKeyringError && e.code !== 'stale' && w) {
      const kind = e.code === 'vault_too_large' ? 'too-large' : 'overflow';
      const changed = exportPause?.kind !== kind || exportPause.wallet !== w;
      exportPause = { kind, wallet: w, generation: getSwitchGeneration() };
      if (changed) e2elog('keyvault: backup paused, the channel keyring refused to export', { reason: e.code });
      refreshIssue();
    }
    throw e;
  }
  if (exportPause) {
    exportPause = null;
    refreshIssue();
  }
  const kr: VaultKeyring = { conv: exportConvKeysForVault(), chan };
  exportTokens.set(kr, { token: prepared.token, generation: prepared.generation });
  return kr;
}

/** After a SUCCESSFUL publish only: mark the published channel keys persisted. */
function commitKeyring(kr: VaultKeyring): void {
  const t = exportTokens.get(kr);
  if (!t) return;
  exportTokens.delete(kr);
  commitChannelExport(t.token, t.generation);
}

/** Anything to back up, without building an export (DM keys, channel keys, kept unknown entries). */
function hasKeys(): boolean {
  return Object.keys(exportConvKeysForVault()).length > 0 || !channelKeyringEmpty();
}

/** Map an export refusal to the publish outcome (`paused`: surfaced, never treated as backed up). */
const classifySnapshotError = classifyVaultExportError;

const isEmptyKeyring = (kr: VaultKeyring): boolean =>
  Object.keys(kr.conv).length === 0 && Object.keys(kr.chan).length === 0;

/**
 * The vault markers belong to one wallet on one network (vaultMarkers.ts).
 * Read only while per-wallet storage points at `wallet`; null = can't tell now.
 */
function seenMarker(wallet: string): boolean | null {
  if (getWalletScope() !== wallet) return null;
  return readSeen(localStorage, MARKER_SEEN, knownNetwork(), wallet);
}

/** Set the marker, only while per-wallet storage points at `wallet`. */
function markSeen(wallet: string): void {
  if (getWalletScope() !== wallet) return;
  const net = knownNetwork();
  if (net) writeSeen(localStorage, MARKER_SEEN, net, wallet);
}

function v2SeenMarker(wallet: string): boolean | null {
  if (getWalletScope() !== wallet) return null;
  return readSeen(localStorage, MARKER_V2_SEEN, knownNetwork(), wallet);
}

/** The nudge row of the active wallet on this network ('' = never migrated here, or can't tell). */
function readNudge(wallet: string): string {
  const net = knownNetwork();
  return net && getWalletScope() === wallet ? readMarker(localStorage, MARKER_V2_NUDGE, net, wallet) : '';
}
function writeNudge(wallet: string, value: 'pending' | 'done'): void {
  const net = knownNetwork();
  if (net && getWalletScope() === wallet) writeMarker(localStorage, MARKER_V2_NUDGE, net, wallet, value);
}

const gate = createVaultNetworkGate({
  network: knownNetwork,
  retry: () => {
    const k = v2.status().kind;
    if (k === 'blocked' || k === 'unsupported') v2.retry();
    ensureKeyVaultRestored();
  },
  defer: (fn) => void setTimeout(fn, 0),
});

/** Records the marker of a publish that was accepted on a network the page has since left, for the account that sent it. */
function seenOn(base: typeof MARKER_SEEN | typeof MARKER_V2_SEEN): (network: 'mainnet' | 'testnet') => void {
  const wallet = walletAddress();
  return (network) => {
    if (wallet && getWalletScope() === wallet) writeSeen(localStorage, base, network, wallet);
  };
}

/** Bumped on every v2 state change, so `keyVaultV2Status()` is reactive. */
const [v2Tick, setV2Tick] = createSignal(0);
/** The wallet whose recovery code stopped working (latched until dismissed or the session changes). */
let codeInvalidFor: { wallet: string; generation: number } | null = null;

const v2 = createV2Engine({
  currentWallet: walletAddress,
  generation: getSwitchGeneration,
  log: e2elog,
  // An unreachable `/health` is "ask again later", never "unsupported" (audit N-R3-5).
  supported: async () => {
    const st = await gate.run(nodePqState);
    if (!st.reachable) {
      gate.noteFailure();
      throw new Error('node /health unavailable');
    }
    return st.vaultV2;
  },
  ensureKeys: async () => {
    const owned = await keySource.ensure();
    const w = walletAddress();
    if (!owned || !w || !usable(owned, w) || !owned.v2Kek || !owned.v2Kek.some((b) => b !== 0)) return null;
    return { wallet: w, sigKek: owned.v2Kek, walletPubkey: addressToPubkey(w) };
  },
  fetch: async () => {
    const r = await gate.run(() => getClient().getKeyVaultV2());
    return r.status === 'found' ? r : { status: 'not_found' };
  },
  publish: async (data) => {
    await gate.run(() => getClient().syncKeyVaultV2(data), seenOn(MARKER_V2_SEEN));
    e2elog('keyvault v2: published', { bytes: data.encrypted_vault.length });
  },
  importKeys: (keyring) => ({
    conv: importConvKeysFromVault(keyring.conv),
    chan: importChannelKeysFromVault(keyring.chan),
  }),
  snapshot: currentKeyring,
  seenMarker: v2SeenMarker,
  markSeen: (wallet) => {
    const net = knownNetwork();
    if (net && getWalletScope() === wallet) writeSeen(localStorage, MARKER_V2_SEEN, net, wallet);
  },
  recoveryMarker: (wallet) => {
    const net = knownNetwork();
    return net && getWalletScope() === wallet ? readMarker(localStorage, MARKER_V2_RECOVERY, net, wallet) || null : null;
  },
  setRecoveryMarker: (wallet, idHex) => {
    const net = knownNetwork();
    if (net && getWalletScope() === wallet) writeMarker(localStorage, MARKER_V2_RECOVERY, net, wallet, idHex ?? '');
  },
  onRecoveryCodeInvalid: (wallet) => {
    codeInvalidFor = { wallet, generation: getSwitchGeneration() };
    refreshIssue();
  },
  confirmAbsent: confirmV2AbsentOnPeers,
  requestPublish: () => controller.scheduleBackup(),
  onMigrated: (wallet) => {
    if (getWalletScope() === wallet && readNudge(wallet) === '') {
      writeNudge(wallet, 'pending');
      setV2Tick((n) => n + 1);
    }
  },
  onStateChange: () => {
    setV2Tick((n) => n + 1);
    refreshIssue();
  },
  now: Date.now,
});

const controller = createVaultController({
  currentWallet: walletAddress,
  generation: getSwitchGeneration,
  ensureBackupKey: () => keySource.ensure(),
  log: e2elog,
  fetchVault: () => gate.run(() => getClient().getKeyVault()), // null only on a true 404
  open: openKeyVault,
  importKeys: (keyring) => ({
    conv: importConvKeysFromVault(keyring.conv),
    chan: importChannelKeysFromVault(keyring.chan),
  }),
  seenMarker,
  markSeen,
  snapshot: currentKeyring,
  hasKeys,
  commit: commitKeyring,
  classifySnapshotError,
  isEmpty: isEmptyKeyring,
  seal: sealKeyVault,
  publish: async (sealed) => {
    await gate.run(() => getClient().syncKeyVault(sealed), seenOn(MARKER_SEEN));
    e2elog('keyvault: backup published', { bytes: sealed.encrypted_vault.length });
  },
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  onStateChange: () => refreshIssue(),
  v2: v2.hooks,
});

function refreshIssue(): void {
  const w = walletAddress();
  if (!w) {
    setIssueRaw(null);
    return;
  }
  const m = keySource.mismatch();
  if (m && m.wallet === w && m.generation === getSwitchGeneration()) {
    setIssueRaw({ kind: 'wallet-mismatch', wallet: w });
    return;
  }
  const st = controller.status();
  const v2now = v2.status();
  // Both unreadable (the wallet's signature changed): the v2 recovery code is
  // the way out, so its issue wins (audit N-R3-6).
  if (st.restore === 'blocked' && st.blockReason && !(v2now.kind === 'blocked' && v2now.reason === 'unreadable')) {
    setIssueRaw({ kind: st.blockReason, wallet: w });
    return;
  }
  const p = exportPause;
  if (p && p.wallet === w && p.generation === getSwitchGeneration()) {
    setIssueRaw({ kind: p.kind, wallet: w });
    return;
  }
  const v2s = v2.status();
  if (v2s.kind === 'blocked') {
    const kind = v2s.reason === 'unreadable' ? 'v2-unreadable' : v2s.reason === 'missing' ? 'v2-missing' : 'v2-needs-update';
    setIssueRaw({ kind, wallet: w });
    return;
  }
  const c = codeInvalidFor;
  setIssueRaw(c && c.wallet === w && c.generation === getSwitchGeneration() ? { kind: 'v2-code-invalid', wallet: w } : null);
}

/** Forget the cached backup key + all session state (call on wallet disconnect/switch).
 *  Cancels any pending backup so a debounced publish can't fire under a NEW wallet,
 *  and clears the wallet-mismatch latch. */
export function clearKeyVaultSession(): void {
  gate.clear();
  keySource.clear();
  controller.clearSession();
  v2.clearSession();
  exportPause = null;
  codeInvalidFor = null;
  refreshIssue();
}

/** Pull + decrypt the vault and merge restored keys into the in-memory caches.
 *  Session-once, coalesced and idempotent; safe to call from a decrypt-miss render
 *  path. A transient failure stays retryable; `blocked` waits for the user. */
export function tryRestoreKeyVault(): void {
  controller.tryRestore();
}

/** User Retry (banner): ask the wallet again after a mismatch, and re-check a
 *  blocked vault. */
export function retryKeyVault(): void {
  keySource.clearMismatch();
  controller.retry();
  if (v2.status().kind === 'blocked') v2.retry();
  // A paused export is re-tried by attempting a backup (it re-exports).
  if (exportPause) controller.scheduleBackup();
  refreshIssue();
}

/** The account a confirmation is being asked FOR: capture it BEFORE opening the
 *  confirm and pass it to {@link replaceKeyVault}. */
export function keyVaultAccount(): AccountStamp | null {
  const wallet = walletAddress();
  return wallet ? { wallet, generation: getSwitchGeneration() } : null;
}

/** User-confirmed "Replace backup" (banner, behind a confirm): overwrite an
 *  unreadable / missing remote vault with this device's keyring. Only acts while
 *  restore is `blocked`, and only for `forAccount` — the account the user
 *  confirmed for. If the active wallet or switch generation changed while the
 *  confirm was open, returns 'stale' and publishes nothing. */
export async function replaceKeyVault(forAccount?: AccountStamp | null): Promise<PublishOutcome> {
  if (forAccount === null) return 'stale';
  const out = await controller.replace(forAccount);
  refreshIssue();
  return out;
}

/**
 * The next prune step to offer while backups are paused as too large: a DRY
 * RUN (nothing removed) of the least risky level, from `from` on, that would
 * remove something — `nodeServed` (default, zero risk), then `memberWraps`
 * (the one flooded channel), `restoredAlternates` (may hold our own outranked
 * keys: `byClass.ownAlternatesAtRisk`), `restoredPrimaries` (last resort:
 * likely our own history). Null when no pause is active or nothing is left.
 */
export function previewKeyVaultPrune(from?: PruneLevel): PrunePlan | null {
  if (keyVaultIssue()?.kind !== 'too-large') return null;
  return planChannelKeyPrune(getSwitchGeneration(), from);
}

/**
 * Apply a USER-CONFIRMED prune plan (whose dry run the confirm showed): only
 * for `forAccount` — captured BEFORE the confirm opened — and only while the
 * too-large pause is active; then one backup attempt (re-import of the
 * remote skips the pruned keys, so the vault shrinks). 'stale' when the
 * account changed meanwhile.
 */
export function pruneKeyVaultAndRetry(
  forAccount: AccountStamp | null, plan: PrunePlan,
): { removedCount: number } | 'stale' | 'not-paused' {
  if (!forAccount || walletAddress() !== forAccount.wallet || getSwitchGeneration() !== forAccount.generation) return 'stale';
  if (keyVaultIssue()?.kind !== 'too-large') return 'not-paused';
  const removedCount = applyChannelKeyPrune(plan, forAccount.generation);
  e2elog('keyvault: user pruned channel keys', { level: plan.level, removedCount });
  if (removedCount > 0) void controller.backupNow().finally(() => refreshIssue());
  return { removedCount };
}

// --- Vault v2 (web 0.88.0, clients §8.5.1) ---------------------------------------

/** The v2 vault state of the active account (reactive). */
export function keyVaultV2Status(): V2Status {
  v2Tick();
  return v2.status();
}

/**
 * "Create recovery code" (Settings → Encryption): add a RECOVERY_CODE slot for
 * `codeBytes` (20 bytes from `generateRecoveryCode`, shown once and retyped by
 * the user). `needs_mint_confirm`: no v2 vault could be confirmed — ask the
 * user to accept the warning, then call again with `confirmUnverifiedMint`.
 * `done` only after the node served the vault back with the slot opening.
 */
export async function createKeyVaultRecoveryCode(codeBytes: Uint8Array, confirmUnverifiedMint: boolean): Promise<V2ActionResult> {
  const out = await v2.createRecoveryCode(codeBytes, confirmUnverifiedMint);
  if (out === 'done') codeInvalidFor = null;
  refreshIssue();
  return out;
}

/** "Restore with recovery code" (banner on `v2-unreadable`, Settings). */
export async function restoreKeyVaultWithRecoveryCode(codeBytes: Uint8Array): Promise<V2ActionResult> {
  keySource.clearMismatch();
  const out = await v2.restoreWithRecoveryCode(codeBytes);
  refreshIssue();
  return out;
}

/**
 * v2 Replace, after TWO separate confirmations (the UI shows both): mints a
 * new vault root key; every key only the old v2 backup held and every older
 * recovery code stop working. Only from `v2-unreadable` / `v2-missing`, and
 * only for `forAccount` (captured before the first confirm opened).
 */
export async function replaceKeyVaultV2(forAccount: AccountStamp | null): Promise<V2ActionResult> {
  if (!forAccount) return 'stale';
  const out = await v2.replace(forAccount);
  refreshIssue();
  return out;
}

/**
 * Whether to show the one-time recovery-code nudge (after the first v1 → v2
 * migration): pending, a v2 vault is held and no code of ours exists. Reactive.
 */
export function keyVaultRecoveryNudge(): boolean {
  v2Tick();
  const w = walletAddress();
  if (!w || readNudge(w) !== 'pending') return false;
  const s = v2.status();
  return s.kind === 'held' && !s.hasRecoverySlot;
}

/** Dismiss the nudge for good (also when the user follows it). */
export function dismissKeyVaultRecoveryNudge(): void {
  const w = walletAddress();
  if (w) writeNudge(w, 'done');
  setV2Tick((n) => n + 1);
}

/** Dismiss the "recovery code no longer valid" notice. */
export function dismissKeyVaultCodeNotice(): void {
  codeInvalidFor = null;
  refreshIssue();
}

/** Run the session restore now (Settings opens it: v2 state then reflects the node). */
export function ensureKeyVaultRestored(): void {
  controller.tryRestore();
  // v1 may already be `done` while v2 is still idle (its `/health` read
  // failed earlier this session): retry v2 alone (audit N-R4-2).
  if (v2.status().kind === 'idle') void v2.hooks.restore();
}

/** The configured network was just pinned (index.tsx): retry what failed or had to wait before. */
export const onVaultNetworkPinned = (): void => gate.onPinned();

// Register into the crypto caches at module load (imported for side effects).
setKeyringChangeListener(() => controller.scheduleBackup());
setVaultRestoreRequester(tryRestoreKeyVault);
