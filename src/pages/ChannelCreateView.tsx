/**
 * ChannelCreateView — create a new channel (public or private).
 *
 * Public/ReadOnly: on-chain SC call → channel_id from the contract → L2 envelope.
 * Private: L2-only — `OgmaraClient.createChannel` derives channel_id itself
 * (security fix, l2-node 0.139.0: the derivation must use the resolved
 * WALLET identity, verified node-side — centralized in the SDK rather than
 * duplicated here to avoid a wallet-vs-device-address mixup).
 */

import { Component, createSignal, onCleanup, Show } from 'solid-js';
import { newPrivateSlug, SlugField, type SlugView } from '@ogmara/sdk';
import { t } from '../i18n/init';
import { getClient } from '../lib/api';
import { authStatus, walletAddress, walletSource, getSigner, isRegistered } from '../lib/auth';
import { navigate, goBack } from '../lib/router';
import { kleverAvailable, lookupChannelSlug, registerChannelOnChain } from '../lib/klever';
import { channelInputProblem, isNotFound, isUnpublished } from '../lib/channelCreate';
import { addJoinedChannel } from '../components/Sidebar';
import { stillSameAccount } from '../lib/accountGuard';
import { getWalletScope } from '../lib/walletScope';
import { pinCreatorIfAbsent } from '../lib/privateCover';
import { PRIVATE_CHANNEL_ID_FLOOR } from '../lib/privateInvite';
import { clientNetwork } from '../lib/clientNetwork';

