/**
 * Key-vault banner — surfaces when message-key backups are paused to protect
 * the remote key vault (lib/keyVault.ts):
 *
 *  - `wallet-mismatch`: the wallet signed the vault request as a different
 *    account than the connected one (e.g. the account was switched inside the
 *    Klever Extension). Nothing is derived or published; Retry asks again.
 *  - `unreadable` / `missing`: the node's vault can't be opened with this
 *    wallet's key, or the node has no copy of a vault this device has seen.
 *    Backups wait; "Replace backup" (behind a confirm) overwrites the node's
 *    vault with this device's keys, which can lose keys only the old backup had.
 *  - `too-large` / `overflow`: the channel keyring refused to export (the keys
 *    to keep exceed the vault budget / the vault holds more unknown entries
 *    than this app keeps). No backup is made — it would shrink the vault. For
 *    `too-large` the user may "Free up space": one prune level per click,
 *    least risky first (node-served keys, then one flooded channel's member
 *    wraps, then restored alternates — may hold own outranked keys — and as
 *    the last resort, behind two confirms, restored history keys); every level
 *    is a dry run whose counts the confirm shows before anything is removed.
 *    Replace is not offered (it cannot help).
 */

import { Component, Show, createSignal, createEffect } from 'solid-js';
import { t } from '../i18n/init';
import { authStatus } from '../lib/auth';
import {
  keyVaultIssue, keyVaultAccount, retryKeyVault, replaceKeyVault, previewKeyVaultPrune, pruneKeyVaultAndRetry,
  replaceKeyVaultV2, restoreKeyVaultWithRecoveryCode, dismissKeyVaultCodeNotice,
  keyVaultRecoveryNudge, dismissKeyVaultRecoveryNudge,
} from '../lib/keyVault';
import { navigate } from '../lib/router';
import { parseRecoveryCode } from '@ogmara/sdk';
import { replaceResultMessageKey } from '../lib/keyVaultCore';

const shortAddr = (a: string) => (a.length > 20 ? `${a.slice(0, 10)}…${a.slice(-6)}` : a);

