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
  deriveVaultBackupKey,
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
import { getSetting, setSetting } from './settings';
import { verifyWalletSig, type WalletSigCrypto } from './walletSigVerify';
import {
  createBackupKeySource,
  createVaultController,
  type PublishOutcome,
  type AccountStamp,
} from './keyVaultCore';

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
export type KeyVaultIssueKind = 'wallet-mismatch' | 'unreadable' | 'missing' | 'too-large' | 'overflow';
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
  derive: deriveVaultBackupKey,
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

/** `keyVaultSeen` holds the wallet address itself, read only while per-wallet
 *  storage points at that wallet (null = can't tell now). */
function seenMarker(wallet: string): boolean | null {
  if (getWalletScope() !== wallet) return null;
  return getSetting('keyVaultSeen') === wallet;
}

function markSeen(wallet: string): void {
  if (getWalletScope() !== wallet) return;
  if (getSetting('keyVaultSeen') !== wallet) setSetting('keyVaultSeen', wallet);
}

const controller = createVaultController({
  currentWallet: walletAddress,
  generation: getSwitchGeneration,
  ensureBackupKey: () => keySource.ensure(),
  log: e2elog,
  fetchVault: () => getClient().getKeyVault(), // null only on a true 404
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
    await getClient().syncKeyVault(sealed);
    e2elog('keyvault: backup published', { bytes: sealed.encrypted_vault.length });
  },
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  onStateChange: () => refreshIssue(),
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
  if (st.restore === 'blocked' && st.blockReason) {
    setIssueRaw({ kind: st.blockReason, wallet: w });
    return;
  }
  const p = exportPause;
  setIssueRaw(p && p.wallet === w && p.generation === getSwitchGeneration() ? { kind: p.kind, wallet: w } : null);
}

/** Forget the cached backup key + all session state (call on wallet disconnect/switch).
 *  Cancels any pending backup so a debounced publish can't fire under a NEW wallet,
 *  and clears the wallet-mismatch latch. */
export function clearKeyVaultSession(): void {
  keySource.clear();
  controller.clearSession();
  exportPause = null;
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

// Register into the crypto caches at module load (imported for side effects).
setKeyringChangeListener(() => controller.scheduleBackup());
setVaultRestoreRequester(tryRestoreKeyVault);