export const ChannelCreateView: Component = () => {
  const [displayName, setDisplayName] = createSignal('');
  const [description, setDescription] = createSignal('');
  const [channelType, setChannelType] = createSignal(0); // 0=Public, 1=ReadPublic, 2=Private
  const [rules, setRules] = createSignal('');
  const [submitting, setSubmitting] = createSignal(false);
  const [error, setError] = createSignal('');

  const [status, setStatus] = createSignal('');
  // Set when the account changed mid-creation after the on-chain step. Shown
  // OUTSIDE the form, which is hidden while signed out / for an unverified
  // account — exactly the states a switch passes through.
  const [interrupted, setInterrupted] = createSignal<
    'channel_create_interrupted' | 'channel_create_interrupted_private' | 'channel_create_interrupted_published' | null
  >(null);

  /** An error of a creation whose account is no longer active; shown outside the form too. */
  const [lostError, setLostError] = createSignal('');

  // The slug field: follows the display name until the user types a slug, and
  // asks the contract whether it is free. Never for a private channel: its name
  // must not leave the device, and its slug is internal.
  const [slugView, setSlugView] = createSignal<SlugView>({ slug: '', state: { kind: 'idle' } });
  const slugField = new SlugField({
    lookup: (s) => lookupChannelSlug(s, walletAddress() ?? ''),
    wallet: () => walletAddress() ?? '',
    onChange: setSlugView,
  });
  onCleanup(() => slugField.dispose());
  const isPrivateType = () => channelType() === 2;
  const chooseType = (type: number) => {
    setChannelType(type);
    setError('');
    slugField.setActive(type !== 2);
  };
  /** Not while the check runs: a suggested slug may still change then. */
  const slugReady = () => ['free', 'mine', 'unknown'].includes(slugView().state.kind);
  const slugNote = (): { text: string; kind: 'ok' | 'bad' | 'info' } | null => {
    const { state, replaced } = slugView();
    switch (state.kind) {
      case 'checking': return { text: t('channel_slug_checking'), kind: 'info' };
      case 'free': return replaced
        ? { text: t('channel_slug_replaced', { slug: replaced }), kind: 'info' }
        : { text: `✓ ${t('channel_slug_free')}`, kind: 'ok' };
      case 'taken': return { text: `✗ ${t('channel_slug_taken')}`, kind: 'bad' };
      case 'mine': return { text: t('channel_slug_mine'), kind: 'info' };
      case 'unknown': return { text: t('channel_slug_unknown'), kind: 'info' };
      case 'invalid': return { text: t('channel_slug_invalid'), kind: 'bad' };
      default: return null;
    }
  };
  const freeAlternative = () => {
    const { state } = slugView();
    return state.kind === 'taken' || state.kind === 'mine' ? state.alternative : null;
  };

  const handleCreate = async () => {
    // Read once: the form stays usable while the payment is confirmed.
    const type = channelType();
    const isPrivate = type === 2;
    const s = isPrivate ? newPrivateSlug() : slugView().slug;
    const name = displayName().trim();
    const about = description().trim();
    if (isPrivate && !name) { setError(t('channel_name_required')); return; }
    const problem = channelInputProblem(s, name, about);
    if (problem) { setError(t(problem)); return; }
    if (!getSigner() || !walletAddress()) { setError(t('auth_required')); return; }
    // The account this creation belongs to. `getClient()` is shared and a
    // reconnect re-attaches the signer to it, so after any await below the
    // L2 envelope would be signed by — and the joined-set entry written for —
    // whichever account is active THEN. Re-checked before both — against the
    // wallet, the storage scope AND the client's signer (a reconnect can
    // re-attach a different signer; for extension wallets the signer is a
    // device key, so it is compared to itself, not to the wallet address).
    const me = walletAddress();
    const signerAtStart = getClient().address ?? null;
    const sameAccount = () =>
      stillSameAccount(me, walletAddress(), getWalletScope()) &&
      stillSameAccount(signerAtStart, getClient().address);

    // Public/ReadOnly channels require an on-chain SC call — either the
    // built-in wallet (signs directly) or the Klever Extension.
    if (!isPrivate && walletSource() !== 'builtin' && !kleverAvailable()) {
      setError(t('channel_extension_required'));
      return;
    }

    if (!me) return;

    setSubmitting(true);
    setError('');
    setInterrupted(null);
    setLostError('');

    try {
      let channelId: number | undefined;

      if (!isPrivate) {
        // Public/ReadOnly channels: on-chain SC call, then the ID from the contract.
        setStatus(t('channel_create_onchain'));
        const registered = await registerChannelOnChain(s, type, me, sameAccount,
          () => setStatus(t('channel_create_confirming')));
        if (!registered) {
          // The account changed before anything was paid.
          setInterrupted('channel_create_interrupted_private');
          return;
        }
        if (registered.registeredType !== undefined) {
          // This wallet registered the name before. Complete the channel only
          // if it was never published; a finished one must not be overwritten.
          let known;
          try {
            known = await getClient().getChannel(registered.id);
          } catch (e) {
            // Any other error says nothing about the channel: shown as it is.
            if (!isNotFound(e)) throw e;
          }
          if (!sameAccount()) { setInterrupted('channel_create_interrupted_private'); return; }
          // Deleted, or registered a moment ago and not seen by this node yet.
          if (!known?.channel) { setError(t('channel_unknown_to_node')); return; }
          if (!isUnpublished(known.channel)) { setError(t('channel_already_yours')); return; }
          // The registered type counts. Show it and let the user decide.
          if (registered.registeredType !== type) {
            chooseType(registered.registeredType);
            setError(t('channel_type_registered'));
            return;
          }
        }
        channelId = registered.id;
      }
      // Private: channelId stays undefined — createChannel derives it.

      if (!sameAccount()) {
        // Never publish the L2 ChannelCreate as another account. For public
        // channels the on-chain step already completed under `me`.
        setInterrupted(isPrivate ? 'channel_create_interrupted_private' : 'channel_create_interrupted');
        return;
      }

      // Publish L2 ChannelCreate envelope with the assigned/derived channel_id
      setStatus(t(isPrivate ? 'channel_create_deriving' : 'channel_create_publishing'));
      // The client is re-read here (verified just above), never a reference
      // captured before the awaits.
      const resp = await getClient().createChannel({
        channelId,
        slug: s,
        channelType: type,
        displayName: name || undefined,
        description: about || undefined,
        rules: rules().trim() || undefined,
        // P4: all new channels are E2E-encrypted (forced on, no toggle). Public
        // channels are anti-bulk-readout (not member-confidential); private are
        // fully confidential. The node also defaults private→encrypted regardless.
        encryptionEnabled: true,
      });

      if (!sameAccount()) {
        // Created under `me` (the SDK binds the signer at call time); never
        // record it in another account's joined set. Filing it under `me`
        // instead is deliberately NOT done: on web an account change is a
        // disconnect, which wipes `me`'s namespace, and writing into it would
        // resurrect data the user just removed. A private channel reappears
        // for `me` from the node's list on next login; a public one via Search.
        setInterrupted('channel_create_interrupted_published');
        return;
      }
      // A public channel's ID comes from the contract, not from the node's reply.
      const newId = channelId ?? resp.channel_id;
      addJoinedChannel(newId);
      // W1: only pin for an id in the private range — the SDK does not yet hand
      // back the derivation, so a node-echoed id outside it is not trusted.
      if (isPrivate && me && Number.isSafeInteger(resp.channel_id)
          && resp.channel_id >= PRIVATE_CHANNEL_ID_FLOOR) {
        // Verify-before-cover root of trust (web 0.85.0, spec 05 §8.4 item 5):
        // pin ourselves as this channel's creator from first contact, so a
        // node can never later serve a different ChannelCreate for it.
        // Keyed by the CLIENT-configured network (never the node's claim), and
        // written synchronously right after the account guard.
        // Best-effort — without it the derived create establishes the same pin.
        try {
          pinCreatorIfAbsent(clientNetwork(), resp.channel_id, me, (step) => {
            if (!sameAccount()) throw new Error(`account changed during ${step}`);
          });
        } catch { /* account changed: nothing written for the other account */ }
      }
      window.dispatchEvent(new Event('ogmara:channels-changed'));
      navigate(`/chat/${newId}`);
    } catch (e: any) {
      const message = e?.message || t('channel_create_failed');
      // Keep this slug and ask again who holds it: it may be registered by now, and a
      // new suggestion would make the user pay for a second channel.
      if (!isPrivate) { slugField.setSlug(s); slugField.recheck(); }
      // The form, and the error in it, can be hidden after an account change.
      if (sameAccount()) setError(message); else setLostError(message);
    } finally {
      setSubmitting(false);
      setStatus('');
    }
  };

  return (
    <div class="channel-create-view">
      <div class="create-header">
        <button class="create-back" onClick={() => goBack()}>← {t('nav_back')}</button>
        <h2>{t('channel_create')}</h2>
      </div>

      <Show when={interrupted()}>
        {(key) => <div class="create-error">{t(key())}</div>}
      </Show>

      <Show when={lostError()}>
        <div class="create-error">{lostError()}</div>
      </Show>

      <Show when={authStatus() !== 'ready'}>
        <div class="create-auth-prompt">
          <button onClick={() => navigate('/wallet')}>{t('auth_connect_prompt')}</button>
        </div>
      </Show>

      <Show when={authStatus() === 'ready' && !isRegistered()}>
        <div class="create-auth-prompt">
          <p>{t('verification_required')}</p>
          <button onClick={() => navigate('/wallet')}>{t('verification_go_to_wallet')}</button>
        </div>
      </Show>

      <Show when={authStatus() === 'ready' && isRegistered()}>
        <div class="create-form">
          <label class="create-label" for="channel-type">{t('channel_create_type')}</label>
          <select
            id="channel-type"
            class="create-select"
            value={channelType()}
            disabled={submitting()}
            onChange={(e) => chooseType(parseInt(e.currentTarget.value, 10))}
          >
            <option value={0}>{t('channel_type_public')}</option>
            <option value={1}>{t('channel_type_read_public')}</option>
            <option value={2}>{t('channel_type_private')}</option>
          </select>
          <Show when={isPrivateType()}>
            <span class="create-hint">{t('channel_private_hint')}</span>
          </Show>

          <label class="create-label" for="channel-name">{t('channel_name_label')}</label>
          <input
            id="channel-name"
            class="create-input"
            type="text"
            maxLength={64}
            placeholder={t('channel_create_name')}
            value={displayName()}
            onInput={(e) => { setError(''); setDisplayName(e.currentTarget.value); slugField.setName(e.currentTarget.value); }}
          />

          <Show when={!isPrivateType()}>
            <label class="create-label" for="channel-slug">{t('channel_create_slug')}</label>
            <input
              id="channel-slug"
              class="create-input"
              type="text"
              maxLength={64}
              placeholder="my-channel"
              aria-describedby="channel-slug-note"
              value={slugView().slug}
              onInput={(e) => {
                setError('');
                slugField.setSlug(e.currentTarget.value);
                // The cleaned text can equal the old one; then nothing re-renders.
                e.currentTarget.value = slugView().slug;
              }}
              onBlur={() => slugField.blur()}
            />
            <span class="create-hint">{t('channel_slug_hint')}</span>
            <div id="channel-slug-note" class={`create-slug-note ${slugNote()?.kind ?? ''}`} role="status">{slugNote()?.text}</div>
            <Show when={freeAlternative()}>
              {(free) => (
                <button type="button" class="create-slug-use" onClick={() => slugField.useAlternative()}>
                  {t('channel_slug_use', { slug: free() })}
                </button>
              )}
            </Show>
          </Show>

          <label class="create-label" for="channel-description">{t('channel_description_label')}</label>
          <textarea
            id="channel-description"
            class="create-textarea"
            rows={3}
            maxLength={256}
            placeholder={t('channel_create_description')}
            value={description()}
            onInput={(e) => setDescription(e.currentTarget.value)}
          />

          <Show when={channelType() !== 2 && walletSource() !== 'builtin' && !kleverAvailable()}>
            <div class="create-warning">
              {t('channel_extension_required')}
            </div>
          </Show>

          <Show when={error()}>
            <div class="create-error" role="alert">{error()}</div>
          </Show>

          <Show when={status()}>
            <div class="create-status">{status()}</div>
          </Show>

          <button
            class="create-submit"
            onClick={handleCreate}
            disabled={submitting() || (isPrivateType() ? !displayName().trim() : !slugReady()) || (channelType() !== 2 && walletSource() !== 'builtin' && !kleverAvailable())}
          >
            {submitting() ? status() || t('loading') : t('channel_create')}
          </button>
        </div>
      </Show>

      <style>{`
        .channel-create-view { padding: var(--spacing-md); max-width: 500px; overflow-y: auto; height: 100%; }
        .create-header { display: flex; align-items: center; gap: var(--spacing-md); margin-bottom: var(--spacing-lg); }
        .create-header h2 { font-size: var(--font-size-xl); }
        .create-back { font-size: var(--font-size-sm); color: var(--color-text-secondary); }
        .create-back:hover { color: var(--color-text-primary); }
        .create-auth-prompt {
          text-align: center;
          padding: var(--spacing-xl);
          color: var(--color-text-secondary);
        }
        .create-auth-prompt button {
          color: var(--color-accent-primary);
          font-weight: 600;
        }
        .create-form { display: flex; flex-direction: column; gap: var(--spacing-sm); }
        .create-label { font-size: var(--font-size-sm); font-weight: 600; margin-top: var(--spacing-sm); }
        .create-input, .create-textarea, .create-select {
          padding: var(--spacing-sm) var(--spacing-md);
          border: 1px solid var(--color-border);
          border-radius: var(--radius-md);
          background: var(--color-bg-tertiary);
          color: var(--color-text-primary);
          font-family: inherit;
          font-size: var(--font-size-md);
        }
        .create-input:focus, .create-textarea:focus, .create-select:focus {
          outline: none;
          border-color: var(--color-accent-primary);
        }
        .create-textarea { resize: none; line-height: 1.4; }
        .create-select { cursor: pointer; }
        .create-slug-note { font-size: var(--font-size-sm); min-height: 1.4em; color: var(--color-text-secondary); }
        .create-slug-note.ok { color: var(--color-success, #22c55e); }
        .create-slug-note.bad { color: #f44; }
        .create-slug-use { align-self: flex-start; font-size: var(--font-size-sm); font-weight: 600; color: var(--color-accent-primary); }
        .create-hint { font-size: var(--font-size-xs); color: var(--color-text-secondary); }
        .create-error {
          white-space: pre-line; overflow-wrap: anywhere;
          padding: var(--spacing-sm);
          background: rgba(255,0,0,0.1);
          border-radius: var(--radius-sm);
          color: #f44;
          font-size: var(--font-size-sm);
        }
        .create-submit {
          margin-top: var(--spacing-md);
          padding: var(--spacing-sm) var(--spacing-lg);
          background: var(--color-accent-primary);
          color: var(--color-text-inverse);
          border-radius: var(--radius-md);
          font-weight: 600;
          font-size: var(--font-size-md);
        }
        .create-submit:disabled { opacity: 0.5; cursor: default; }
        .create-warning {
          padding: var(--spacing-sm);
          background: rgba(255,165,0,0.1);
          border: 1px solid rgba(255,165,0,0.3);
          border-radius: var(--radius-sm);
          color: #fa0;
          font-size: var(--font-size-sm);
        }
        .create-status {
          font-size: var(--font-size-sm);
          color: var(--color-accent-primary);
        }
      `}</style>
    </div>
  );
};
