/**
 * WalletView — full wallet management with on-chain features.
 *
 * Supports:
 * - Built-in wallet (create/import/export)
 * - Klever Extension connection + on-chain registration
 * - K5 mobile wallet delegation
 * - Tipping, device delegation, channel creation
 */

import { Component, createSignal, Show } from 'solid-js';
import { t } from '../i18n/init';
import { RegistrationCostPanel } from '../components/RegistrationCostPanel';
import type { RegistrationCost } from '../lib/registration';
import { loadRegistrationCost } from '../lib/registration';
import {
  authStatus,
  walletAddress,
  walletSource,
  isRegistered,
  generateWallet,
  connectWithKey,
  disconnectWallet,
  connectKleverExtension,
  setRegistrationStatus,
  checkRegistrationStatus,
  getSigner,
} from '../lib/auth';
import { decodeDeviceLinkCode, signDeviceDelegation, type DeviceDelegationProof } from '@ogmara/sdk';
import { vaultExportKey, deviceVaultGetSigner, deviceVaultInit } from '../lib/vault';
import {
  kleverAvailable,
  kleverConnecting,
  connectExtension,
  registerUser,
  delegateDevice,
  DeviceProofError,
  contractAddress,
  revokeDevice,
  waitForTxResult,
} from '../lib/klever';
import { navigate } from '../lib/router';