export const KeyVaultBanner: Component = () => {
  const [busy, setBusy] = createSignal(false);
  const [resultMsg, setResultMsg] = createSignal('');
  // Dismissible per occurrence: a NEW issue (kind or wallet change) re-shows it.
  const [dismissed, setDismissed] = createSignal(false);
  let lastKey = '';
  createEffect(() => {
    const issue = keyVaultIssue();
    const key = issue ? `${issue.kind}:${issue.wallet}` : '';
    if (key !== lastKey) {
      setDismissed(false);
      if (key) setResultMsg('');
    }
    lastKey = key;
  });

  const visible = () => authStatus() === 'ready' && !!keyVaultIssue() && !dismissed();
  const isMismatch = () => keyVaultIssue()?.kind === 'wallet-mismatch';
  const isPaused = () => {
    const k = keyVaultIssue()?.kind;
    return k === 'too-large' || k === 'overflow';
  };
  const isTooLarge = () => keyVaultIssue()?.kind === 'too-large';
  /** Vault v2 issues (web 0.88.0): their own actions, never the v1 Replace. */
  const v2Kind = () => {
    const k = keyVaultIssue()?.kind;
    return k && k.startsWith('v2-') ? k : null;
  };

  const title = () => (isMismatch() ? t('keyvault_mismatch_title') : t('keyvault_blocked_title'));
  const body = () => {
    const issue = keyVaultIssue();
    if (!issue) return '';
    if (issue.kind === 'wallet-mismatch') return t('keyvault_mismatch_body', { wallet: shortAddr(issue.wallet) });
    switch (issue.kind) {
      case 'v2-unreadable': return t('keyvault_v2_unreadable_body');
      case 'v2-missing': return t('keyvault_v2_missing_body');
      case 'v2-needs-update': return t('keyvault_v2_needs_update_body');
      case 'v2-code-invalid': return t('keyvault_v2_code_invalid_body');
      case 'unreadable': return t('keyvault_unreadable_body');
      case 'too-large': return t('keyvault_too_large_body');
      case 'overflow': return t('keyvault_overflow_body');
      default: return t('keyvault_missing_body');
    }
  };

  /**
   * The user-confirmed prune ladder (one level per click, least risky first):
   * a DRY RUN of the next level that would remove something, a confirm that
   * shows its counts, then the prune and one backup retry. The last resort
   * (restored primary-name keys: most likely our own history) needs a
   * second, more strongly worded confirm.
   */
  const handlePrune = () => {
    // Captured before any confirm: the prune runs only for THIS account.
    const account = keyVaultAccount();
    if (!account) return;
    setResultMsg('');
    const plan = previewKeyVaultPrune();
    if (!plan) {
      setResultMsg(t('keyvault_prune_nothing'));
      return;
    }
    const cls = plan.result.byClass;
    const kb = (bytes: number) => Math.max(1, Math.round(bytes / 1024));
    let ok: boolean;
    switch (plan.level) {
      case 'nodeServed':
        ok = window.confirm(t('keyvault_prune_confirm', { count: cls.nodeServed.count, kb: kb(cls.nodeServed.bytes) }));
        break;
      case 'memberWraps':
        ok = window.confirm(t('keyvault_prune_members_confirm', { count: cls.memberWraps.count, kb: kb(cls.memberWraps.bytes) }));
        break;
      case 'restoredAlternates':
        ok = window.confirm(t('keyvault_prune_alternates_confirm', {
          count: cls.restoredAlternates.count, kb: kb(cls.restoredAlternates.bytes), atRisk: cls.ownAlternatesAtRisk.count,
        }));
        break;
      case 'restoredPrimaries':
        ok = window.confirm(t('keyvault_prune_primaries_confirm', { count: cls.restoredPrimaries.count, kb: kb(cls.restoredPrimaries.bytes) }))
          && window.confirm(t('keyvault_prune_primaries_confirm2', { count: cls.restoredPrimaries.count }));
        break;
    }
    if (!ok) return;
    const out = pruneKeyVaultAndRetry(account, plan);
    if (out === 'stale' || out === 'not-paused') return;
    setResultMsg(out.removedCount > 0 ? t('keyvault_pruned', { count: out.removedCount }) : t('keyvault_prune_nothing'));
  };

  const handleRetry = () => {
    setResultMsg('');
    retryKeyVault();
  };

  /**
   * v2 Replace: TWO separate, labelled confirmations (clients §8.5.1) — the
   * second one names what is lost: every key only the old v2 backup holds
   * and every existing recovery code.
   */
  const handleReplaceV2 = async () => {
    const account = keyVaultAccount();
    if (!account) return;
    if (!window.confirm(t('keyvault_v2_replace_confirm1'))) return;
    if (!window.confirm(t('keyvault_v2_replace_confirm2'))) return;
    setBusy(true);
    setResultMsg('');
    try {
      const out = await replaceKeyVaultV2(account);
      // 'adopted': another node still had the vault — nothing was replaced, old codes still work.
      // 'unreadable': another node holds a copy this wallet can't open — nothing replaced.
      setResultMsg(out === 'adopted' ? '' : out === 'unreadable' ? t('keyvault_v2_peer_unreadable') : out === 'done' ? t('keyvault_v2_replaced') : out === 'needs_update' ? t('keyvault_v2_needs_update_body') : out === 'stale' ? '' : t('keyvault_replace_failed'));
    } finally {
      setBusy(false);
    }
  };

  const handleRecoveryCode = async () => {
    const input = window.prompt(t('recovery_restore_explain'));
    if (!input) return;
    const p = parseRecoveryCode(input);
    if (!p.ok) {
      setResultMsg(t('recovery_check_code'));
      return;
    }
    setBusy(true);
    setResultMsg('');
    try {
      const out = await restoreKeyVaultWithRecoveryCode(p.codeBytes);
      setResultMsg(out === 'done' ? t('recovery_restored')
        : out === 'wrong_code' ? t('recovery_wrong_code')
          : out === 'not_allowed' ? t('recovery_no_v2_backup')
            : out === 'needs_update' ? t('recovery_needs_update') : t('recovery_restore_failed'));
    } finally {
      p.codeBytes.fill(0);
      setBusy(false);
    }
  };

  const handleReplace = async () => {
    // The confirmation is for THIS account: capture it before the confirm
    // opens. If the account changes meanwhile, Replace refuses ('stale')
    // instead of overwriting the other account's vault.
    const account = keyVaultAccount();
    if (!account) return;
    if (!window.confirm(t('keyvault_replace_confirm'))) return;
    setBusy(true);
    setResultMsg('');
    try {
      const out = await replaceKeyVault(account);
      // 'empty' unblocked backups but published nothing: never claim "replaced".
      const msgKey = replaceResultMessageKey(out);
      if (msgKey) setResultMsg(t(msgKey));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Show when={visible()}>
        <div class="keyvault-banner" role="alert">
          <div class="keyvault-banner-text">
            <strong>{title()}</strong>
            <span>{body()}</span>
          </div>
          <div class="keyvault-banner-actions">
            <Show when={v2Kind() !== 'v2-code-invalid'}>
              <button type="button" class="keyvault-banner-btn" onClick={handleRetry} disabled={busy()}>
                {t('keyvault_retry')}
              </button>
            </Show>
            <Show when={v2Kind() === 'v2-unreadable'}>
              <button type="button" class="keyvault-banner-btn-secondary" onClick={handleRecoveryCode} disabled={busy()}>
                {t('recovery_restore')}
              </button>
            </Show>
            <Show when={v2Kind() === 'v2-unreadable' || v2Kind() === 'v2-missing'}>
              <button type="button" class="keyvault-banner-btn-secondary" onClick={handleReplaceV2} disabled={busy()}>
                {t('keyvault_v2_replace')}
              </button>
            </Show>
            <Show when={!isMismatch() && !isPaused() && !v2Kind()}>
              <button
                type="button"
                class="keyvault-banner-btn-secondary"
                onClick={handleReplace}
                disabled={busy()}
              >
                {t('keyvault_replace')}
              </button>
            </Show>
            <Show when={isTooLarge()}>
              <button
                type="button"
                class="keyvault-banner-btn-secondary"
                onClick={handlePrune}
                disabled={busy()}
              >
                {t('keyvault_prune')}
              </button>
            </Show>
            <button
              type="button"
              class="keyvault-banner-dismiss"
              title={t('keyvault_dismiss')}
              aria-label={t('keyvault_dismiss')}
              onClick={() => {
                if (v2Kind() === 'v2-code-invalid') dismissKeyVaultCodeNotice();
                setDismissed(true);
              }}
            >
              ✕
            </button>
          </div>
        </div>
      </Show>
      {/* One-time nudge after the first v1 → v2 migration (clients §8.5.1). */}
      <Show when={authStatus() === 'ready' && !keyVaultIssue() && keyVaultRecoveryNudge()}>
        <div class="keyvault-banner keyvault-banner-result" role="status">
          <span>{t('recovery_nudge')}</span>
          <div class="keyvault-banner-actions">
            <button
              type="button"
              class="keyvault-banner-btn"
              onClick={() => { dismissKeyVaultRecoveryNudge(); navigate('/settings'); }}
            >
              {t('recovery_create')}
            </button>
            <button
              type="button"
              class="keyvault-banner-dismiss"
              title={t('keyvault_dismiss')}
              aria-label={t('keyvault_dismiss')}
              onClick={() => dismissKeyVaultRecoveryNudge()}
            >
              ✕
            </button>
          </div>
        </div>
      </Show>
      <Show when={resultMsg()}>
        <div class="keyvault-banner keyvault-banner-result" role="status" aria-live="polite">
          <span>{resultMsg()}</span>
          <button
            type="button"
            class="keyvault-banner-dismiss"
            title={t('keyvault_dismiss')}
            aria-label={t('keyvault_dismiss')}
            onClick={() => setResultMsg('')}
          >
            ✕
          </button>
        </div>
      </Show>
      <style>{`
        .keyvault-banner {
          display: flex; flex-wrap: wrap; gap: var(--spacing-md);
          align-items: center; justify-content: space-between;
          padding: var(--spacing-sm) var(--spacing-md);
          background: color-mix(in srgb, var(--color-warning) 14%, var(--color-bg-secondary));
          border-bottom: 1px solid var(--color-warning);
          color: var(--color-text-primary);
          font-size: var(--font-size-sm);
        }
        .keyvault-banner-result {
          background: var(--color-bg-secondary);
          border-bottom: 1px solid var(--color-border);
        }
        .keyvault-banner-text {
          display: flex; flex-direction: column; gap: 2px;
          flex: 1; min-width: 240px;
        }
        .keyvault-banner-text strong { font-weight: 600; }
        .keyvault-banner-actions { display: flex; flex-wrap: wrap; gap: var(--spacing-xs); flex-shrink: 0; }
        .keyvault-banner-btn {
          background: var(--color-warning); color: var(--color-text-inverse);
          border: none; padding: 6px 14px; border-radius: var(--radius-sm);
          font-weight: 600; cursor: pointer; font-size: var(--font-size-sm);
        }
        .keyvault-banner-btn-secondary {
          background: transparent; color: var(--color-text-primary);
          border: 1px solid var(--color-border-strong);
          padding: 6px 14px; border-radius: var(--radius-sm);
          cursor: pointer; font-size: var(--font-size-sm);
        }
        .keyvault-banner-btn:disabled,
        .keyvault-banner-btn-secondary:disabled { opacity: 0.6; cursor: not-allowed; }
        .keyvault-banner-dismiss {
          background: transparent; color: var(--color-text-secondary);
          border: none; padding: 4px 8px; border-radius: var(--radius-sm);
          cursor: pointer; font-size: var(--font-size-md); line-height: 1;
        }
        .keyvault-banner-dismiss:hover { color: var(--color-text-primary); }
        .keyvault-banner button:focus-visible {
          outline: 2px solid var(--color-accent-primary); outline-offset: 2px;
        }
      `}</style>
    </>
  );
};