export const WalletView: Component = () => {
  // The cost the panel actually displayed, so the signed amount matches it.
  const [shownCost, setShownCost] = createSignal<RegistrationCost | null>(null);
  const [importKey, setImportKey] = createSignal('');
  const [showExport, setShowExport] = createSignal(false);
  const [exportedKey, setExportedKey] = createSignal('');
  const [error, setError] = createSignal('');
  const [txPending, setTxPending] = createSignal(false);
  const [txResult, setTxResult] = createSignal<string | null>(null);
  // Broadcast is not success: the contract can still refuse the call.
  const [txConfirmed, setTxConfirmed] = createSignal(false);

  /** Show a broadcast transaction, then its on-chain result: false = none yet; throws if it failed. */
  const trackTx = async (txHash: string): Promise<boolean> => {
    setTxConfirmed(false);
    setTxResult(txHash);
    try {
      const confirmed = await waitForTxResult(txHash);
      setTxConfirmed(confirmed);
      return confirmed;
    } catch (e) {
      setTxResult(null);
      throw e;
    }
  };
  const [showDelegation, setShowDelegation] = createSignal(false);
  const [linkCodeInput, setLinkCodeInput] = createSignal('');
  const [revokeKeyInput, setRevokeKeyInput] = createSignal('');

  const handleGenerate = async () => {
    setError('');
    try {
      await generateWallet();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleImport = async () => {
    setError('');
    const key = importKey().trim();
    if (key.length !== 64) {
      setError('Private key must be 64 hex characters');
      return;
    }
    try {
      await connectWithKey(key);
      setImportKey('');
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleDisconnect = async () => {
    await disconnectWallet();
    setShowExport(false);
    setExportedKey('');
    navigate('/news');
  };

  const handleKleverConnect = async () => {
    setError('');
    try {
      const address = await connectExtension();
      await connectKleverExtension(address);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const toggleDelegation = () => {
    // The status may be old: registered on the profile page, or a node that did not know it yet.
    if (setShowDelegation(!showDelegation()) && !isRegistered()) void checkRegistrationStatus();
  };

  const handleRegister = async () => {
    setError('');
    setTxPending(true);
    setTxResult(null);
    try {
      const registering = walletAddress();
      if (!registering || !getSigner()) throw new Error('No signer available');
      // Use the SAME cost the panel displayed. Re-fetching here would let a
      // node show one amount and charge another, and on the builtin-vault
      // path there is no wallet prompt to reveal the difference. Falls back to
      // a fetch only if the panel has not resolved yet.
      const cost = shownCost() ?? (await loadRegistrationCost());
      const txHash = await registerUser(registering, {
        feeAtomic: cost.known ? cost.feeAtomic : undefined,
        viaNode: cost.operatorAddress ?? undefined,
      });
      // The account may have been switched while waiting; the status is global.
      if ((await trackTx(txHash)) && walletAddress() === registering) setRegistrationStatus(true);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setTxPending(false);
    }
  };

  /** This browser's own device key agrees to the connected wallet. */
  const ownDeviceProof = async (wallet: string) => {
    const device = deviceVaultGetSigner() ?? (await deviceVaultInit());
    if (!device) throw new Error(t('device_link_failed'));
    return signDeviceDelegation(device, { contract: contractAddress(), wallet });
  };

  const handleDelegate = async (makeProof: (wallet: string) => Promise<DeviceDelegationProof | null>) => {
    setError('');
    setTxPending(true);
    setTxResult(null);
    try {
      const wallet = walletAddress();
      if (!wallet) throw new Error(t('device_link_failed'));
      const proof = await makeProof(wallet);
      if (!proof) {
        setError(t('wallet_link_code_invalid'));
        return;
      }
      const txHash = await delegateDevice(proof, wallet);
      await trackTx(txHash);
      setLinkCodeInput('');
    } catch (e: any) {
      if (e instanceof DeviceProofError) {
        setError(t(e.reason === 'expired' ? 'wallet_link_code_expired' : 'wallet_link_code_wrong_wallet'));
      } else setError(e.message);
    } finally {
      setTxPending(false);
    }
  };

  const handleRevoke = async () => {
    setError('');
    const wallet = walletAddress();
    if (!wallet) return;
    const key = revokeKeyInput().trim();
    if (!/^[0-9a-fA-F]{64}$/.test(key)) {
      setError(t('wallet_device_key_invalid'));
      return;
    }
    setTxPending(true);
    setTxResult(null);
    try {
      const txHash = await revokeDevice(key, wallet);
      await trackTx(txHash);
      setRevokeKeyInput('');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setTxPending(false);
    }
  };

  const copyAddress = () => {
    const addr = walletAddress();
    if (addr) navigator.clipboard.writeText(addr);
  };

  return (
    <div class="wallet-view">
      <h2>{t('settings_wallet')}</h2>

      <Show when={error()}>
        <div class="wallet-error">{error()}</div>
      </Show>

      <Show when={txResult()}>
        <div class="wallet-success">
          {t(txConfirmed() ? 'onchain_tx_confirmed' : 'onchain_tx_pending')}: <code>{txResult()!.slice(0, 16)}...</code>
        </div>
      </Show>

      <Show when={txPending() && !txResult()}>
        <div class="wallet-pending">{t('onchain_tx_pending')}</div>
      </Show>

      {/* No wallet connected */}
      <Show when={authStatus() === 'none'}>
        <section class="wallet-section">
          <h3>{t('wallet_create')}</h3>
          <p class="wallet-desc">Generate a new Ed25519 keypair for signing messages.</p>
          <button class="wallet-btn primary" onClick={handleGenerate}>
            {t('wallet_create')}
          </button>
        </section>

        <section class="wallet-section">
          <h3>{t('wallet_import')}</h3>
          <input
            type="password"
            class="wallet-input"
            placeholder="64-character hex private key"
            value={importKey()}
            onInput={(e) => setImportKey(e.currentTarget.value)}
          />
          <button class="wallet-btn" onClick={handleImport}>
            {t('wallet_import')}
          </button>
        </section>

        {/* Klever Extension */}
        <section class="wallet-section">
          <h3>{t('wallet_connect')}</h3>
          <Show
            when={kleverAvailable()}
            fallback={
              <p class="wallet-desc muted">{t('wallet_klever_not_installed')}</p>
            }
          >
            <button
              class="wallet-btn klever"
              onClick={handleKleverConnect}
              disabled={kleverConnecting()}
            >
              {kleverConnecting() ? t('loading') : t('wallet_connect')}
            </button>
          </Show>
        </section>
      </Show>

      {/* Wallet connected */}
      <Show when={authStatus() === 'ready'}>
        <section class="wallet-section">
          <h3>{t('wallet_address')}</h3>
          <div class="wallet-address-row">
            <code class="wallet-address">{walletAddress()}</code>
            <button class="wallet-btn-sm" onClick={copyAddress} title="Copy">
              📋
            </button>
          </div>
          <p class="wallet-source">
            {walletSource() === 'klever-extension' ? 'Klever Extension' : 'Built-in Wallet'}
          </p>
        </section>

        {/* On-chain registration */}
        <section class="wallet-section">
          <h3>{t('onchain_register')}</h3>
          <Show
            when={!isRegistered()}
            fallback={
              <div class="wallet-registered">
                <span class="check-icon">✓</span> {t('wallet_registered')}
              </div>
            }
          >
            <p class="wallet-desc">{t('wallet_register_description')}</p>
            <RegistrationCostPanel onLoaded={setShownCost} />
            <Show
              when={walletSource() === 'builtin' || kleverAvailable() || walletSource() === 'klever-extension'}
              fallback={
                <p class="wallet-desc muted">{t('wallet_klever_not_installed')}</p>
              }
            >
              <button
                class="wallet-btn primary"
                onClick={handleRegister}
                disabled={txPending()}
              >
                {t('wallet_register')}
              </button>
            </Show>
          </Show>
        </section>

        {/* Device Delegation */}
        <section class="wallet-section">
          <h3>{t('wallet_delegation')}</h3>
          <button
            class="wallet-btn"
            onClick={toggleDelegation}
          >
            {showDelegation() ? t('done') : t('wallet_delegate_device')}
          </button>

          <Show when={showDelegation()}>
            <div class="delegation-form">
              <h4>{t('wallet_delegate_device')}</h4>
              <Show
                when={isRegistered()}
                fallback={<p class="wallet-hint">{t('wallet_link_register_first')}</p>}
              >
                <Show when={walletSource() === 'klever-extension'}>
                  <p class="wallet-hint">{t('wallet_link_this_browser_hint')}</p>
                  <button
                    class="wallet-btn primary"
                    onClick={() => handleDelegate(ownDeviceProof)}
                    disabled={txPending()}
                  >
                    {t('wallet_link_this_browser')}
                  </button>
                </Show>
                <p class="wallet-hint">{t('wallet_link_code_hint')}</p>
                <input
                  type="text"
                  class="wallet-input"
                  placeholder={t('wallet_link_code')}
                  value={linkCodeInput()}
                  onInput={(e) => setLinkCodeInput(e.currentTarget.value)}
                />
                <p class="wallet-hint">{t('wallet_delegate_full_access')}</p>
                <button
                  class="wallet-btn primary"
                  onClick={() => handleDelegate(async () => decodeDeviceLinkCode(linkCodeInput()))}
                  disabled={txPending() || !linkCodeInput().trim()}
                >
                  {t('wallet_delegate_device')}
                </button>
              </Show>

              <h4 style="margin-top: var(--spacing-md)">{t('wallet_revoke_device')}</h4>
              <input
                type="text"
                class="wallet-input"
                placeholder="Device public key to revoke"
                value={revokeKeyInput()}
                onInput={(e) => setRevokeKeyInput(e.currentTarget.value)}
              />
              <button
                class="wallet-btn danger"
                onClick={handleRevoke}
                disabled={txPending() || revokeKeyInput().trim().length !== 64}
              >
                {t('wallet_revoke_device')}
              </button>
            </div>
          </Show>
        </section>

        {/* Export / Disconnect */}
        <section class="wallet-section">
          <Show when={walletSource() === 'builtin'}>
            <button
              class="wallet-btn warning"
              onClick={async () => {
                if (showExport()) {
                  setShowExport(false);
                  setExportedKey('');
                } else {
                  const key = await vaultExportKey();
                  setExportedKey(key ?? '');
                  setShowExport(true);
                }
              }}
            >
              {t('wallet_reveal_key')}
            </button>
            <Show when={showExport()}>
              <div class="wallet-export-warning">
                <p>{t('wallet_reveal_warning')}</p>
                <code class="wallet-key">{exportedKey() || t('wallet_passphrase_hint')}</code>
              </div>
            </Show>
          </Show>
          <button class="wallet-btn danger" onClick={handleDisconnect}>
            {t('wallet_disconnect')}
          </button>
        </section>
      </Show>

      <style>{`
        .wallet-view {
          padding: var(--spacing-lg);
          overflow-y: auto;
          height: 100%;
          max-width: 600px;
        }
        .wallet-view h2 {
          font-size: var(--font-size-xl);
          margin-bottom: var(--spacing-lg);
        }
        .wallet-section {
          margin-bottom: var(--spacing-lg);
          padding-bottom: var(--spacing-lg);
          border-bottom: 1px solid var(--color-border);
        }
        .wallet-section h3 {
          font-size: var(--font-size-sm);
          color: var(--color-text-secondary);
          text-transform: uppercase;
          letter-spacing: 0.05em;
          margin-bottom: var(--spacing-sm);
        }
        .wallet-desc {
          font-size: var(--font-size-sm);
          color: var(--color-text-secondary);
          margin-bottom: var(--spacing-sm);
        }
        .wallet-desc.muted { opacity: 0.7; font-style: italic; }
        .wallet-input {
          width: 100%;
          padding: var(--spacing-sm) var(--spacing-md);
          border: 1px solid var(--color-border);
          border-radius: var(--radius-md);
          background: var(--color-bg-tertiary);
          color: var(--color-text-primary);
          font-family: monospace;
          font-size: var(--font-size-sm);
          margin-bottom: var(--spacing-sm);
        }
        .wallet-btn {
          padding: var(--spacing-sm) var(--spacing-lg);
          border-radius: var(--radius-md);
          font-weight: 600;
          font-size: var(--font-size-sm);
          background: var(--color-bg-tertiary);
          color: var(--color-text-primary);
          margin-right: var(--spacing-sm);
          margin-bottom: var(--spacing-sm);
        }
        .wallet-btn:hover { opacity: 0.85; }
        .wallet-btn:disabled { opacity: 0.5; cursor: not-allowed; }
        .wallet-btn.primary { background: var(--color-accent-primary); color: var(--color-text-inverse); }
        .wallet-btn.klever { background: #6c5ce7; color: white; }
        .wallet-btn.k5 { background: #e17055; color: white; }
        .wallet-btn.warning { background: var(--color-warning); color: #1a1a1a; }
        .wallet-btn.danger { background: var(--color-error); color: white; }
        .wallet-btn-sm {
          padding: var(--spacing-xs);
          border-radius: var(--radius-sm);
          font-size: var(--font-size-sm);
        }
        .wallet-btn-sm:hover { background: var(--color-bg-tertiary); }
        .wallet-address-row {
          display: flex;
          align-items: center;
          gap: var(--spacing-sm);
          margin-bottom: var(--spacing-xs);
        }
        .wallet-address {
          font-size: var(--font-size-xs);
          white-space: nowrap;
          color: var(--color-accent-primary);
        }
        .wallet-source {
          font-size: var(--font-size-xs);
          color: var(--color-text-secondary);
        }
        .wallet-registered {
          display: flex;
          align-items: center;
          gap: var(--spacing-xs);
          color: var(--color-success);
          font-weight: 600;
          font-size: var(--font-size-sm);
        }
        .check-icon { font-size: var(--font-size-lg); }
        .wallet-error { white-space: pre-line; overflow-wrap: anywhere;
          padding: var(--spacing-sm) var(--spacing-md);
          background: var(--color-error);
          color: white;
          border-radius: var(--radius-md);
          font-size: var(--font-size-sm);
          margin-bottom: var(--spacing-md);
        }
        .wallet-success {
          padding: var(--spacing-sm) var(--spacing-md);
          background: var(--color-success);
          color: white;
          border-radius: var(--radius-md);
          font-size: var(--font-size-sm);
          margin-bottom: var(--spacing-md);
        }
        .wallet-pending {
          padding: var(--spacing-sm) var(--spacing-md);
          background: var(--color-warning);
          color: #1a1a1a;
          border-radius: var(--radius-md);
          font-size: var(--font-size-sm);
          margin-bottom: var(--spacing-md);
        }
        .wallet-export-warning {
          margin-top: var(--spacing-sm);
          padding: var(--spacing-md);
          background: var(--color-bg-tertiary);
          border: 1px solid var(--color-warning);
          border-radius: var(--radius-md);
        }
        .wallet-export-warning p {
          font-size: var(--font-size-sm);
          color: var(--color-warning);
          margin-bottom: var(--spacing-sm);
        }
        .wallet-key {
          font-size: var(--font-size-sm);
          word-break: break-all;
          display: block;
        }
        .delegation-form {
          margin-top: var(--spacing-md);
          padding: var(--spacing-md);
          background: var(--color-bg-tertiary);
          border-radius: var(--radius-md);
        }
        .delegation-form h4 {
          font-size: var(--font-size-sm);
          margin-bottom: var(--spacing-sm);
        }
        .wallet-hint {
          font-size: var(--font-size-sm);
          margin-bottom: var(--spacing-sm);
        }
      `}</style>
    </div>
  );
};
