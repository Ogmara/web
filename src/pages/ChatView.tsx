/**
 * ChatView — channel messaging with real-time updates, emoji picker,
 * profile resolution, and optimistic message display.
 */

import { Component, batch, createResource, createSignal, createEffect, createMemo, For, Show, onCleanup, untrack } from 'solid-js';
import { t } from '../i18n/init';
import { getClient, getCurrentNodeUrl } from '../lib/api';
import { readCachedMessages, writeCachedMessages, clearCachedMessages, mergeMessages, isAccessRevokedError } from '../lib/messageCache';
import { avatarUrl } from '../lib/ownAvatar';
import { authStatus, getSigner, walletAddress, isRegistered, deviceMappingFailed, ensureDeviceLinked } from '../lib/auth';
import { onWsEvent, wsSubscribeChannels, wsUnsubscribeChannels } from '../lib/ws';
import { canPost, CHANNEL_TYPE_READ_PUBLIC, CHANNEL_TYPE_PRIVATE, type MediaDescriptor } from '@ogmara/sdk';
import {
  resolveIsEncrypted,
  isChannelRecordUsable,
  shouldAutoJoinEncryptedChannel,
} from '../lib/channelEncryption';
import { ensureEncryptedChannelMembership } from '../lib/autoJoin';
import { initialChannelInfoRetry, nextChannelInfoRetry } from '../lib/channelInfoRetry';
import {
  buildEncryptedChannelMsg, decryptChannelMessage, coverChannelMembers, rotateChannelKey,
  channelRekeying, channelKeyIssue, channelDevicesNeedingUpdate, channelKeyWaitMessage, createNewChannelKey,
} from '../lib/channelCrypto';
import { isPrivateRangeId, privateHintFor } from '../lib/privateCover';
import { getWalletScope } from '../lib/walletScope';
import { stillSameAccount } from '../lib/accountGuard';
import type { DmDisplay } from '../lib/dmCrypto';
import { MentionPopover } from '../components/MentionPopover';
import { CommandPopover } from '../components/CommandPopover';
import { BotBadge } from '../components/BotBadge';
import { MessageButtons } from '../components/MessageButtons';
import { navigate } from '../lib/router';
import { setSetting } from '../lib/settings';
import { FormattedText } from '../components/FormattedText';
import { EncryptedAttachments } from '../components/EncryptedAttachments';
import { EmojiPicker } from '../components/EmojiPicker';
import { MediaUpload, type MediaAttachment } from '../components/MediaUpload';
import { uploadEncryptedFile } from '../lib/mediaCrypto';
import { getPayloadContent, getPayloadAttachments, getPayloadMentions, getPayloadButtons, getPayloadViaButton, decodePayload, buildOptimisticChatPayload, rewriteContentInPayload, safeAttachmentName } from '../lib/payload';
import { resolveProfile, type CachedProfile } from '../lib/profile';
import { showMobileList } from '../lib/mobile-nav';
import { isModernStyle } from '../lib/theme';
import { buildChatShareUrl, copyToClipboard } from '../lib/share';
import { redirectNow, route } from '../lib/router';
import {
  JUMP_PAGE_LIMIT, JUMP_WINDOW_LIMIT, bufferLive, jumpAccountKey, classifyAround, classifyJumpFailure, holdBackRows, httpStatusOf,
  mergeWindowPage, moreAfter, moreBefore, type JumpFailure,
} from '../lib/jumpWindow';
import { NodeSelector } from '../components/NodeSelector';
import { uploadErrorText } from '../lib/uploadError';

/** Convert a msg_id (hex string, byte array, or Uint8Array) to a consistent hex string. */
function msgIdToHex(msgId: unknown): string {
  if (typeof msgId === 'string') return msgId;
  if (msgId instanceof Uint8Array) {
    return Array.from(msgId).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  if (Array.isArray(msgId)) {
    return msgId.map((b: number) => b.toString(16).padStart(2, '0')).join('');
  }
  return String(msgId);
}

/** Extract the reply_to msg_id from a message's payload as a hex string, or null. */
function getReplyToHex(msg: any): string | null {
  if (msg.reply_to_preview?.msg_id) return msgIdToHex(msg.reply_to_preview.msg_id);
  try {
    const decoded = decodePayload(msg.payload);
    if (decoded.reply_to) return msgIdToHex(decoded.reply_to);
  } catch { /* ignore */ }
  return null;
}

/** Normalize timestamps — handles ISO strings, numeric strings, and unix seconds/ms. */
function normalizeTs(timestamp: string | number): number {
  if (typeof timestamp === 'string') {
    const parsed = Date.parse(timestamp);
    if (!isNaN(parsed)) return parsed;
    const num = Number(timestamp);
    if (!isNaN(num)) return num < 1e12 ? num * 1000 : num;
    return 0;
  }
  return timestamp < 1e12 ? timestamp * 1000 : timestamp;
}

/** Format message time in user's local timezone. */
function formatMessageTime(timestamp: string | number): string {
  return new Date(normalizeTs(timestamp)).toLocaleTimeString(undefined, {
    hour: '2-digit', minute: '2-digit',
  });
}

/** Get a date label for message grouping. */
function getDateLabel(timestamp: string | number): string {
  const date = new Date(normalizeTs(timestamp));
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const msgDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diff = today.getTime() - msgDay.getTime();
  if (diff === 0) return t('today') || 'Today';
  if (diff === 86400000) return t('yesterday') || 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
}

/** Per-channel role cache. Avoids refetching 200 members on every switch.
 * TTL is long enough for fast back-and-forth navigation, short enough that
 * a freshly-promoted moderator picks up their elevated role within ~minutes.
 * `ROLE_CACHE_MAX` caps the map so a long-running session that visits many
 * channels doesn't accumulate entries indefinitely (oldest evicted on insert). */
const ROLE_CACHE_TTL = 30_000;
const ROLE_CACHE_MAX = 200;
type RoleEntry = { role: 'creator' | 'moderator' | 'member'; expires: number };
const roleCache = new Map<string, RoleEntry>();
/**
 * Keys of `(channel,address)` role fetches currently in flight. The role
 * `createEffect` only populates `roleCache` after its async fetch resolves, so
 * if the effect re-fires faster than the fetch completes (or its `getClient()`
 * dependency churns) every re-fire would miss the cache and launch ANOTHER
 * `members` request — flooding the node until the browser runs out of sockets
 * (`ERR_INSUFFICIENT_RESOURCES`). This guard ensures at most one in-flight
 * fetch per key (2026-06-09).
 */
const roleFetchInFlight = new Set<string>();
function roleCacheKey(channelId: number, address: string): string {
  return `${channelId}:${address}`;
}
function roleCacheGet(channelId: number, address: string): RoleEntry['role'] | null {
  const k = roleCacheKey(channelId, address);
  const e = roleCache.get(k);
  if (!e) return null;
  if (e.expires < Date.now()) { roleCache.delete(k); return null; }
  // Promote on read so LRU eviction prefers truly stale entries.
  roleCache.delete(k);
  roleCache.set(k, e);
  return e.role;
}
function roleCacheSet(channelId: number, address: string, role: RoleEntry['role']): void {
  const k = roleCacheKey(channelId, address);
  roleCache.delete(k);
  roleCache.set(k, { role, expires: Date.now() + ROLE_CACHE_TTL });
  // Evict oldest insertion until under cap. `Map` iterates insertion order.
  while (roleCache.size > ROLE_CACHE_MAX) {
    const oldest = roleCache.keys().next().value;
    if (oldest === undefined) break;
    roleCache.delete(oldest);
  }
}

interface ChatViewProps {
  channelId: number | null;
}

export const ChatView: Component<ChatViewProps> = (props) => {
  const [messageInput, setMessageInput] = createSignal('');
  // Resolved klever addresses chosen via the @-mention popover. Merged with
  // any raw @klv1... addresses pasted into the text on send.
  const [pendingMentions, setPendingMentions] = createSignal<string[]>([]);
  const [replyTo, setReplyTo] = createSignal<{ msgId: string; author: string; preview: string } | null>(null);
  const [localMessages, setLocalMessages] = createSignal<any[]>([]);
  // Local message-history cache (`lib/messageCache.ts`) — paints a channel
  // instantly from the last-seen snapshot instead of blanking on every
  // (re-)open. Seeded synchronously on channel switch, in the SAME tick as
  // `setLocalMessages([])` below (so there's no frame where the PREVIOUS
  // channel's rows are on screen); reconciled against the next
  // unconditional fetch via `mergeMessages` (see that function's doc
  // comment for why an `after`-cursor fetch cannot be used to refresh it).
  const [cachedMessages, setCachedMessages] = createSignal<any[]>([]);
  const [sending, setSending] = createSignal(false);
  const [showEmoji, setShowEmoji] = createSignal(false);
  const [profiles, setProfiles] = createSignal<Map<string, CachedProfile>>(new Map());
  const [userMenu, setUserMenu] = createSignal<{ x: number; y: number; address: string; msgId: string } | null>(null);
  const [myRole, setMyRole] = createSignal<'creator' | 'moderator' | 'member'>('member');
  const [expandedMuted, setExpandedMuted] = createSignal<Set<string>>(new Set());
  const [editingMsg, setEditingMsg] = createSignal<{ msgId: string; content: string } | null>(null);
  const [sendError, setSendError] = createSignal<string | null>(null);
  const [attachments, setAttachments] = createSignal<MediaAttachment[]>([]);
  const EDIT_WINDOW_MS = 30 * 60 * 1000;
  const GROUP_WINDOW_MS = 2 * 60 * 1000;
  const SCROLL_NEAR_BOTTOM_PX = 150;
  // Signal-backed ref so the MentionPopover's effect re-runs once the
  // textarea is mounted (refs assigned to plain `let` variables aren't
  // reactive). Setter is called from `ref={(el) => setInputRef(el)}`.
  const [inputRef, setInputRef] = createSignal<HTMLTextAreaElement>();
  let messagesRef: HTMLDivElement | undefined;
  const [showScrollBtn, setShowScrollBtn] = createSignal(false);
  const [newMsgCount, setNewMsgCount] = createSignal(0);
  const [floatingDate, setFloatingDate] = createSignal<string | null>(null);
  let floatingDateTimer: ReturnType<typeof setTimeout> | null = null;
  const [ctxEmojiExpanded, setCtxEmojiExpanded] = createSignal(false);
  let longPressTimer: ReturnType<typeof setTimeout> | null = null;

  // Viewport clamping for context menu
  const MENU_ESTIMATED_WIDTH = 200;
  const MENU_ESTIMATED_HEIGHT = 360;
  const MENU_EDGE_MARGIN = 8;
  const openUserMenu = (clientX: number, clientY: number, address: string, msgId: string) => {
    const maxX = window.innerWidth - MENU_ESTIMATED_WIDTH - MENU_EDGE_MARGIN;
    const maxY = window.innerHeight - MENU_ESTIMATED_HEIGHT - MENU_EDGE_MARGIN;
    setCtxEmojiExpanded(false);
    setUserMenu({
      x: Math.max(MENU_EDGE_MARGIN, Math.min(clientX, maxX)),
      y: Math.max(MENU_EDGE_MARGIN, Math.min(clientY, maxY)),
      address, msgId,
    });
  };

  // Long-press for mobile context menu
  const handleTouchStart = (e: TouchEvent, msg: any) => {
    if (longPressTimer) clearTimeout(longPressTimer);
    const touch = e.touches[0];
    const msgHex = msgIdToHex(msg.msg_id);
    longPressTimer = setTimeout(() => {
      openUserMenu(touch.clientX, touch.clientY, msg.author, msgHex);
    }, 500);
  };
  const cancelLongPress = () => { if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; } };

  // Close user context menu on click outside
  let ctxMenuRef: HTMLDivElement | undefined;
  if (typeof document !== 'undefined') {
    const closeUserMenu = (e: MouseEvent) => {
      if (ctxMenuRef && ctxMenuRef.contains(e.target as Node)) return;
      setUserMenu(null);
    };
    document.addEventListener('click', closeUserMenu);
    onCleanup(() => document.removeEventListener('click', closeUserMenu));
  }

  /** Brief toast shown when a share-link copy succeeds/fails. */
  const [shareToast, setShareToast] = createSignal<string | null>(null);
  let shareToastTimer: ReturnType<typeof setTimeout> | null = null;
  const flashShareToast = (msg: string) => {
    setShareToast(msg);
    if (shareToastTimer) clearTimeout(shareToastTimer);
    shareToastTimer = setTimeout(() => setShareToast(null), 2000);
  };
  onCleanup(() => { if (shareToastTimer) clearTimeout(shareToastTimer); });

  const handleUserAction = async (action: string) => {
    const ctx = userMenu();
    if (!ctx || !props.channelId) return;
    setUserMenu(null);

    const client = getClient();
    const targetMsg = msgById().get(ctx.msgId);
    try {
      switch (action) {
        case 'profile':
          navigate(`/user/${ctx.address}`);
          break;
        case 'copy-link': {
          const url = buildChatShareUrl(props.channelId, ctx.msgId);
          if (!url) { flashShareToast(t('share_link_failed')); break; }
          const ok = await copyToClipboard(url);
          // Private / encrypted channel: the link only opens for members — say
          // so instead of hiding the action (plan §8.6).
          const membersOnly = isPrivate() || isEncrypted();
          flashShareToast(ok ? t(membersOnly ? 'share_link_copied_members' : 'share_link_copied') : t('share_link_failed'));
          break;
        }
        case 'reply':
          if (targetMsg) handleReply(targetMsg);
          break;
        case 'edit':
          if (targetMsg) startEdit(targetMsg);
          break;
        case 'delete':
          if (targetMsg) await handleDelete(targetMsg);
          break;
        case 'kick':
          if (window.confirm(`Kick ${ctx.address.slice(0, 12)}...?`))
            await client.kickUser(props.channelId, ctx.address);
          break;
        case 'ban': {
          const reason = window.prompt(t('channel_ban_reason'));
          if (reason !== null)
            await client.banUser(props.channelId, ctx.address, reason || undefined);
          break;
        }
        case 'mute':
          await client.muteUser({ channelId: props.channelId, targetUser: ctx.address, durationSecs: 3600 });
          break;
        case 'pin':
          await client.pinMessage(props.channelId, ctx.msgId);
          break;
        case 'report': {
          const reason = window.prompt(t('report_reason'));
          if (reason !== null) {
            await client.reportMessage(ctx.msgId, (reason || 'No reason provided').slice(0, 500), 'other');
          }
          break;
        }
      }
    } catch { /* ignore */ }
  };

  const scrollToBottom = () => {
    if (messagesRef) messagesRef.scrollTo({ top: messagesRef.scrollHeight, behavior: 'smooth' });
  };

  let wasAtBottom = true;
  const handleScroll = () => {
    if (!messagesRef) return;
    const { scrollTop, scrollHeight, clientHeight } = messagesRef;
    const distFromBottom = scrollHeight - scrollTop - clientHeight;
    setShowScrollBtn(distFromBottom >= SCROLL_NEAR_BOTTOM_PX);
    const atBottom = distFromBottom < SCROLL_NEAR_BOTTOM_PX;
    // Detached jump window: its bottom is not the live tail — no read
    // marker, no badge reset; scrolling down pages forward instead.
    const isDetached = detached();
    if (isDetached && distFromBottom < SCROLL_LOAD_OLDER_PX && jumpHasMoreAfter() && !loadingNewer()) {
      void loadNewerMessages();
    }
    if (atBottom && !isDetached) {
      setNewMsgCount(0);
      // Reaching the latest message marks the channel read. Fires once per
      // scroll-to-bottom transition (idempotent server-side).
      if (!wasAtBottom && authStatus() === 'ready' && props.channelId) {
        getClient().markChannelRead(props.channelId).catch(() => {});
      }
    }
    wasAtBottom = atBottom && !isDetached;
    // Lazy-load older messages when user scrolls near the top.
    if (scrollTop < SCROLL_LOAD_OLDER_PX && hasMoreOlder() && !loadingOlder()) {
      loadOlderMessages();
    }
    const rows = messagesRef.querySelectorAll('[data-msg-id]');
    let topDate: string | null = null;
    for (const row of rows) {
      const rect = (row as HTMLElement).getBoundingClientRect();
      if (rect.bottom > messagesRef.getBoundingClientRect().top) {
        const msgId = (row as HTMLElement).dataset.msgId;
        if (msgId) { const msg = msgById().get(msgId); if (msg) topDate = getDateLabel(msg.timestamp); }
        break;
      }
    }
    setFloatingDate(topDate);
    if (floatingDateTimer) clearTimeout(floatingDateTimer);
    floatingDateTimer = setTimeout(() => setFloatingDate(null), 2000);
  };

  let lastChannelId: number | null = null;
  let prevMsgCount = 0;
  let initialLoad = true;
  const [lastReadTs, setLastReadTs] = createSignal<number | null>(null);
  // Dynamic page sizing: 50 by default, grow to fit unread + 20 lines of context.
  // Capped at the node's actual page-size clamp (100 — `l2-node/src/api/
  // routes.rs`; requesting more is silently truncated server-side, so 200
  // here was a no-op ceiling that never took effect) to keep first-paint
  // fast; user can scroll up for more.
  const INITIAL_PAGE = 50;
  const OLDER_PAGE = 50;
  const MAX_INITIAL = 100;
  // Set right before the fetcher returns, so the post-resolve merge effect
  // knows how big a page was actually requested — `mergeMessages` uses it
  // to tell "the cache is a disconnected, unverifiable island older than
  // this full page" apart from "there just isn't more history yet".
  let lastFetchRequestedLimit = INITIAL_PAGE;
  // Hard ceiling on `localMessages` to prevent unbounded growth in a long
  // session of repeated scroll-ups. Higher than `MAX_LOCAL_MESSAGES` (which
  // governs WS receive) because user-initiated scroll-up is intentional and
  // shouldn't drop messages they just brought in.
  const MAX_TOTAL_MESSAGES = 1000;
  const SCROLL_LOAD_OLDER_PX = 80;
  const [hasMoreOlder, setHasMoreOlder] = createSignal(true);
  const [loadingOlder, setLoadingOlder] = createSignal(false);
  // Declared here (not down by its own effect, near `visibleMessages`) and
  // ahead of the `messages` resource below: `createResource`'s fetcher runs
  // SYNCHRONOUSLY up to its first `await` as part of setting up the
  // resource, inline during this component's initial body execution — not
  // deferred to a later microtask the way a plain `async` callback outside
  // Solid's reactive graph would be. The fetcher below calls
  // `setStrandedRecoverAttempts` before any `await`, so if this signal were
  // declared later in the file (as it originally was), that reference would
  // hit the `const`'s temporal dead zone and throw `ReferenceError: Cannot
  // access 'setStrandedRecoverAttempts' before initialization` on every
  // channel open — which is exactly what shipped and broke web AND desktop
  // (same bug, same file shape) until caught by actually running the app.
  const [strandedRecoverAttempts, setStrandedRecoverAttempts] = createSignal(0);
  // Permalink jump (spec 06 §6.5). `null` in the normal flow — every
  // jump-only branch below is gated on it, so a channel opened without `?msg=`
  // behaves exactly as before. `loading`: the single `around` fetch is in
  // flight (the newest page stays on screen under a "Jumping…" overlay).
  // `detached`: `localMessages` IS the jump window — the newest page and the
  // cache seed are hidden (they would leave a silent gap) until the window
  // pages forward into the live tail or the user jumps to the present.
  // Declared ahead of the `messages` resource for the same TDZ reason as above.
  const [jump, setJump] = createSignal<{ channelId: number; target: string; phase: 'loading' | 'detached' } | null>(null);
  const detached = () => {
    const j = jump();
    return !!j && j.phase === 'detached' && j.channelId === props.channelId;
  };
  // Newer history exists past the window's last row (`has_more_after`).
  const [jumpHasMoreAfter, setJumpHasMoreAfter] = createSignal(false);
  const [loadingNewer, setLoadingNewer] = createSignal(false);
  // Live messages that arrived while detached: held back (not appended, no
  // auto-scroll) and merged in when the window re-attaches to the tail.
  const [jumpBuffer, setJumpBuffer] = createSignal<any[]>([]);
  // Banner count: others' messages only, and not suppressed button presses.
  // Only rows that arrived LIVE while detached count — not the pre-jump rows
  // held back with them (already seen).
  const [jumpLiveIds, setJumpLiveIds] = createSignal<ReadonlySet<string>>(new Set());
  const jumpNewCount = () => jumpBuffer().filter((m) =>
    jumpLiveIds().has(msgIdToHex(m.msg_id)) && m.author !== walletAddress() && !msgViaButton(m)).length;
  // Why the jump could not land (plan §9): `target_found: false` ("isn't on
  // your current node"), or a failed request classified by the channel record.
  const [jumpNotice, setJumpNotice] = createSignal<'not-on-node' | Exclude<JumpFailure, 'error'> | null>(null);
  // The live buffer shed its oldest rows (cap): re-attaching must refetch the
  // newest page instead of trusting the buffer alone.
  let jumpBufferDropped = false;
  // Bumped on every jump start / exit; an `around` / `after` response for an
  // older token is dropped.
  let jumpToken = 0;
  // True between landing the window and scrolling to the target, so the
  // auto-scroll effect cannot drag the view to the bottom first.
  let jumpLanding = false;
  // AbortController for the in-flight initial fetch, so a fast channel-switch
  // cancels the previous request instead of letting it pile up on the main
  // thread and clobber state out of order.
  let initFetchAbort: AbortController | null = null;
  const [messages, { refetch: refetchMessages }] = createResource(
    () => ({ channelId: props.channelId, auth: authStatus() }),
    async ({ channelId }) => {
      if (!channelId) return [];
      // Only clear local messages on channel switch
      if (channelId !== lastChannelId) {
        setLocalMessages([]);
        // Seed from the local cache in the SAME tick as the reset above —
        // paints the channel instantly from its last-seen snapshot instead
        // of a blank screen while this fetch is in flight. Validated (or
        // discarded, if stale beyond recovery) once the fetch below
        // resolves; see the merge effect after this resource.
        setCachedMessages(readCachedMessages('ch', channelId, getCurrentNodeUrl()));
        lastChannelId = channelId;
        prevMsgCount = 0;
        initialLoad = true;
        setLastReadTs(null);
        setHasMoreOlder(true);
        // Reset loading flag so the new channel's first scroll-to-top can
        // load older messages even if the previous channel had a fetch in
        // flight when we switched away.
        setLoadingOlder(false);
        // An attempt count exhausted by a griefed channel must not carry
        // over and deny recovery attempts in the NEXT channel switched to.
        setStrandedRecoverAttempts(0);
      }
      // Mark prior in-flight fetch as stale. The SDK doesn't accept an
      // AbortSignal yet — the underlying fetch still runs to completion,
      // but we discard its result via `myToken.aborted` so state doesn't
      // get clobbered out of order on rapid channel switches.
      if (initFetchAbort) initFetchAbort.abort();
      initFetchAbort = new AbortController();
      const myAbort = initFetchAbort;
      try {
        const client = getClient();
        // Probe channel unread count so we can size the initial page so that
        // the first unread message is visible *with* some older context, not
        // pushed off the top. Only meaningful for signed-in users.
        let limit = INITIAL_PAGE;
        if (authStatus() === 'ready') {
          try {
            const unreadResp = await client.getUnreadCounts();
            if (myAbort.signal.aborted) return [];
            const n = unreadResp?.unread?.[String(channelId)] ?? 0;
            if (n > 0) limit = Math.min(MAX_INITIAL, Math.max(INITIAL_PAGE, n + 20));
          } catch { /* fall back to default page size */ }
        }
        const resp = await client.getChannelMessages(channelId, limit);
        if (myAbort.signal.aborted) return [];
        if (resp.last_read_ts !== undefined) setLastReadTs(resp.last_read_ts);
        // Defensive: hard-cap the response at the requested limit. Protects
        // against a malicious or buggy node returning more rows than asked,
        // which would otherwise blow up render and the profile-resolver fan-out.
        const capped = (resp.messages || []).slice(0, limit);
        // If we got fewer messages than asked for, there's nothing older.
        // (While detached, `hasMoreOlder` describes the jump window instead.)
        if (capped.length < limit && !detached()) setHasMoreOlder(false);
        lastFetchRequestedLimit = limit;
        return capped;
      } catch (e) {
        // 403/404 means access was actually revoked (removed from a
        // private channel, channel deleted) — as opposed to a generic
        // network blip, which a stale local cache should survive. Clear
        // the cache too, not just the live view: otherwise the next open
        // paints the same now-inaccessible content from disk again.
        if (isAccessRevokedError(e)) {
          clearCachedMessages('ch', channelId, getCurrentNodeUrl());
          // `clearCachedMessages` only wipes disk + the module's in-memory
          // `warm` layer — the LIVE `cachedMessages` signal, already
          // seeded for this channel earlier in this same fetcher run,
          // would otherwise keep rendering the pre-revocation content for
          // the rest of the session regardless (re-audit finding: the
          // merge effect's empty-`fresh` case is a no-op union, so it
          // would never clear this on its own).
          setCachedMessages([]);
        }
        return [];
      }
    },
  );

  // Reconcile the cache seed against the fetch above once it resolves —
  // NOT via an `after`-cursor refresh (see `mergeMessages`'s doc comment
  // for why that can never surface an edit/delete on an already-cached
  // row). An empty/failed fetch (`messages()` still `[]`) is a no-op union
  // that leaves the cache seed exactly as it was, so a transient failure
  // right after a channel switch doesn't wipe the instant-paint content.
  //
  // CRITICAL (re-audit finding, empirically confirmed against the real
  // solid-js runtime — including a rapid A→B[slow]→C switch and a
  // switch-away-and-back-before-the-abandoned-fetch-resolves case):
  // `createResource` RETAINS the PREVIOUS channel's `value()` while a new
  // fetch is in flight — `messages()` does not become `undefined` on a
  // channel switch, it keeps returning the OLD channel's rows until the
  // NEW fetch's `completeLoad` runs. This effect tracks `props.channelId`
  // (read below) too, so on a switch it re-runs in the SAME reactive
  // batch, BEFORE the new fetch resolves — merging the previous channel's
  // messages into the just-seeded cache for the NEW channel.
  //
  // Closed by `messages.loading` — true for the whole window described
  // above; skipping the merge while it's true defers to the next re-run,
  // which happens once loading flips back to false (i.e. once `value()`
  // is guaranteed to be the CURRENT channel's data). An EARLIER version of
  // this fix also added a `channel_id` spot-check on `fresh` as
  // "belt-and-suspenders" — removed (round-3 re-audit finding): REST-
  // fetched chat envelopes never carry a `channel_id` field at all (only
  // WS frames do, via a separate path into `localMessages`), so the check
  // validated nothing today, and worse, would silently disable this
  // effect FOREVER for a channel if the node ever started attaching
  // `channel_id` in a shape the check doesn't recognize — exactly the
  // "edit/delete renders from cache forever" failure this whole cache
  // exists to prevent. Removed rather than left in as an inert check that
  // reads as a stronger guarantee than it provides.
  //
  // This effect's `messages()`/`props.channelId` source is always-truthy
  // (`{ channelId, auth }`), so `createResource` never short-circuits and
  // `loading` always cycles through its real lifecycle — the DM
  // equivalent originally used a `peerAddress-or-undefined` source, which
  // short-circuited on `undefined` and left `loading` permanently `false`
  // during that window, bypassing its own version of this same guard
  // (round-3 re-audit finding; see `DmConversationView.tsx`'s resource
  // definition for the fix).
  createEffect(() => {
    if (messages.loading) return;
    const fresh = messages();
    const channelId = props.channelId;
    if (!channelId || fresh === undefined) return;
    setCachedMessages((prev) => mergeMessages(prev, fresh, lastFetchRequestedLimit));
  });

  /** Load an older page and prepend it without flicker. */
  const loadOlderMessages = async () => {
    const channelId = props.channelId;
    if (!channelId || loadingOlder() || !hasMoreOlder()) return;
    const all = allMessages();
    if (all.length === 0) return;
    // Find the oldest non-optimistic msg to use as the `before` cursor
    let oldestId: string | null = null;
    for (const m of all) {
      const id = msgIdToHex(m.msg_id);
      if (id && !id.startsWith('local-')) { oldestId = id; break; }
    }
    if (!oldestId) return;
    const jumpAtStart = jump();
    setLoadingOlder(true);
    // Capture scroll metrics so we can preserve viewport position after prepend
    const el = messagesRef;
    const prevScrollHeight = el?.scrollHeight ?? 0;
    const prevScrollTop = el?.scrollTop ?? 0;
    try {
      const client = getClient();
      const resp = await client.getChannelMessages(channelId, OLDER_PAGE, oldestId);
      // Channel-switch race guard: if the user navigated to a different
      // channel while we were waiting for the response, drop the result —
      // otherwise we'd prepend channel A's history into channel B's state.
      if (props.channelId !== channelId) return;
      // Same for a jump started / left meanwhile: this page belongs to the
      // view that asked for it.
      if (jump() !== jumpAtStart) return;
      // Defensive: hard-cap response at the requested limit (server can be
      // malicious or buggy and return more than asked).
      const older = (resp.messages || []).slice(0, OLDER_PAGE);
      // Jump window: the exact `has_more_before` (legacy `has_more`) per
      // spec 06 §6.5; the normal flow keeps its short-page rule.
      if (detached()) setHasMoreOlder(moreBefore(resp));
      else if (older.length < OLDER_PAGE) setHasMoreOlder(false);
      if (older.length === 0) return;
      if (detached()) {
        // Jump window: the newest end is NOT backed by the (hidden) newest
        // page, so trimming it re-arms forward paging.
        const r = mergeWindowPage(localMessages(), older, 'older', MAX_TOTAL_MESSAGES, (m: any) => msgIdToHex(m.msg_id));
        setLocalMessages(r.rows);
        if (r.trimmed) setJumpHasMoreAfter(true);
      } else setLocalMessages((prev) => {
        const seen = new Set(prev.map((m) => msgIdToHex(m.msg_id)));
        const fresh = older.filter((m: any) => !seen.has(msgIdToHex(m.msg_id)));
        const merged = [...fresh, ...prev];
        // Cap total. Trim the *newest* end (which is API-resourced and will
        // be re-fetched on a future channel revisit) rather than the just-
        // loaded older page the user explicitly requested.
        return merged.length > MAX_TOTAL_MESSAGES
          ? merged.slice(0, MAX_TOTAL_MESSAGES)
          : merged;
      });
      // Restore scroll position so the user stays anchored on the same row
      requestAnimationFrame(() => {
        if (!el) return;
        const delta = el.scrollHeight - prevScrollHeight;
        el.scrollTop = prevScrollTop + delta;
      });
    } catch {
      /* leave hasMoreOlder true so user can retry by scrolling */
    } finally {
      setLoadingOlder(false);
    }
  };

  const [pinnedMessages] = createResource(
    () => ({ channelId: props.channelId, auth: authStatus() }),
    async ({ channelId }) => {
      if (!channelId) return [];
      try {
        const client = getClient();
        const resp = await client.getChannelPins(channelId);
        return resp.pinned_messages;
      } catch {
        return [];
      }
    },
  );

  // `wallet` is in the source so a wallet change always starts a fresh load
  // (state leaves 'ready'): every side effect below is gated on a usable
  // record, and a record fetched for the PREVIOUS account must never count.
  const [channelInfo, { refetch: refetchChannelInfo }] = createResource(
    () => ({ channelId: props.channelId, auth: authStatus(), wallet: walletAddress() }),
    async ({ channelId }) => {
      if (!channelId) return null;
      try { return await getClient().getChannel(channelId); }
      catch { return null; }
    },
  );

  // Fetch current user's channel role for permission gating.
  // Cache hits avoid a 200-member fetch on every channel switch — role rarely
  // changes mid-session, and refetching adds latency and pressure on the node.
  createEffect(() => {
    const id = props.channelId;
    const me = walletAddress();
    if (!id || !me) { setMyRole('member'); return; }
    const cached = roleCacheGet(id, me);
    if (cached) { setMyRole(cached); return; }
    // Guard: never launch a second members fetch for the same (channel,me)
    // while one is pending — otherwise a re-firing effect floods the node
    // (2026-06-09). `untrack` so the Set check/mutation doesn't add reactive deps.
    const key = roleCacheKey(id, me);
    if (untrack(() => roleFetchInFlight.has(key))) return;
    roleFetchInFlight.add(key);
    getClient().getChannelMembers(id, { limit: 200 }).then((resp) => {
      const member = resp.members.find((m) => m.address === me);
      const role = (member?.role as any) ?? 'member';
      roleCacheSet(id, me, role);
      setMyRole(role);
    }).catch(() => setMyRole('member')).finally(() => {
      roleFetchInFlight.delete(key);
    });
  });

  const isMod = () => myRole() === 'moderator' || myRole() === 'creator';

  // P2d: opening a private channel whose key-epoch floor is ahead of our key means a
  // removal happened while we (or all mods) were offline and no one has re-keyed yet.
  // Rotate to the floor (any member may; no-op once someone has). This is the
  // catch-up path that makes rotation robust to nobody being online at removal time.
  //
  // Gated on a usable record for THIS channel: `createResource` keeps the previous
  // channel's record during a switch, and its floor/type must never drive a
  // rotation of the newly opened channel.
  createEffect(() => {
    if (!props.channelId || !channelRecordUsable({ allowRestricted: true }) || !isPrivate()) return;
    const floor = channelInfo()?.channel?.key_epoch_floor ?? 0;
    if (floor > 0) void rotateChannelKey(props.channelId, floor, true);
  });

  // Whether the current viewer may post in this channel under the runtime
  // posting policy (protocol spec §3.6). False in `ReadPublic` (broadcast)
  // channels for non-creator/non-mod members. Reactions stay enabled
  // independently — they're rendered per-message, not in the composer.
  const canPostHere = () => {
    const ch = channelInfo()?.channel;
    const me = walletAddress();
    if (!ch || !me) return true; // before-load: don't flash the banner
    return canPost(
      { channel_type: ch.channel_type, creator: ch.creator },
      me,
      isMod(),
    );
  };
  const isBroadcastChannel = () =>
    (channelInfo()?.channel?.channel_type ?? 0) === CHANNEL_TYPE_READ_PUBLIC;

  // P2: private channels are end-to-end encrypted. Only creator/mods may ESTABLISH
  // an epoch key (matches the node's group-key model); regular members fetch + wait.
  // A private-range id (>= PRIVATE_CHANNEL_ID_FLOOR) is private whatever the
  // node's record says (web 0.85.0 audit B1).
  const isPrivate = () =>
    (props.channelId != null && isPrivateRangeId(props.channelId))
    || (channelInfo()?.channel?.channel_type ?? 0) === CHANNEL_TYPE_PRIVATE;

  // P4: a channel's content is encrypted when the node flags `encryption_enabled`
  // (forced on for new public/ReadPublic channels) OR it is a private channel
  // (always encrypted). This — NOT the channel type — drives encrypt-on-send and
  // decrypt-on-render. Legacy plaintext channels (no flag) stay v1 (dual-read).
  // FAILS CLOSED while `channelInfo` hasn't resolved (see channelEncryption.ts) —
  // never plaintext-upload media just because the channel record isn't in yet.
  const isEncrypted = () =>
    resolveIsEncrypted(channelInfo.state, channelInfo()?.channel, CHANNEL_TYPE_PRIVATE, props.channelId ?? undefined);
  // Belt-and-suspenders alongside the fail-closed `isEncrypted()` above: hold
  // the attach UI itself disabled until the channel record is in, so a user
  // can't even try to attach during the exact window `isEncrypted()` used to
  // get wrong. `isEncrypted()` alone already prevents a plaintext upload, but
  // this avoids attaching-then-finding-out the channel was actually plaintext
  // legacy (which would produce a needlessly-encrypted attachment other
  // members with no key can't read).
  const channelInfoResolved = () => channelInfo.state === 'ready';
  // Public channels have no removal-rotation (anti-bulk-readout only, not member-
  // confidential), so only PRIVATE members are gated to mods for key establishment;
  // in a public encrypted channel ANY member may seed/cover the epoch key.
  const canEstablishKey = () => (isPrivate() ? isMod() : true);
  // The rotation floor only applies to private channels (public never rotates).
  const encFloor = () => (isPrivate() ? (channelInfo()?.channel?.key_epoch_floor ?? 0) : 0);

  // The channel record is a definite answer for THIS channel (resolved, non-null,
  // typed, not the restricted non-member summary). Side effects gate on this —
  // never on `isEncrypted()`, which is fail-closed (`true` while unknown).
  const channelRecordUsable = (opts?: { allowRestricted?: boolean }) => {
    const info = channelInfo();
    const ch = info?.channel;
    if (!isChannelRecordUsable(
      channelInfo.state,
      ch,
      opts?.allowRestricted ? undefined : (info as { restricted?: boolean } | null | undefined)?.restricted,
    )) return false;
    return ch!.channel_id === undefined || ch!.channel_id === props.channelId;
  };

  // Channel type for the key-cover paths (web 0.85.0, verify-before-cover):
  // `true`/`false` only from a usable record for THIS channel; `undefined`
  // while it is loading/stale, which makes channelCrypto look the type up
  // itself instead of covering a private channel as if it were public.
  // (`isPrivate()` alone reads false while loading — fail-open for this use.)
  const privateHint = (): boolean | undefined => props.channelId == null ? undefined : privateHintFor(
    props.channelId,
    channelRecordUsable({ allowRestricted: true }),
    channelInfo()?.channel?.channel_type,
    CHANNEL_TYPE_PRIVATE,
  );

  // A failed channel fetch resolves to `null` and nothing else refetches it
  // (only `channel_members_changed` does), so with send now gated on a usable
  // record the composer would stay blocked until the channel is reopened.
  // Retry a bounded number of times, spaced out, per wallet:channel — a channel
  // that really doesn't exist (404) costs at most a handful of requests.
  // Parity with desktop; schedule in lib/channelInfoRetry.ts.
  let infoRetry = initialChannelInfoRetry();
  createEffect(() => {
    const cid = props.channelId;
    const me = walletAddress();
    if (!cid || channelInfo.state !== 'ready' || channelInfo() != null) return;
    const step = nextChannelInfoRetry(infoRetry, `${me ?? ''}:${cid}`);
    infoRetry = step.state;
    if (step.delayMs === null) return;
    const timer = setTimeout(() => { void refetchChannelInfo(); }, step.delayMs);
    onCleanup(() => clearTimeout(timer));
  });

  // P4: reading or posting in an encrypted channel requires membership — the node
  // only wraps the epoch key to members (anyone may join a public channel
  // permissionlessly and obtain the key). Lurking-without-joining works for
  // plaintext channels but not encrypted ones, so ensure membership once when
  // opening an encrypted channel. Private channels are joined only through the
  // invite/join flow.
  //
  // POSITIVE EVIDENCE ONLY (web 0.82.0): this used to be gated on
  // `isEncrypted() && !isPrivate()`. `isEncrypted()` fails closed (true while the
  // record is loading / errored / 404) and `isPrivate()` is false in the same
  // window, so the join fired for ANY channel — including private ones — before
  // its record loaded; the node accepted it, creating real membership and key
  // cover. `shouldAutoJoinEncryptedChannel` requires a usable record that says
  // non-private AND `encryption_enabled === true`. Bookkeeping is per
  // wallet:channel in lib/autoJoin.ts.
  createEffect(() => {
    const cid = props.channelId;
    const me = walletAddress();
    if (!cid || !me || authStatus() !== 'ready') return;
    const info = channelInfo();
    if (!shouldAutoJoinEncryptedChannel(
      channelInfo.state,
      info?.channel,
      CHANNEL_TYPE_PRIVATE,
      (info as { restricted?: boolean } | null | undefined)?.restricted,
      cid,
    )) return;
    if (info!.channel!.channel_id !== undefined && info!.channel!.channel_id !== cid) return;
    // Never join as an unlinked device: the node would record the device address
    // as the member and no key could ever be wrapped to it. Tracked, so the join
    // runs as soon as the device is linked (the banner asks for that).
    if (deviceMappingFailed()) return;
    void ensureEncryptedChannelMembership(cid, me, async (id) => {
      const link = await ensureDeviceLinked(false);
      if (link !== 'linked' || walletAddress() !== me) throw new Error('device not linked to the wallet');
      return getClient().joinChannel(id);
    });
  });

  // Per-message decrypted display for private channels, keyed by msg_id. Decryption
  // is async (the channel key may need a node round-trip), so we resolve it off to
  // the side and render from this map (mirrors the DM view).
  const [chanDisplays, setChanDisplays] = createSignal<Record<string, DmDisplay>>({});
  const decodedEditStamp = new Map<string, number>();
  // Shared with the late-key-arrival poll below and the `channel_members_changed`
  // WS handler: a fresh membership change renews the give-up budget, since that
  // event is exactly the signal that a cover is likely in flight.
  let waitTicks = 0;
  // Reset the per-channel decrypt caches when switching channels (prevents stale
  // display + unbounded growth across a long session).
  createEffect(() => {
    props.channelId; // track
    setChanDisplays({});
    decodedEditStamp.clear();
  });
  createEffect(() => {
    if (!isEncrypted() || !props.channelId) return;
    const msgs = allMessages(); // track
    // Opportunistically wrap the current channel key to any member device that has
    // joined since (throttled, no-op if I don't hold the key yet).
    void coverChannelMembers(props.channelId, privateHint());
    const cur = untrack(() => chanDisplays());
    for (const msg of msgs) {
      const id = msg.msg_id;
      if (!id) continue;
      const stamp = Number(msg.last_edited_at ?? 0);
      const existing = cur[id];
      if (existing && existing.kind !== 'waiting' && decodedEditStamp.get(id) === stamp) continue;
      decodedEditStamp.set(id, stamp);
      decryptChannelMessage(msg.payload, props.channelId)
        .then((disp) => setChanDisplays((prev) => ({ ...prev, [id]: disp })))
        .catch(() => setChanDisplays((prev) => ({ ...prev, [id]: { kind: 'error' } })));
    }
  });

  // Late channel-key arrival: the decrypt effect above only re-runs when the message
  // LIST changes, so when a brand-new member joins and an existing member's client
  // wraps the key to them moments later, the already-rendered messages would sit on
  // "waiting" until the channel is re-opened. Poll while anything is waiting: re-fetch
  // the key (fetchChannelKey caches only successes, so a retry resolves once the
  // envelope lands) and re-decrypt. Stops once nothing is waiting, on channel switch,
  // or after a bounded number of still-waiting ticks (renewed by the
  // `channel_members_changed` WS handler below, since a cross-node cold topic-mesh
  // + host-notify-mod + gossip-back round trip observed in testnet bake-in can run
  // well past a naive ~1 minute cutoff).
  createEffect(() => {
    const cid = props.channelId;
    if (!isEncrypted() || !cid) return;
    waitTicks = 0;
    const timer = setInterval(() => {
      const displays = untrack(() => chanDisplays());
      const waitingIds = Object.keys(displays).filter((id) => displays[id]?.kind === 'waiting');
      if (waitingIds.length === 0) return; // nothing to retry this tick
      if (++waitTicks > 100) { clearInterval(timer); return; } // ~5min of waiting → give up
      const msgs = untrack(() => allMessages());
      for (const id of waitingIds) {
        const msg = msgs.find((m) => m.msg_id === id);
        if (!msg) continue;
        decryptChannelMessage(msg.payload, cid)
          .then((disp) => {
            if (disp.kind !== 'waiting') {
              setChanDisplays((prev) => ({ ...prev, [id]: disp }));
            }
          })
          .catch(() => { /* keep waiting; next tick retries */ });
      }
    }, 3000);
    onCleanup(() => clearInterval(timer));
  });

  // Key-epoch state for THIS channel (module signals in channelCrypto, scoped to
  // the active account and reset on a switch).
  const keyRekeying = () => props.channelId != null && isEncrypted() && channelRekeying(props.channelId);
  const KEY_ISSUE_TEXT = {
    node: 'channel_key_issue_node',
    binding: 'channel_key_issue_binding',
    agree: 'channel_key_issue_agree',
    elsewhere: 'channel_key_elsewhere',
    pq_mismatch: 'pq_node_mismatch',
    pq_node_update: 'pq_node_needs_update',
    pq_required: 'pq_wrap_refused',
  } as const;
  const keyIssueText = (): string | null => {
    if (props.channelId == null || !isEncrypted()) return null;
    const issue = channelKeyIssue(props.channelId);
    return issue ? t(KEY_ISSUE_TEXT[issue]) : null;
  };

  /** Display text for a message body — decrypted for encrypted channels, else plaintext. */
  const displayContent = (msg: any): string => {
    if (!isEncrypted()) return getPayloadContent(msg.payload);
    const d = chanDisplays()[msg.msg_id];
    if (!d) return '…'; // decrypting (resolves async)
    if (d.kind === 'text' || d.kind === 'plain') return d.text;
    if (d.kind === 'waiting') return `🔒 ${t('channel_waiting_for_key')}`;
    return `🔒 ${t('channel_cannot_decrypt')}`;
  };

  // Attachment rendering split (P5): on an ENCRYPTED channel the wire `attachments`
  // are opaque ciphertext CIDs (must NOT be shown via the plaintext path); the real
  // attachments are the `media` descriptors sealed inside the decrypted content,
  // rendered by <EncryptedAttachments>. On a plaintext channel it's the reverse.
  const msgAttachments = (msg: any) => (isEncrypted() ? [] : getPayloadAttachments(msg.payload));
  const msgMedia = (msg: any): MediaDescriptor[] => {
    if (!isEncrypted()) return [];
    // Optimistic local echo carries descriptors directly; server-echoed messages
    // surface them via the decrypt wrapper (chanDisplays).
    if (msg._media) return msg._media as MediaDescriptor[];
    const d = chanDisplays()[msg.msg_id];
    return d && d.kind === 'text' && d.media ? d.media : [];
  };
  // `buttons`/`via_button` stay PLAINTEXT even in encrypted channels (protocol
  // §3.3) — same treatment as `mentions` above, so no isEncrypted() split.
  const msgButtons = (msg: any) => getPayloadButtons(msg.payload);
  // `getPayloadViaButton` is a full msgpack decode; `visibleMessages` below
  // calls this once per message on every `allMessages()` recompute (every WS
  // message, poll tick, reaction, edit). Message objects from `allMessages`
  // are stable references (see its own comment — filtered/sorted, never
  // recreated) and `via_button` never changes for a given message once set,
  // so a WeakMap cache turns this back into O(1) amortized instead of a
  // full re-decode of the whole visible window on every change.
  const viaButtonCache = new WeakMap<object, boolean>();
  const msgViaButton = (msg: any): boolean => {
    if (viaButtonCache.has(msg)) return viaButtonCache.get(msg)!;
    const v = getPayloadViaButton(msg.payload);
    viaButtonCache.set(msg, v);
    return v;
  };

  const MAX_LOCAL_MESSAGES = 200;

  // Apply an in-place update (reaction/edit/delete) to the target message
  // WITHOUT refetching the whole list — a refetch rebuilds every row and loses
  // scroll position. Updates the localMessages copy, or copies the target out
  // of the channel resource into localMessages so it wins the dedup. Unknown
  // target → ignored (it'll be correct on the next full load).
  const applyToTarget = (targetId: string, fn: (m: any) => any) => {
    if (detached()) {
      // Jump window: update the row in the window or the held-back live
      // buffer, but never copy a row of the hidden newest page into the window.
      const hit = (m: any) => msgIdToHex(m.msg_id) === msgIdToHex(targetId);
      setLocalMessages((prev) => (prev.some(hit) ? prev.map((m) => (hit(m) ? fn(m) : m)) : prev));
      setJumpBuffer((prev) => (prev.some(hit) ? prev.map((m) => (hit(m) ? fn(m) : m)) : prev));
      return;
    }
    setLocalMessages((prev) => {
      const idx = prev.findIndex((m) => msgIdToHex(m.msg_id) === msgIdToHex(targetId));
      if (idx >= 0) return prev.map((m, i) => (i === idx ? fn(m) : m));
      const fromResource = (messages() || []).find(
        (m) => msgIdToHex(m.msg_id) === msgIdToHex(targetId),
      );
      return fromResource ? [...prev, fn(fromResource)] : prev;
    });
  };

  // Subscribe to channel WebSocket events
  const wsCleanup = onWsEvent((event) => {
    // A membership change on THIS channel may have bumped the key-epoch floor
    // (P2d rotation). Refetch the channel so the send path uses the new floor.
    // The actual re-key is driven app-wide by the Sidebar handler.
    if (event.type === 'channel_members_changed' && event.channel_id === props.channelId) {
      void refetchChannelInfo();
      // Renew the late-key-arrival poll's give-up budget: a membership change is
      // exactly the signal that a key cover may be in flight for a waiting message.
      waitTicks = 0;
      return;
    }
    if (event.type === 'message' && props.channelId) {
      // WS envelopes are loose JSON: `msg_type` is the variant NAME (string) and
      // `channel_id` may arrive as number or string. Widen locally so the
      // defensive runtime checks below typecheck (audit 2026-06-07 B4.1).
      const msg = event.envelope as Omit<typeof event.envelope, 'msg_type' | 'channel_id'> & {
        msg_type: number | string;
        channel_id?: number | string;
      };
      if (msg.channel_id === props.channelId || msg.channel_id === String(props.channelId)) {
        // Reactions: apply the delta IN PLACE (no refetch → no scroll jump).
        // Skip our OWN reaction — handleReact already counted it optimistically,
        // so applying the echo would double-count.
        if (msg.msg_type === 'ChatReaction') {
          const emoji = msg.emoji;
          if (msg.author === walletAddress() || !msg.target_msg_id || !emoji) return;
          applyToTarget(msg.target_msg_id, (m) => {
            const reactions = { ...(m.reactions || {}) };
            const cur = reactions[emoji] || 0;
            const next = msg.remove ? cur - 1 : cur + 1;
            if (next <= 0) delete reactions[emoji];
            else reactions[emoji] = next;
            return { ...m, reactions };
          });
          return;
        }
        // Edits/deletes: apply in place (covers resource messages too).
        if (msg.msg_type === 'ChatEdit' || msg.msg_type === 'ChatDelete') {
          const targetId = msg.target_msg_id || msg.msg_id;
          if (targetId) {
            applyToTarget(targetId, (m) =>
              msg.msg_type === 'ChatDelete'
                ? { ...m, deleted: true }
                : { ...m, payload: msg.payload, edited: true, last_edited_at: msg.timestamp },
            );
            return;
          }
        }
        if (detached()) {
          // Held back while viewing a jump window (plan §6.1 step 7): no
          // append, no auto-scroll, no read marker. The banner shows the count.
          const r = bufferLive(jumpBuffer(), msg, MAX_TOTAL_MESSAGES, (m: any) => msgIdToHex(m.msg_id));
          if (r.dropped) jumpBufferDropped = true;
          setJumpBuffer(r.rows);
          if (r.rows.includes(msg)) {
            // Keep only ids still in the capped buffer, so the set never
            // outgrows it while the view stays detached.
            const live = new Set<string>();
            const prev = jumpLiveIds();
            for (const m of r.rows) {
              const id = msgIdToHex(m.msg_id);
              if (prev.has(id)) live.add(id);
            }
            live.add(msgIdToHex(msg.msg_id));
            setJumpLiveIds(live);
          }
          return;
        }
        setLocalMessages((prev) => {
          // Remove optimistic messages that match this real message
          // (same author, timestamp within 10s)
          const filtered = prev.filter((m) => {
            if (!m._optimistic) return true;
            return !(m.author === msg.author &&
              Math.abs(normalizeTs(m.timestamp) - normalizeTs(msg.timestamp)) < 10000);
          });
          // Skip if already present (WS can re-deliver)
          if (filtered.some((m) => msgIdToHex(m.msg_id) === msgIdToHex(msg.msg_id))) return filtered;
          const next = [...filtered, msg];
          return next.length > MAX_LOCAL_MESSAGES ? next.slice(-MAX_LOCAL_MESSAGES) : next;
        });
        // Increment new-message badge if user is scrolled away. Skip a
        // button press (protocol §3.3) — it's suppressed from the default
        // feed render (see `visibleMessages`), so counting it here would
        // show "N new" with nothing new to scroll to.
        if (messagesRef && msg.author !== walletAddress() && !msgViaButton(msg)) {
          const { scrollTop, scrollHeight, clientHeight } = messagesRef;
          if (scrollHeight - scrollTop - clientHeight >= SCROLL_NEAR_BOTTOM_PX) {
            setNewMsgCount((c) => c + 1);
          }
        }
        // Mark channel as read while viewing so unread badge doesn't appear.
        // Deferred to a microtask so the network request doesn't share the
        // current frame with the WS handler's reactive updates. Re-check
        // `authStatus()` inside the microtask so a logout-in-flight doesn't
        // sign the read-marker with a stale signer.
        if (authStatus() === 'ready') {
          const cid = props.channelId!;
          queueMicrotask(() => {
            if (authStatus() !== 'ready') return;
            getClient().markChannelRead(cid).catch(() => {});
          });
        }
      }
    }
  });
  onCleanup(wsCleanup);

  // Reactive channel subscription (WS only — keyed on the channel id alone).
  let prevChannelId: string | null = null;
  createEffect(() => {
    const id = props.channelId ? String(props.channelId) : null;
    if (prevChannelId) wsUnsubscribeChannels([prevChannelId]);
    if (id) {
      wsSubscribeChannels([id]);
      setTimeout(() => inputRef()?.focus(), 50);
    }
    prevChannelId = id;
  });

  // Remember the channel (per-wallet `lastChannel`) and mark it read — only once
  // the record is a usable answer for THIS channel and THIS signed-in wallet.
  // These used to run on mount, keyed on the channel id alone: they fired with
  // no wallet (writing the bare, un-namespaced key), for channels whose record
  // 404'd, and — after a wallet change with the view still on screen — recorded
  // the previous account's channel as the new account's last channel, which the
  // tab memory then navigated back into. De-duplicated per `wallet:channel`, so
  // a record refetch does not re-mark, but reopening the channel does.
  let lastRememberedKey: string | null = null;
  createEffect(() => {
    const cid = props.channelId;
    const me = walletAddress();
    if (!cid || !me || authStatus() !== 'ready') return;
    if (!channelRecordUsable()) return;
    // Not while a permalink jump is loading or detached: the viewer is not at
    // the live end. Tracked, so this runs once the view rejoins it (attach to
    // the tail, jump to present, or a jump that fell back to the newest page).
    if (jump()) return;
    const key = `${me}:${cid}`;
    if (key === lastRememberedKey) return;
    lastRememberedKey = key;
    setSetting('lastChannel', cid);
    // Deferred so the channel-switch click doesn't share a frame with the
    // network request + reactive cascade. The re-check guards against a
    // logout / wallet change in between signing the read-marker for the
    // wrong wallet.
    queueMicrotask(() => {
      if (authStatus() !== 'ready' || walletAddress() !== me) return;
      try { getClient().markChannelRead(cid).catch(() => {}); }
      catch { /* SDK method may not exist on older builds */ }
    });
  });
  onCleanup(() => {
    if (prevChannelId) wsUnsubscribeChannels([prevChannelId]);
  });

  // Deduplicate and sort messages
  const allMessages = createMemo(() => {
    const seen = new Set<string>();
    // Detached jump window: only the window (`localMessages`) renders.
    const isDetached = detached();
    const apiMsgs = isDetached ? [] : (messages() || []);
    const local = localMessages();
    // Remove optimistic messages that now have a real counterpart (same author,
    // similar timestamp). Match against BOTH the API resource AND the real
    // (non-optimistic) messages already in localMessages — the real message can
    // arrive via the WS echo or the poll (into localMessages), not just the
    // resource, so checking apiMsgs alone left a duplicate until a full reload.
    const realMsgs = [...apiMsgs, ...local.filter((m) => !m._optimistic)];
    const filteredLocal = local.filter((lm) => {
      if (!lm._optimistic) return true;
      return !realMsgs.some((am) =>
        am.author === lm.author &&
        Math.abs(normalizeTs(am.timestamp) - normalizeTs(lm.timestamp)) < 10000,
      );
    });
    // localMessages first so in-place updates (delete, edit, react) applied to
    // the localMessages copy take priority in the dedup; cachedMessages last
    // (lowest priority) — it's already been reconciled against the fetch
    // above by the merge effect, but local/api still win on anything newer
    // than that reconciliation (a WS edit landing mid-fetch, e.g.).
    const combined = [...filteredLocal, ...apiMsgs, ...(isDetached ? [] : cachedMessages())];
    const deduped = combined.filter((msg) => {
      const id = msgIdToHex(msg.msg_id);
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    deduped.sort((a, b) => normalizeTs(a.timestamp) - normalizeTs(b.timestamp));
    return deduped;
  });

  // Persist the live, merged view (not just the raw fetch — this captures
  // WS-applied edits/deletes/reactions too, since `allMessages()` is the
  // full union). Debounced: an undebounced write would re-serialize the
  // whole conversation on every single WS message.
  //
  // CRITICAL, round 2 (re-audit finding — round 1's fix here was
  // INCOMPLETE, not wrong in direction): capturing `{ channelId, snapshot
  // }` at schedule time (rather than re-reading at fire time) closes the
  // "switch-then-flush" race, but `allMessages()` — the snapshot itself —
  // still transitively includes `messages()`, and `createResource` (Solid)
  // RETAINS the PREVIOUS channel's `value()` while a new fetch is in
  // flight (`messages()` does not go `undefined` on a channel switch).
  // So on a switch, THIS effect re-runs (it reads `props.channelId`)
  // BEFORE the new fetch resolves, and the snapshot it captures for the
  // NEW channel id is built from the OLD channel's still-resident
  // `messages()` value. Round 1's mitigation for this — filtering the
  // snapshot by `m.channel_id === channelId` — was VACUOUS: `channel_id`
  // is not a field the node puts on a REST-fetched envelope at all (only
  // WS frames carry it, and those flow through `localMessages`
  // separately), so the filter passed every row through unfiltered.
  // Reproduced empirically against a rapid A→B→C switch with the round-1
  // fix in place: channel A's history landed under channel B's cache key.
  //
  // Fixed the same way the merge effect above already guards itself:
  // `messages.loading` is read UNCONDITIONALLY every run (so it stays a
  // tracked dependency and this effect re-runs the moment it flips), and
  // arming a NEW pending write is skipped for as long as it's `true` —
  // deferring to the next run, which happens once the fetch for the
  // CURRENT channel has actually resolved and `allMessages()` is
  // guaranteed to reflect it. The channel_id filter is removed rather than
  // kept as inert "defense in depth" — it validated nothing and its
  // presence read as a stronger guarantee than actually existed.
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingPersist: { channelId: number; snapshot: any[] } | null = null;
  const writePending = () => {
    if (!pendingPersist) return;
    const { channelId, snapshot } = pendingPersist;
    pendingPersist = null;
    writeCachedMessages('ch', channelId, snapshot, getCurrentNodeUrl());
  };
  const flushCachePersist = () => {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    writePending();
  };
  createEffect(() => {
    const channelId = props.channelId;
    const snapshot = allMessages(); // always read — keeps this effect's
    const loading = messages.loading; // tracking complete regardless of
    const isDetached = detached();      // which branch below runs.
    if (persistTimer) clearTimeout(persistTimer);
    // A channel switch mid-debounce would otherwise silently drop the
    // PREVIOUS channel's still-unwritten snapshot (about to be overwritten
    // below) — flush it first so a switch loses at most nothing, rather
    // than up to a full debounce window's worth of state.
    if (pendingPersist && pendingPersist.channelId !== channelId) writePending();
    if (!channelId) { pendingPersist = null; return; }
    // Don't arm a write while the resource is between channels — this run
    // will fire again the moment `loading` flips back to `false`, at
    // which point `allMessages()` (re-read fresh on that run) is
    // guaranteed to reflect the CURRENT channel.
    if (loading) return;
    // A jump window is a slice of old history, not the channel's recent
    // snapshot — persisting it would seed the next open with a far-away island.
    if (isDetached) return;
    pendingPersist = { channelId, snapshot };
    persistTimer = setTimeout(writePending, 1000);
  });
  onCleanup(flushCachePersist);
  if (typeof document !== 'undefined') {
    const onVisChange = () => { if (document.visibilityState === 'hidden') flushCachePersist(); };
    document.addEventListener('visibilitychange', onVisChange);
    onCleanup(() => document.removeEventListener('visibilitychange', onVisChange));
  }

  // Button-press messages (via_button: true) are suppressed from the default
  // feed — frontend spec §6.1.3: "the user only wants to see the bot's
  // reply, not their own tap." `allMessages()` stays the unfiltered source of
  // truth (reply-preview lookups, edit prefill, scroll-to-message all still
  // need to resolve ANY message by id); this derived list is what actually
  // renders, including date-separator/continuation grouping — a hidden press
  // sitting between two real messages must not visually break or extend a
  // continuation run either.
  // A button-press message (via_button) is suppressed from the default feed
  // render below — but a permalink/share-link (`?msg=`) MUST still be able
  // to land on one (frontend spec §6.1.3: "Search results, permalinks, and
  // any moderation/report view MUST render every message unconditionally").
  // The deep-link effect further down sets this to the target hex id while
  // it's actively trying to resolve `?msg=<hex>`.
  const [deepLinkPinnedId, setDeepLinkPinnedId] = createSignal<string | null>(null);
  const visibleMessages = createMemo(() => {
    const pinned = deepLinkPinnedId();
    return allMessages().filter((m) => !msgViaButton(m) || msgIdToHex(m.msg_id) === pinned);
  });

  // `via_button` carries NO server-side authority (protocol §3.3 — any
  // wallet can set it on an ordinary message), so a loaded page that's
  // entirely button-presses is directly attacker-reachable: post enough of
  // them and `visibleMessages()` goes empty while `allMessages()` isn't.
  // `.chat-messages` then has no rendered children, so `scrollHeight ===
  // clientHeight` and the scroll-driven `handleScroll` pagination
  // (`loadOlderMessages`'s only other caller besides the deep-link effect)
  // can never fire — the channel would otherwise render permanently blank.
  // Drive recovery from here instead of from a scroll event that can't
  // happen; capped so a very long, entirely-suppressed run can't turn into
  // unbounded background fetching — beyond the cap this falls through to
  // the ordinary empty-state fallback below. (`strandedRecoverAttempts`
  // itself is declared up near `hasMoreOlder`/`loadingOlder` — see that
  // declaration's comment for why.)
  const MAX_STRANDED_RECOVER = 10;
  createEffect(() => {
    if (visibleMessages().length === 0 && allMessages().length > 0
        && hasMoreOlder() && !loadingOlder()) {
      if (strandedRecoverAttempts() < MAX_STRANDED_RECOVER) {
        setStrandedRecoverAttempts((n) => n + 1);
        loadOlderMessages();
      }
    } else if (visibleMessages().length > 0) {
      setStrandedRecoverAttempts(0);
    }
  });

  // Resolve profiles for all unique authors
  createEffect(() => {
    const msgs = allMessages();
    const authors = new Set(msgs.map((m) => m.author));
    // Read `profiles()` via `untrack` so the effect only re-runs when the
    // message list changes — not on every individual setProfiles() resolve.
    // Without this, resolving N authors would re-iterate the full list N
    // times, an O(N²) feedback loop on every channel switch.
    untrack(() => {
      const have = profiles();
      authors.forEach((addr) => {
        if (!have.has(addr)) {
          resolveProfile(addr).then((p) => {
            setProfiles((prev) => {
              const next = new Map(prev);
              next.set(addr, p);
              return next;
            });
          });
        }
      });
    });
  });

  const getProfile = (addr: string) => profiles().get(addr);

  const displayName = (addr: string) => {
    const p = getProfile(addr);
    return p?.display_name || `${addr.slice(0, 8)}...${addr.slice(-4)}`;
  };

  /** Lookup map: hex msg_id -> message object. */
  const msgById = createMemo(() => {
    const map = new Map<string, any>();
    for (const msg of allMessages()) map.set(msgIdToHex(msg.msg_id), msg);
    return map;
  });

  /** Resolve a reply reference. */
  const resolveReply = (msg: any): { author: string; content: string; msgId: string } | null => {
    if (msg.reply_to_preview?.author) {
      return {
        author: msg.reply_to_preview.author,
        content: msg.reply_to_preview.content_preview || '...',
        msgId: msgIdToHex(msg.reply_to_preview.msg_id),
      };
    }
    const replyHex = getReplyToHex(msg);
    if (!replyHex) return null;
    const original = msgById().get(replyHex);
    if (original) {
      const content = getPayloadContent(original.payload);
      return {
        author: original.author,
        content: content.length > 100 ? content.slice(0, 100) + '...' : content,
        msgId: replyHex,
      };
    }
    return { author: '...', content: '(original message not loaded)', msgId: replyHex };
  };

  // Incremental poll fallback every 15s — fetch only new messages since the latest known msg_id
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  const pollNewMessages = async () => {
    const channelId = props.channelId;
    if (!channelId) return;
    // Detached: forward paging is scroll-driven; a poll `after` the window's
    // last row would silently grow it towards the tail.
    if (detached()) return;
    const msgs = allMessages();
    if (msgs.length === 0) return;
    // Find the latest REAL message (skip optimistic ones with 'local-' ids)
    let latestMsgId: string | null = null;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const id = msgIdToHex(msgs[i].msg_id);
      if (id && !id.startsWith('local-')) { latestMsgId = id; break; }
    }
    if (!latestMsgId) return;
    const walletAtStart = walletAddress();
    try {
      const client = getClient();
      const resp = await client.getChannelMessages(channelId, 50, undefined, latestMsgId);
      // Channel-switch race guard: drop poll results if the user moved on
      // mid-fetch, otherwise we'd land them in the wrong channel's state.
      // An account switch mid-fetch must not land A's page in B's view.
      if (props.channelId !== channelId || walletAddress() !== walletAtStart) return;
      // A jump started while the poll was in flight owns `localMessages` now.
      if (jump()) return;
      // Defensive: hard-cap at 50 in case the server returns more than asked.
      const incoming = (resp.messages || []).slice(0, 50);
      if (incoming.length > 0) {
        setLocalMessages((prev) => {
          // Dedup: only add messages not already in localMessages
          const existingIds = new Set(prev.map((m) => msgIdToHex(m.msg_id)));
          const newMsgs = incoming.filter((m: any) => !existingIds.has(msgIdToHex(m.msg_id)));
          if (newMsgs.length === 0) return prev;
          const next = [...prev, ...newMsgs];
          return next.length > MAX_LOCAL_MESSAGES ? next.slice(-MAX_LOCAL_MESSAGES) : next;
        });
      }
    } catch { /* poll failure is non-critical */ }
  };
  createEffect(() => {
    if (pollTimer) clearInterval(pollTimer);
    if (props.channelId) pollTimer = setInterval(pollNewMessages, 15000);
  });
  onCleanup(() => { if (pollTimer) clearInterval(pollTimer); });

  // Auto-scroll only when new messages arrive and user is near bottom
  createEffect(() => {
    const jumping = jump() !== null; // tracked; always null in the normal flow
    if (messages.loading) return;
    const msgs = allMessages();
    const count = msgs.length;
    // A permalink jump owns the scroll position (it lands on the target, and
    // a detached window must not follow appended pages to the bottom).
    if (jumping || jumpLanding) { prevMsgCount = count; initialLoad = false; return; }
    if (count === 0 || count === prevMsgCount) { prevMsgCount = count; return; }
    const wasMore = count > prevMsgCount;
    const isFirst = initialLoad;
    prevMsgCount = count;
    initialLoad = false;
    if (!wasMore && !isFirst) return;

    if (isFirst) {
      const scrollToEnd = () => {
        if (!messagesRef) return;
        const divider = messagesRef.querySelector('.unread-divider') as HTMLElement | null;
        if (divider) {
          messagesRef.scrollTop = Math.max(0, divider.offsetTop - 8);
        } else {
          messagesRef.scrollTop = messagesRef.scrollHeight;
        }
      };
      setTimeout(() => {
        scrollToEnd();
        if (messagesRef) {
          const imgs = messagesRef.querySelectorAll('img');
          let pending = 0;
          imgs.forEach((img) => {
            if (!img.complete) {
              pending++;
              img.addEventListener('load', () => { pending--; if (pending <= 0) scrollToEnd(); }, { once: true });
              img.addEventListener('error', () => { pending--; if (pending <= 0) scrollToEnd(); }, { once: true });
            }
          });
          setTimeout(scrollToEnd, 300);
        }
      }, 0);
    } else {
      setTimeout(() => {
        if (!messagesRef) return;
        const { scrollTop, scrollHeight, clientHeight } = messagesRef;
        if (scrollHeight - scrollTop - clientHeight < SCROLL_NEAR_BOTTOM_PX) {
          messagesRef.scrollTo({ top: messagesRef.scrollHeight, behavior: 'smooth' });
        }
      }, 0);
    }
  });

  // Permalink consumer (spec 06 §6.5, plan §6.1). The route's `?msg=` is read
  // only from `route().permalink` — the SDK's `parsePermalink` result — so a
  // malformed or hostile link silently opens the channel as normal. ONE
  // `around` fetch replaces the old "paginate back up to N pages" loop.
  //
  // Keyed by (channelId, target) so leaving the channel and returning to the
  // same `?msg=` jumps again instead of silently no-oping.
  let deepLinkSatisfiedKey: string | null = null;
  const idOf = (m: any) => msgIdToHex(m.msg_id);

  /** Drop all jump state (channel switch, link removed, unmount). */
  const resetJump = () => {
    jumpToken++;
    jumpLanding = false;
    jumpBufferDropped = false;
    batch(() => {
      setJump(null);
      setJumpHasMoreAfter(false);
      setLoadingNewer(false);
      setJumpBuffer([]);
      setJumpLiveIds(new Set<string>());
      setJumpNotice(null);
    });
  };
  onCleanup(() => { jumpToken++; clearPermalinkHighlight?.(); });

  /** Scroll to the newest message (or the unread divider) — the normal first
   *  paint, for when a jump falls back to the newest page. */
  const scrollToLatest = () => {
    setTimeout(() => {
      if (!messagesRef) return;
      const divider = messagesRef.querySelector('.unread-divider') as HTMLElement | null;
      messagesRef.scrollTop = divider ? Math.max(0, divider.offsetTop - 8) : messagesRef.scrollHeight;
    }, 0);
  };

  // Flash-then-persist highlight for a permalink target (plan §6.1 step 4):
  // the usual flash plus an accent bar that stays until the user first
  // scrolls / taps / presses a key in the message list, or 10 s pass. A reply-jump keeps the plain flash.
  const PERMALINK_HIGHLIGHT_MS = 10_000;
  let clearPermalinkHighlight: (() => void) | null = null;
  const highlightPermalink = (el: HTMLElement) => {
    clearPermalinkHighlight?.();
    el.classList.add('message-highlight', 'message-permalink');
    const flash = setTimeout(() => el.classList.remove('message-highlight'), 1500);
    const container = messagesRef;
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    const clear = () => {
      clearTimeout(flash);
      clearTimeout(timer);
      el.classList.remove('message-permalink');
      for (const e of events) container?.removeEventListener(e, clear);
      if (clearPermalinkHighlight === clear) clearPermalinkHighlight = null;
    };
    const timer = setTimeout(clear, PERMALINK_HIGHLIGHT_MS);
    // Registered on the next tick so the click that opened the link does not
    // clear it immediately.
    setTimeout(() => { if (clearPermalinkHighlight === clear) for (const e of events) container?.addEventListener(e, clear, { passive: true }); }, 0);
    clearPermalinkHighlight = clear;
  };

  /** Centre the target and highlight it once rendered (no-op if it never renders). */
  const landOnTarget = (target: string, token: number) => {
    jumpLanding = true;
    // The landing IS the first paint: a newest page resolving later must not
    // run the "scroll to bottom / unread divider" first-load scroll over it.
    initialLoad = false;
    setTimeout(() => {
      jumpLanding = false;
      if (token !== jumpToken || !messagesRef) return;
      const el = messagesRef.querySelector(`[data-msg-id="${CSS.escape(target)}"]`) as HTMLElement | null;
      if (!el) return;
      el.scrollIntoView({ block: 'center' });
      highlightPermalink(el);
      // Late-loading images above the target shift it — re-centre once, unless
      // the user has already started moving (which cleared the highlight).
      setTimeout(() => {
        if (token === jumpToken && el.classList.contains('message-permalink')) el.scrollIntoView({ block: 'center' });
        // A window too short to scroll can never fire the scroll-driven pager.
        if (token === jumpToken && detached() && messagesRef
          && messagesRef.scrollHeight <= messagesRef.clientHeight + SCROLL_LOAD_OLDER_PX) void loadNewerMessages();
      }, 300);
    }, 0);
  };

  /** Fold a newest-page response (legacy node) into the view. */
  const mergeNewestPage = (rows: any[]) => {
    if (rows.length === 0) return;
    setLocalMessages((prev) => mergeWindowPage(prev, rows, 'newer', MAX_TOTAL_MESSAGES, idOf).rows);
  };

  const startJump = async (cid: number, target: string) => {
    resetJump();
    const token = jumpToken;
    const account = jumpAccountKey(walletAddress(), authStatus() === 'ready');
    // Every await below re-checks: same jump, same channel, same account.
    const stale = () => token !== jumpToken || props.channelId !== cid
      || jumpAccountKey(walletAddress(), authStatus() === 'ready') !== account;
    setJump({ channelId: cid, target, phase: 'loading' });
    let resp;
    try {
      resp = await getClient().getChannelMessages(cid, { around: target, limit: JUMP_WINDOW_LIMIT });
    } catch (e) {
      if (stale()) return;
      // Plan §9: tell "no access" apart from "channel no longer exists" via
      // the channel record (a private channel answers with its restricted
      // view, a deleted one 404s); offer Join only for a public channel.
      const status = httpStatusOf(e);
      let failure: JumpFailure = 'error';
      if (status === 403 || status === 404) {
        let record: Parameters<typeof classifyJumpFailure>[1];
        try {
          const detail = await getClient().getChannelDetail(cid);
          const ch = detail?.channel;
          record = ch && ch.channel_id === cid
            ? { found: true, isPublic: !isPrivateRangeId(cid) && ch.channel_type !== CHANNEL_TYPE_PRIVATE }
            : { found: false, status: null };
        } catch (e2) {
          record = { found: false, status: httpStatusOf(e2) };
        }
        if (stale()) return;
        failure = classifyJumpFailure(status, record);
      }
      setJump(null);
      if (failure === 'error') flashShareToast(t('permalink_load_failed'));
      else setJumpNotice(failure);
      scrollToLatest();
      return;
    }
    if (stale()) return;
    // Defensive cap, as for every other page.
    const rows = (resp.messages || []).slice(0, JUMP_WINDOW_LIMIT);
    const outcome = classifyAround({ target_found: resp.target_found, messages: rows }, target, idOf);
    if (outcome === 'found') {
      // `around` support implies the exact flags; absent → assume more and
      // let forward paging find the tail.
      const more = resp.has_more_after !== false;
      // Set before the batch: its effects flush when it ends, before
      // `landOnTarget` below runs.
      jumpLanding = true;
      initialLoad = false;
      batch(() => {
        // REPLACE the view with the window. Every other row the view held
        // (live messages, unconfirmed sends, older pages) is held back with
        // the live buffer — uncapped, `localMessages` is already bounded —
        // and restored on return to the present; nothing is dropped.
        const held = holdBackRows(localMessages(), rows, idOf);
        setHasMoreOlder(moreBefore(resp));
        if (more) {
          setLocalMessages(rows);
          setJumpBuffer(held);
          setJumpHasMoreAfter(true);
          setJump({ channelId: cid, target, phase: 'detached' });
        } else {
          // The window already reaches the live tail: nothing to detach from.
          setLocalMessages([...rows, ...held]);
          setJump(null);
        }
      });
      landOnTarget(target, token);
      return;
    }
    // Both other outcomes served the newest page instead — the normal flow
    // already shows it. Only a legacy hit folds it in, so the target is
    // rendered even if the regular fetch has not resolved yet.
    const legacyHit = outcome === 'legacy' && rows.some((m) => idOf(m) === target);
    if (legacyHit) { jumpLanding = true; initialLoad = false; }
    batch(() => {
      if (legacyHit) mergeNewestPage(rows);
      setJump(null);
    });
    if (outcome === 'not-on-node') {
      // `target_found: false` — honest, not "not found" (plan §9).
      setJumpNotice('not-on-node');
      scrollToLatest();
      return;
    }
    // Pre-0.150.0 node ignored `around`: the old behaviour — land on the
    // target if it is in the newest page, else say we could not reach it.
    if (legacyHit) {
      landOnTarget(target, token);
    } else {
      flashShareToast(t('permalink_node_outdated'));
      scrollToLatest();
    }
  };

  /** Page forward from the window's newest row; re-attach at the live tail. */
  const loadNewerMessages = async () => {
    const j = jump();
    const channelId = props.channelId;
    if (!j || !detached() || !channelId || loadingNewer() || !jumpHasMoreAfter()) return;
    const rows = localMessages();
    let newestId: string | null = null;
    for (let i = rows.length - 1; i >= 0; i--) {
      const id = idOf(rows[i]);
      if (id && !id.startsWith('local-')) { newestId = id; break; }
    }
    if (!newestId) return;
    const token = jumpToken;
    const wallet = walletAddress();
    setLoadingNewer(true);
    try {
      const resp = await getClient().getChannelMessages(channelId, { after: newestId, limit: JUMP_PAGE_LIMIT });
      if (token !== jumpToken || props.channelId !== channelId || jump() !== j || walletAddress() !== wallet) return;
      const page = (resp.messages || []).slice(0, JUMP_PAGE_LIMIT);
      const more = moreAfter(resp, page.length, JUMP_PAGE_LIMIT);
      // Keep the row at the top of the viewport in place: trimming the old
      // end of the window would otherwise yank the content upwards.
      const anchor = topVisibleRow();
      const r = mergeWindowPage(localMessages(), page, 'newer', MAX_TOTAL_MESSAGES, idOf);
      batch(() => {
        setLocalMessages(r.rows);
        if (r.trimmed) setHasMoreOlder(true);
        if (more) setJumpHasMoreAfter(true);
        else attachToTail();
      });
      if (anchor) restoreAnchor(anchor);
    } catch {
      /* keep jumpHasMoreAfter so the next scroll retries */
    } finally {
      if (token === jumpToken) setLoadingNewer(false);
    }
  };

  /** The window met the live tail: merge the held-back live messages and
   *  resume the normal (bottom-anchored) flow. */
  const attachToTail = () => {
    // The buffer shed rows past its cap: the newest page fills them back in.
    if (jumpBufferDropped) void refetchMessages();
    jumpBufferDropped = false;
    batch(() => {
      const buffered = jumpBuffer();
      if (buffered.length > 0) {
        setLocalMessages((prev) => mergeWindowPage(prev, buffered, 'newer', MAX_TOTAL_MESSAGES + buffered.length, idOf).rows);
      }
      setJumpBuffer([]);
      setJumpLiveIds(new Set<string>());
      setJumpHasMoreAfter(false);
      setJump(null);
      setNewMsgCount(0);
    });
  };

  /** "Jump to present": drop the window and reload the newest page. */
  const jumpToPresent = () => {
    const cid = props.channelId;
    if (!cid) return;
    const buffered = jumpBuffer();
    resetJump();
    clearPermalinkHighlight?.();
    batch(() => {
      setLocalMessages(buffered);
      setHasMoreOlder(true);
      setNewMsgCount(0);
    });
    // The next settle of `allMessages()` is a first paint again (bottom /
    // unread divider) — see the auto-scroll effect.
    initialLoad = true;
    prevMsgCount = 0;
    // Drop `?msg=` so a reload does not jump back (no history entry).
    deepLinkSatisfiedKey = null;
    // No debounced / tab-hide flush may persist the just-replaced view (the
    // buffer alone, before the refetch lands) as the channel's cache.
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    pendingPersist = null;
    redirectNow(`/chat/${cid}`);
    void refetchMessages();
  };

  const topVisibleRow = (): { id: string; top: number } | null => {
    if (!messagesRef) return null;
    const box = messagesRef.getBoundingClientRect();
    for (const row of messagesRef.querySelectorAll('[data-msg-id]')) {
      const rect = (row as HTMLElement).getBoundingClientRect();
      if (rect.bottom > box.top) return { id: (row as HTMLElement).dataset.msgId || '', top: rect.top };
    }
    return null;
  };
  const restoreAnchor = (a: { id: string; top: number }) => {
    requestAnimationFrame(() => {
      if (!messagesRef || !a.id) return;
      const el = messagesRef.querySelector(`[data-msg-id="${CSS.escape(a.id)}"]`) as HTMLElement | null;
      if (el) messagesRef.scrollTop += el.getBoundingClientRect().top - a.top;
    });
  };

  /** Leave a detached window without restoring it (link gone / account change). */
  const dropWindowAndRefetch = () => {
    batch(() => {
      setLocalMessages([]);
      setHasMoreOlder(true);
    });
    initialLoad = true;
    prevMsgCount = 0;
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    pendingPersist = null;
    void refetchMessages();
  };

  // The account the current jump / notice was made for (`jumpAccountKey`).
  let jumpAccount: string | null = null;

  createEffect(() => {
    const channelAtEntry = props.channelId;
    const p = route().permalink;
    const target = p && p.kind === 'chat' && p.channelId === channelAtEntry ? p.msgId : null;
    // Tracked: an account change (incl. the session being restored after first
    // render: no wallet → wallet, auth → ready) RE-ARMS the jump — the old
    // window / in-flight request / notice was for the previous identity (a
    // pre-auth `around` on a private channel can 403), so it is dropped and
    // the link is jumped to again as the current account. A switch between two
    // different wallets is redirected away by App.tsx before this matters.
    const account = jumpAccountKey(walletAddress(), authStatus() === 'ready');
    untrack(() => {
      const j = jump();
      const accountChanged = jumpAccount !== null && jumpAccount !== account;
      if (accountChanged && !j) setJumpNotice(null);
      // A jump belongs to one channel + target + account; leaving any ends it
      // (the channel switch / plain `#/chat/<id>` navigation reloads normally).
      if (j && (j.channelId !== channelAtEntry || j.target !== target || accountChanged)) {
        const wasDetached = j.phase === 'detached' && j.channelId === channelAtEntry;
        resetJump();
        // Same channel, link dropped (e.g. the channel re-selected in the
        // sidebar) or replaced by another permalink: back to the present
        // first, so the old window never mixes with the newest page.
        if (wasDetached) dropWindowAndRefetch();
      }
      if (!target) {
        deepLinkSatisfiedKey = null;
        setDeepLinkPinnedId(null);
        setJumpNotice(null);
        return;
      }
      const key = `${account}:${channelAtEntry}:${target}`;
      if (deepLinkSatisfiedKey === key) return;
      deepLinkSatisfiedKey = key;
      // Exempt the target from the via_button feed filter — a shared link to
      // a button press must still render (see `visibleMessages` above). Kept
      // set after landing so the row does not vanish mid-scroll.
      setDeepLinkPinnedId(target);
      jumpAccount = account;
      void startJump(channelAtEntry!, target);
    });
  });

  // Upload a picked/pasted file and append it as a pending attachment. On an
  // encrypted channel the bytes are encrypted before upload (descriptor + local
  // preview URL); else it's a plaintext upload. Used by the paste + picker paths.
  const attachFile = async (file: File) => {
    try {
      if (isEncrypted()) {
        const descriptor = await uploadEncryptedFile(file);
        setAttachments((p) => [...p, {
          cid: descriptor.cid, mime_type: descriptor.mime, size_bytes: descriptor.size,
          filename: descriptor.name, descriptor, previewUrl: URL.createObjectURL(file),
        }]);
      } else {
        const result = await getClient().uploadMedia(file, file.name);
        setAttachments((p) => [...p, {
          cid: result.cid, mime_type: file.type || 'application/octet-stream',
          size_bytes: result.size || file.size, filename: file.name, thumbnail_cid: result.thumbnail_cid,
        }]);
      }
    } catch (e) {
      setSendError(uploadErrorText(e));
      setTimeout(() => setSendError(null), 6000);
    }
  };

  /**
   * Capture the sending account; the returned getter re-checks it (wallet,
   * scope, signer) and returns the CURRENT client. Never post through a client
   * captured before an await: after a switch it signs as another account.
   */
  const captureSendClient = () => {
    const me = walletAddress();
    const signer = getSigner();
    return () => {
      if (!stillSameAccount(me, walletAddress(), getWalletScope()) || getSigner() !== signer) {
        throw new Error(t('chat_send_account_changed'));
      }
      return getClient();
    };
  };

  const handleSend = async () => {
    // Route to edit handler when in edit mode
    if (editingMsg()) { await handleEdit(); return; }

    const text = messageInput().trim();
    const atts = attachments();
    if ((!text && atts.length === 0) || !props.channelId) return;
    if (!getSigner() || !walletAddress()) { navigate('/wallet'); return; }
    // `isPrivate()` reads false until the record resolves, so `canEstablishKey()`
    // and `encFloor()` below would be computed for a PUBLIC channel — a regular
    // member of a private channel could seed an epoch key, below the rotation
    // floor. Refuse until the record is in; the text stays in the composer.
    // (Restricted summaries are allowed through: the type is known there and
    // the node itself rejects a non-member's post.)
    if (!channelRecordUsable({ allowRestricted: true })) {
      flashShareToast(t('chat_channel_info_loading'));
      return;
    }

    setSending(true);
    setSendError(null);
    try {
      // The account is captured NOW; the client is re-read (and the account
      // re-checked) only when posting, after the encryption awaits (audit N2).
      const sendClient = captureSendClient();
      const options: any = {};
      if (replyTo()) options.replyTo = replyTo()!.msgId;
      if (atts.length > 0) options.attachments = atts;
      // Merge mentions from two sources:
      //  1. raw @klv1... addresses present in the text (paste / power user)
      //  2. addresses chosen via the @-mention popover (display name resolved)
      const raw = text.match(/@(klv1[a-z0-9]{58})/g) ?? [];
      const merged = new Set([...pendingMentions(), ...raw.map((m) => m.slice(1))]);
      if (merged.size > 0) {
        options.mentions = Array.from(merged);
      }
      if (isEncrypted()) {
        // Encrypt the text under the channel epoch key. `'waiting'` means the key
        // isn't available yet (a non-mod member of a PRIVATE channel before a mod has
        // seeded/covered it). P5: file bytes were already encrypted on pick — the
        // per-file descriptors ride INSIDE the content via `media` (NOT plaintext
        // `attachments`). canEstablishKey(): any member may seed a PUBLIC channel.
        const media = atts.map((a) => a.descriptor).filter((d): d is NonNullable<typeof d> => !!d);
        const built = await buildEncryptedChannelMsg(props.channelId, canEstablishKey(), text, {
          replyTo: options.replyTo, mentions: options.mentions, media,
        }, encFloor(), privateHint());
        if (typeof built === 'string') {
          // 'rekeying': a key epoch is being established and becomes usable once
          // FINAL (~2 min after a rotation) — the banner below shows the state.
          setSendError(t(channelKeyWaitMessage(built)));
          setTimeout(() => setSendError(null), 6000);
          setSending(false);
          return; // keep the text so the user can retry once the key arrives
        }
        await sendClient().sendMessageEnvelope(built);
      } else {
        await sendClient().sendMessage(props.channelId, text, options);
      }

      // Optimistic: add message locally for instant display.
      // Build a real msgpack payload (matching the wire format the L2 node
      // echoes back) so attachments/mentions/reply_to render in the
      // bubble immediately — a plain string payload would make
      // `getPayloadAttachments` return [], hiding any image/video the
      // user just attached until the WebSocket update arrived.
      const addr = walletAddress() || '';
      const enc = isEncrypted();
      // On an encrypted channel the wire attachments are opaque ciphertext, so the
      // optimistic bubble renders the descriptors (`_media`) via the decrypt path,
      // NOT plaintext `attachments`.
      const optimisticPayload = buildOptimisticChatPayload({
        content: text,
        attachments: enc ? undefined : atts,
        mentions: options.mentions,
        replyTo: replyTo()?.msgId ?? null,
      });
      const optMedia = enc
        ? atts.map((a) => a.descriptor).filter((d): d is MediaDescriptor => !!d)
        : undefined;
      // Sending from a jump window: return to the present first, so the
      // optimistic bubble lands at the live tail, not under old history.
      if (detached()) jumpToPresent();
      setLocalMessages((prev) => [...prev, {
        msg_id: `local-${Date.now()}`,
        author: addr,
        timestamp: Date.now(),
        payload: optimisticPayload,
        _optimistic: true,
        ...(optMedia && optMedia.length > 0 ? { _media: optMedia } : {}),
      }]);

      // Composer previews are local object URLs of the original files — revoke them
      // now that the message is sent (the rendered bubble decrypts from IPFS).
      for (const a of atts) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);

      setMessageInput('');
      setReplyTo(null);
      setShowEmoji(false);
      setAttachments([]);
      setPendingMentions([]);
    } catch (err: any) {
      console.error('sendMessage failed:', err);
      const msg = err?.message || String(err);
      setSendError(msg);
      // Auto-clear error after 6 seconds
      setTimeout(() => setSendError(null), 6000);
    } finally {
      setSending(false);
      // Focus after sending is cleared (textarea is no longer disabled)
      setTimeout(() => inputRef()?.focus(), 0);
    }
  };

  /**
   * Sends a button press (protocol §3.3): an ordinary signed message whose
   * content is the literal `command`, replying to `origin` and flagged
   * `via_button`. Branches on encryption exactly like `handleSend` above —
   * spec §6.1.3: "Private and encrypted channels. Buttons work there
   * unchanged" — only `content` is ever sealed, so a press needs the
   * channel's epoch key the same way a typed message does. Passed to
   * `MessageButtons` as `onPress`; it has no channel-crypto access itself.
   */
  const pressButton = async (
    origin: { channelId: number; msgId: string; author: string },
    command: string,
  ) => {
    const sendClient = captureSendClient();
    // Same reason as handleSend: canEstablishKey()/encFloor() are wrong until
    // the channel record resolves. Also refuse a press whose origin is not the
    // channel on screen: the encryption/key decisions below are computed from
    // THIS channel's record (parity with desktop).
    if (!channelRecordUsable({ allowRestricted: true }) || origin.channelId !== props.channelId) {
      throw new Error(t('chat_channel_info_loading'));
    }
    if (isEncrypted()) {
      const built = await buildEncryptedChannelMsg(origin.channelId, canEstablishKey(), command, {
        replyTo: origin.msgId, mentions: [origin.author], viaButton: true,
      }, encFloor(), privateHint());
      if (typeof built === 'string') throw new Error(t(channelKeyWaitMessage(built)));
      await sendClient().sendMessageEnvelope(built);
      return;
    }
    await sendClient().pressButton(origin, command);
  };

  /** Everyone who has the channel key is gone: replace it, only after the user confirmed. */
  const handleCreateNewKey = async () => {
    const cid = props.channelId;
    const me = walletAddress();
    if (cid == null || !me || !channelRecordUsable()) return;
    if (!window.confirm(t('channel_key_create_new_confirm'))) return;
    const started = await createNewChannelKey(cid, privateHint(), me);
    if (!started && props.channelId === cid) {
      setSendError(t('channel_key_issue_node'));
      setTimeout(() => setSendError(null), 6000);
    }
  };

  const handleReply = (msg: any) => {
    const content = displayContent(msg);
    const preview = content.length > 80 ? content.slice(0, 80) + '...' : content;
    setReplyTo({ msgId: msgIdToHex(msg.msg_id), author: msg.author, preview });
    inputRef()?.focus();
  };

  const insertEmoji = (emoji: string) => {
    const el = inputRef();
    if (!el) return;
    const start = el.selectionStart ?? messageInput().length;
    const end = el.selectionEnd ?? start;
    const current = messageInput();
    setMessageInput(current.slice(0, start) + emoji + current.slice(end));
    // Restore cursor after emoji
    setTimeout(() => {
      el.focus();
      const pos = start + emoji.length;
      el.setSelectionRange(pos, pos);
    }, 0);
  };

  const scrollToMessage = (msgId: string) => {
    const el = document.querySelector(`[data-msg-id="${CSS.escape(msgId)}"]`) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.add('message-highlight');
      setTimeout(() => el.classList.remove('message-highlight'), 1500);
    }
  };

  const cancelReply = () => setReplyTo(null);

  // An optimistic message still carries a `local-<ts>` placeholder id (its real
  // 32-byte msg_id hasn't echoed back yet). Editing/deleting/reacting to it would
  // hex-decode "local-…" → "Invalid hex string", and the failed edit could drop
  // the message from the view (data loss). Block these actions until it confirms.
  const isPending = (msg: any) => String(msg?.msg_id ?? '').startsWith('local-');

  const canEdit = (msg: any) =>
    isRegistered() &&
    msg.author === walletAddress() &&
    !msg.deleted &&
    !isPending(msg) &&
    // Encrypted-channel message edits are a later phase (they'd re-encrypt like DM
    // edits); until then, editing is disabled on ANY encrypted channel — private OR
    // public-encrypted (P4) — to avoid sending the new text as plaintext. Was
    // `!isPrivate()`, which only checked channel TYPE and both missed public-
    // encrypted channels entirely and shared isPrivate()'s fail-open-while-loading
    // gap; `isEncrypted()` is the fail-closed, already-correct check (2026-08-02).
    !isEncrypted() &&
    (Date.now() - normalizeTs(msg.timestamp)) < EDIT_WINDOW_MS;

  const canDelete = (msg: any) =>
    isRegistered() && msg.author === walletAddress() && !msg.deleted && !isPending(msg);

  const startEdit = (msg: any) => {
    if (isPending(msg)) return; // unconfirmed message has no real msg_id to edit yet
    setEditingMsg({ msgId: msgIdToHex(msg.msg_id), content: getPayloadContent(msg.payload) });
    setMessageInput(getPayloadContent(msg.payload));
    inputRef()?.focus();
  };

  const cancelEdit = () => {
    setEditingMsg(null);
    setMessageInput('');
  };

  const handleEdit = async () => {
    const edit = editingMsg();
    const newContent = messageInput().trim();
    if (!edit || !newContent || !props.channelId) return;
    // Edits are sent as plaintext and only allowed on non-encrypted channels
    // (canEdit); never send one while the record that decided that is unknown.
    if (!channelRecordUsable({ allowRestricted: true })) {
      flashShareToast(t('chat_channel_info_loading'));
      return;
    }
    // The channel turned out to be encrypted after the edit started (canEdit
    // hides Edit there). Plaintext edits are not supported on encrypted
    // channels, so leave edit mode without sending rather than claim the
    // record is still loading. The typed text stays in the composer (only the
    // edit target is dropped) so nothing the user wrote is lost. No dedicated
    // i18n string exists; the Edit action simply disappears, as it does
    // everywhere else on such channels.
    if (isEncrypted()) {
      setEditingMsg(null);
      return;
    }
    setSending(true);
    setSendError(null);
    try {
      const client = getClient();
      await client.editMessage(props.channelId, edit.msgId, newContent);
      // Optimistic update — add/update in localMessages so it wins in dedup.
      // Rewrite content INSIDE the existing msgpack payload (instead of
      // replacing with a plain string) so attachments / mentions /
      // reply_to survive visually until the server echo arrives.
      setLocalMessages((prev) => {
        const computeNextPayload = (orig: any): Uint8Array | string => {
          const rewritten = rewriteContentInPayload(orig?.payload, newContent);
          if (rewritten) return rewritten;
          // Pure optimistic-only (no msgpack to preserve) → string is fine,
          // it round-trips through getPayloadContent.
          return newContent;
        };
        const exists = prev.some((m) => msgIdToHex(m.msg_id) === edit.msgId);
        if (exists) {
          return prev.map((m) =>
            msgIdToHex(m.msg_id) === edit.msgId
              ? { ...m, payload: computeNextPayload(m), edited: true, last_edited_at: Date.now() }
              : m,
          );
        }
        const original = allMessages().find((m) => msgIdToHex(m.msg_id) === edit.msgId);
        if (!original) return prev;
        return [
          ...prev,
          {
            ...original,
            payload: computeNextPayload(original),
            edited: true,
            last_edited_at: Date.now(),
          },
        ];
      });
      setEditingMsg(null);
      setMessageInput('');
    } catch (err: any) {
      // Surface the failure in the existing send-error banner so the user
      // gets feedback instead of a silent no-op. Previously this only
      // logged to console.warn, which is why edit failures in Modern
      // (where the only edit affordance is the right-click menu) felt
      // like the click did nothing at all.
      console.error('editMessage failed:', err);
      setSendError(err?.message || 'Edit failed');
      setTimeout(() => setSendError(null), 6000);
    } finally { setSending(false); }
  };

  const handleDelete = async (msg: any) => {
    if (!props.channelId) return;
    if (isPending(msg)) return; // can't delete an unconfirmed (local-) message
    if (!window.confirm(t('chat_delete_confirm'))) return;
    try {
      const client = getClient();
      await client.deleteMessage(props.channelId, msgIdToHex(msg.msg_id));
      // Optimistic update — add/update in localMessages so it wins in dedup
      setLocalMessages((prev) => {
        const id = msgIdToHex(msg.msg_id);
        const exists = prev.some((m) => msgIdToHex(m.msg_id) === id);
        if (exists) return prev.map((m) => msgIdToHex(m.msg_id) === id ? { ...m, deleted: true } : m);
        return [...prev, { ...msg, deleted: true }];
      });
    } catch (e) {
      console.warn('Delete message failed:', e);
    }
  };

  // Track own reactions for highlighting
  const [ownReactions, setOwnReactions] = createSignal<Map<string, Set<string>>>(new Map());
  const hasOwnReaction = (msgId: string, emoji: string): boolean => {
    return ownReactions().get(msgId)?.has(emoji) ?? false;
  };

  const handleReact = async (msg: any, emoji: string) => {
    if (!props.channelId || !walletAddress()) return;
    if (isPending(msg)) return; // can't react to an unconfirmed (local-) message
    try {
      const client = getClient();
      await client.reactToMessage(props.channelId, msgIdToHex(msg.msg_id), emoji);
      // Optimistic update — increment reaction count locally
      const id = msgIdToHex(msg.msg_id);
      const updateReactions = (m: any) => {
        const reactions = { ...(m.reactions || {}) };
        reactions[emoji] = (reactions[emoji] || 0) + 1;
        return { ...m, reactions };
      };
      setLocalMessages((prev) => {
        const exists = prev.some((m) => msgIdToHex(m.msg_id) === id);
        if (exists) return prev.map((m) => msgIdToHex(m.msg_id) === id ? updateReactions(m) : m);
        return [...prev, updateReactions(msg)];
      });
      // Track own reaction for badge highlighting
      setOwnReactions((prev) => {
        const next = new Map(prev);
        const set = new Set(next.get(id) || []);
        set.add(emoji);
        next.set(id, set);
        return next;
      });
    } catch (e) {
      console.warn('React to message failed:', e);
    }
  };

  return (
    <div class="chat-view">
      <Show
        when={props.channelId}
        fallback={<div class="chat-empty"><p>{t('chat_no_channel')}</p></div>}
      >
        {/* Channel header bar */}
        <Show when={isModernStyle()} fallback={
          <div class="channel-bar">
            <Show when={pinnedMessages() && pinnedMessages()!.length > 0}>
              <span class="pinned-info">
                <span class="pinned-icon">📌</span>
                <span class="pinned-count">{pinnedMessages()!.length} {t('channel_pins')}</span>
              </span>
            </Show>
            <button class="channel-settings-btn" onClick={() => navigate(`/chat/${props.channelId}/settings`)} title={t('channel_settings')}>⚙</button>
          </div>
        }>
          <div class="channel-bar">
            <button class="channel-back-btn content-back-btn" onClick={() => showMobileList()}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><polyline points="12 19 5 12 12 5"/></svg>
            </button>
            <div class="channel-bar-info" onClick={() => navigate(`/chat/${props.channelId}/settings`)}>
              <div class="channel-bar-avatar">
                <Show
                  when={channelInfo()?.channel?.logo_cid}
                  fallback={<span>{(channelInfo()?.channel?.display_name || 'C').slice(0, 1).toUpperCase()}</span>}
                >
                  <img class="channel-bar-avatar-img" src={getClient().getMediaUrl(channelInfo()!.channel!.logo_cid!)} alt="" />
                </Show>
              </div>
              <div class="channel-bar-text">
                <div class="channel-bar-title">{channelInfo()?.channel?.display_name || channelInfo()?.channel?.slug || `Channel #${props.channelId}`}</div>
                <div class="channel-bar-meta">
                  <span class="channel-bar-members">{t('chat_member_count', { count: channelInfo()?.member_count || '?' })}</span>
                  <Show when={isEncrypted()}>
                    <span class="channel-bar-encrypted" title={isPrivate() ? t('channel_encrypted_private') : t('channel_encrypted_public')}>
                      🔒 {isPrivate() ? t('channel_encrypted_private') : t('channel_encrypted_public')}
                    </span>
                  </Show>
                </div>
              </div>
            </div>
            <div class="channel-bar-actions">
              <button class="channel-action-btn" title={t('nav_search')}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg></button>
              <button class="channel-action-btn" onClick={() => navigate(`/chat/${props.channelId}/settings`)} title={t('channel_settings')}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="5" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="12" cy="19" r="1.5"/></svg>
              </button>
            </div>
          </div>
        </Show>

        <div class="chat-messages-wrap" style="position:relative; flex:1; display:flex; flex-direction:column; overflow:hidden">
          <Show when={floatingDate()}>
            <div class="chat-date-float">
              <span class="date-separator-label">{floatingDate()}</span>
            </div>
          </Show>
        <div class="chat-messages" ref={messagesRef} onScroll={handleScroll}>
          <Show
            // Stay "shown" (rendering nothing, which is fine — the effect
            // above drives recovery without needing a scroll event) only
            // while recovery is actually still possible: there's more older
            // history to fetch AND we haven't exhausted the attempt cap.
            // `hasMoreOlder() === false` means every message in this channel
            // is already loaded and they're all suppressed presses — no
            // further fetch will ever change that, so this must fall through
            // to the empty-state text instead of looping the condition true
            // forever (`strandedRecoverAttempts` only increments inside the
            // `hasMoreOlder()` branch of the effect above, so without this
            // check it would stay under the cap, and thus "shown", forever).
            when={visibleMessages().length > 0
              || (allMessages().length > 0 && hasMoreOlder() && strandedRecoverAttempts() < MAX_STRANDED_RECOVER)}
            fallback={<div class="chat-empty"><p>{t('chat_no_messages')}</p></div>}
          >
            <For each={visibleMessages()}>
              {(msg, index) => {
                const msgs = visibleMessages();
                const prevMsg = index() > 0 ? msgs[index() - 1] : null;
                const currentDate = getDateLabel(msg.timestamp);
                const prevDate = prevMsg ? getDateLabel(prevMsg.timestamp) : null;
                const showDateSep = currentDate !== prevDate;
                const reply = resolveReply(msg);
                const prof = () => getProfile(msg.author);
                const isOwn = msg.author === walletAddress();
                const isContinuation = !showDateSep && !reply && prevMsg
                  && prevMsg.author === msg.author
                  && !prevMsg.deleted && !msg.deleted
                  && (Math.abs(normalizeTs(msg.timestamp) - normalizeTs(prevMsg.timestamp)) < GROUP_WINDOW_MS);

                const readTs = lastReadTs();
                const msgTs = normalizeTs(msg.timestamp);
                const prevMsgTs = prevMsg ? normalizeTs(prevMsg.timestamp) : 0;
                const showUnreadDivider = readTs !== null && msgTs > readTs && (prevMsgTs <= readTs || !prevMsg) && !isOwn;
                const msgHex = msgIdToHex(msg.msg_id);
                // Highlight bubbles where the viewer (wallet address) is @-mentioned
                // — but skip own messages so self-mentions don't light up.
                const viewerAddr = walletAddress();
                const mentionedHere = !isOwn && !msg.deleted && !msg.muted && !!viewerAddr
                  && getPayloadMentions(msg.payload).includes(viewerAddr);

                return (
                  <>
                    <Show when={showUnreadDivider}>
                      <div class="unread-divider"><span class="unread-divider-label">{t('chat_new_messages')}</span></div>
                    </Show>
                    <Show when={showDateSep}>
                      <div class="date-separator"><span class="date-separator-label">{currentDate}</span></div>
                    </Show>
                    <Show when={isModernStyle()} fallback={
                      /* ---------- CLASSIC / OTHER STYLES ---------- */
                      <div
                        class={`message ${isOwn ? 'own' : ''} ${msg.deleted ? 'deleted' : ''} ${msg.muted ? 'muted' : ''} ${isContinuation ? 'continuation' : ''} ${mentionedHere ? 'mentioned' : ''}`}
                        data-msg-id={msgHex}
                        title={mentionedHere ? t('chat_mention_you') : undefined}
                        onContextMenu={(e) => { e.preventDefault(); openUserMenu(e.clientX, e.clientY, msg.author, msgHex); }}
                        onTouchStart={(e) => handleTouchStart(e, msg)} onTouchEnd={cancelLongPress} onTouchMove={cancelLongPress}
                      >
                        <Show when={reply && !msg.deleted}>
                          <div class="reply-preview" onClick={() => scrollToMessage(reply!.msgId)}>
                            <span class="reply-preview-author">{displayName(reply!.author)}</span>
                            <span class="reply-preview-text">{reply!.content}</span>
                          </div>
                        </Show>
                        <Show when={!isContinuation}>
                          <div class="message-header">
                            <Show when={prof()?.avatar_cid} fallback={
                              <span class="msg-avatar-placeholder">{(prof()?.display_name || msg.author).slice(0, 2).toUpperCase()}</span>
                            }>
                              <img class="msg-avatar" src={avatarUrl(prof()!.avatar_cid!)} alt="" />
                            </Show>
                            <span class="message-author" onClick={() => navigate(`/user/${msg.author}`)}>{displayName(msg.author)}</span>
                            <Show when={prof()?.verified}><span class="msg-verified">✓</span></Show>
                            {/* Beside the verified badge, never merged with it:
                                verified is paid + on-chain, bot is free and
                                self-declared. Shown for every bot, verified or
                                not — an unverified bot is the one most worth
                                labelling. */}
                            <BotBadge isBot={prof()?.is_bot} />
                            <span class="message-time">{formatMessageTime(msg.timestamp)}<Show when={msg.edited}><span class="edited-indicator"> ({t('message_edited')})</span></Show></span>
                          </div>
                        </Show>
                        <Show when={!msg.deleted} fallback={<div class="message-body message-deleted-text">{t('message_deleted')}</div>}>
                          <Show when={!msg.muted || expandedMuted().has(msgHex)} fallback={
                            <div class="message-body message-muted-text" onClick={() => setExpandedMuted(prev => { const next = new Set(prev); next.add(msgHex); return next; })}>{t('message_muted_show')}</div>
                          }>
                            <div class="message-body"><FormattedText content={displayContent(msg)} attachments={msgAttachments(msg)} /><EncryptedAttachments media={msgMedia(msg)} /></div>
                          </Show>
                        </Show>
                        <Show when={!msg.deleted && (!msg.muted || expandedMuted().has(msgHex))}>
                          <Show when={canPostHere()}>
                            <MessageButtons rows={msgButtons(msg)} channelId={props.channelId!} msgId={msgHex} author={msg.author} onPress={pressButton} />
                          </Show>
                        </Show>
                        <Show when={walletAddress() && !msg.deleted}>
                          <div class="msg-react-hover">
                            {['👍', '👎', '❤️', '🔥', '😂', '😮'].map((emoji) => (
                              <button class="react-hover-btn" onClick={() => handleReact(msg, emoji)}>{emoji}</button>
                            ))}
                          </div>
                        </Show>
                        <Show when={msg.reactions && Object.keys(msg.reactions).length > 0}>
                          <div class="message-reactions">
                            {Object.entries(msg.reactions as Record<string, number>).map(([emoji, count]) => (
                              <span class="reaction-badge">{emoji} {count}</span>
                            ))}
                          </div>
                        </Show>
                      </div>
                    }>
                      {/* ---------- MODERN STYLE ---------- */}
                      <div
                        class={`message-row ${isOwn ? 'own' : ''} ${msg.deleted ? 'deleted' : ''} ${msg.muted ? 'muted' : ''} ${isContinuation ? 'continuation' : ''}`}
                        data-msg-id={msgHex}
                        onContextMenu={(e) => { e.preventDefault(); openUserMenu(e.clientX, e.clientY, msg.author, msgHex); }}
                        onTouchStart={(e) => handleTouchStart(e, msg)} onTouchEnd={cancelLongPress} onTouchMove={cancelLongPress}
                      >
                        <Show when={!isOwn}>
                          <div class="message-avatar-col">
                            <Show when={!isContinuation}>
                              <Show when={prof()?.avatar_cid} fallback={
                                <div class="msg-avatar-placeholder" onClick={() => navigate(`/user/${msg.author}`)}>{(prof()?.display_name || msg.author).slice(0, 2).toUpperCase()}</div>
                              }>
                                <img class="msg-avatar" src={avatarUrl(prof()!.avatar_cid!)} alt="" onClick={() => navigate(`/user/${msg.author}`)} />
                              </Show>
                            </Show>
                          </div>
                        </Show>
                        <div
                          class={`message-bubble ${isOwn ? 'own' : ''} ${msg.deleted ? 'deleted' : ''} ${mentionedHere ? 'mentioned' : ''}`}
                          title={mentionedHere ? t('chat_mention_you') : undefined}
                        >
                          <Show when={reply && !msg.deleted}>
                            <div class="reply-preview" onClick={() => scrollToMessage(reply!.msgId)}>
                              <span class="reply-preview-author">{displayName(reply!.author)}</span>
                              <span class="reply-preview-text">{reply!.content}</span>
                            </div>
                          </Show>
                          <Show when={!isContinuation && !isOwn}>
                            <div class="message-header">
                              <span class="message-author" onClick={() => navigate(`/user/${msg.author}`)}>{displayName(msg.author)}</span>
                              <Show when={prof()?.verified}><span class="msg-verified">✓</span></Show>
                            {/* Beside the verified badge, never merged with it:
                                verified is paid + on-chain, bot is free and
                                self-declared. Shown for every bot, verified or
                                not — an unverified bot is the one most worth
                                labelling. */}
                            <BotBadge isBot={prof()?.is_bot} />
                            </div>
                          </Show>
                          <Show when={!msg.deleted} fallback={<div class="message-body message-deleted-text">{t('message_deleted')}</div>}>
                            <Show when={!msg.muted || expandedMuted().has(msgHex)} fallback={
                              <div class="message-body message-muted-text" onClick={() => setExpandedMuted(prev => { const next = new Set(prev); next.add(msgHex); return next; })}>{t('message_muted_show')}</div>
                            }>
                              <div class="message-body">
                                <FormattedText content={displayContent(msg)} attachments={msgAttachments(msg)} />
                                <EncryptedAttachments media={msgMedia(msg)} />
                                <span class="message-meta-inline">
                                  <Show when={msg.edited}><span class="edited-indicator">{t('message_edited')}</span></Show>
                                  <span class="message-time">{formatMessageTime(msg.timestamp)}</span>
                                </span>
                              </div>
                            </Show>
                          </Show>
                          <Show when={!msg.deleted && (!msg.muted || expandedMuted().has(msgHex))}>
                            <Show when={canPostHere()}>
                              <MessageButtons rows={msgButtons(msg)} channelId={props.channelId!} msgId={msgHex} author={msg.author} onPress={pressButton} />
                            </Show>
                          </Show>
                          <Show when={msg.reactions && Object.keys(msg.reactions).length > 0}>
                            <div class="message-reactions">
                              {Object.entries(msg.reactions as Record<string, number>).map(([emoji, count]) => (
                                <button class={`reaction-badge ${hasOwnReaction(msgHex, emoji) ? 'reaction-own' : ''}`}
                                  onClick={() => walletAddress() && handleReact(msg, emoji)} disabled={!walletAddress()}>
                                  <span class="reaction-emoji">{emoji}</span><span class="reaction-count">{count}</span>
                                </button>
                              ))}
                            </div>
                          </Show>
                        </div>
                      </div>
                    </Show>
                  </>
                );
              }}
            </For>
          </Show>
        </div>

        {/* Send error banner */}
        <Show when={sendError()}>
          <div class="send-error-banner" onClick={() => setSendError(null)}>
            {sendError()}
          </div>
        </Show>

        {/* Channel key state (node-arbitrated epochs): "re-keying…" while this
            account establishes/adopts an epoch, else the last key problem. */}
        <Show when={keyRekeying()}>
          <div class="broadcast-banner" role="status" aria-live="polite">
            <span class="broadcast-banner-icon" aria-hidden="true">🔒</span>
            <span class="broadcast-banner-text">{t('channel_rekeying')}</span>
          </div>
        </Show>
        <Show when={!keyRekeying() && keyIssueText()}>
          <div class="broadcast-banner" role="status" aria-live="polite">
            <span class="broadcast-banner-icon" aria-hidden="true">⚠️</span>
            <span class="broadcast-banner-text">{keyIssueText()}</span>
            <Show when={channelKeyIssue(props.channelId!) === 'elsewhere' && canPostHere()}>
              <button class="broadcast-banner-btn" onClick={() => void handleCreateNewKey()}>
                {t('channel_key_create_new')}
              </button>
            </Show>
          </div>
        </Show>
        {/* Devices that can't take the channel key until they update (protocol §8.1.6). */}
        <Show when={props.channelId != null && isEncrypted() && channelDevicesNeedingUpdate(props.channelId).members > 0}>
          <div class="broadcast-banner" role="status">
            <span class="broadcast-banner-icon" aria-hidden="true">⚠️</span>
            <span class="broadcast-banner-text">{t('channel_member_devices_need_update', { count: channelDevicesNeedingUpdate(props.channelId!).members })}</span>
          </div>
        </Show>
        <Show when={props.channelId != null && isEncrypted() && channelDevicesNeedingUpdate(props.channelId).mine > 0}>
          <div class="broadcast-banner" role="status">
            <span class="broadcast-banner-icon" aria-hidden="true">⚠️</span>
            <span class="broadcast-banner-text">{t('channel_own_devices_need_update', { count: channelDevicesNeedingUpdate(props.channelId!).mine })}</span>
          </div>
        </Show>

        {/* Broadcast (read-only) channel banner — shown to non-creator/non-mod
            members when channel_type is ReadPublic. Replaces the composer
            stack. Reactions on existing messages remain functional. */}
        <Show when={!canPostHere() && isBroadcastChannel()}>
          <div class="broadcast-banner" role="status" aria-live="polite">
            <span class="broadcast-banner-icon" aria-hidden="true">📢</span>
            <span class="broadcast-banner-text">{t('chat_broadcast_only')}</span>
          </div>
        </Show>

        {/* Edit mode indicator */}
        <Show when={canPostHere() && editingMsg()}>
          <div class="edit-indicator">
            <span class="edit-indicator-label">✏ {t('chat_edit_mode')}</span>
            <button class="edit-cancel" onClick={cancelEdit}>{t('chat_edit_cancel')}</button>
          </div>
        </Show>

        {/* Reply indicator */}
        <Show when={canPostHere() && replyTo() && !editingMsg()}>
          <div class="reply-indicator">
            <div class="reply-indicator-content">
              <span class="reply-indicator-author">{displayName(replyTo()!.author)}</span>
              <span class="reply-indicator-text">{replyTo()!.preview}</span>
            </div>
            <button class="reply-cancel" onClick={cancelReply}>✕</button>
          </div>
        </Show>

        {/* Media attachments */}
        <Show when={canPostHere() && walletAddress() && !editingMsg()}>
          <div class="chat-media-bar">
            <MediaUpload
              attachments={attachments()}
              encrypted={isEncrypted()}
              onAttach={(a) => setAttachments((prev) => [...prev, a])}
              onRemove={(i) => setAttachments((prev) => {
                const a = prev[i];
                if (a?.previewUrl) URL.revokeObjectURL(a.previewUrl);
                return prev.filter((_, idx) => idx !== i);
              })}
              disabled={sending() || !channelInfoResolved()}
            />
          </div>
        </Show>
          <Show when={showScrollBtn() && !detached()}>
            <button class="scroll-to-bottom-btn" onClick={() => { scrollToBottom(); setNewMsgCount(0); setShowScrollBtn(false); }}>
              <Show when={newMsgCount() > 0}><span class="scroll-badge">{newMsgCount()}</span></Show>
              <span class="scroll-arrow">↓</span>
            </button>
          </Show>
          {/* Permalink jump (spec 06 §6.5): the single `around` fetch in flight. */}
          <Show when={jump()?.phase === 'loading' && jump()?.channelId === props.channelId}>
            <div class="jump-loading" role="status">
              <span class="jump-loading-text">{t('permalink_jumping')}</span>
            </div>
          </Show>
          {/* Detached from the live tail: way back + count of held-back live messages. */}
          <Show when={detached()}>
            <div class="jump-banner" role="status">
              <span class="jump-banner-text">{t('permalink_viewing_older')}</span>
              <button class="jump-banner-btn" onClick={jumpToPresent}>
                {jumpNewCount() > 0
                  ? t('permalink_jump_present_new', { count: jumpNewCount() })
                  : t('permalink_jump_present')} ↓
              </button>
            </div>
          </Show>
          {/* Why the jump could not land (plan §9). `not-on-node`: offer the
              node picker (a switch reloads and the link is retried there). */}
          <Show when={jumpNotice()}>
            <div class="jump-notice" role="status">
              <span class="jump-notice-text">{t({
                'not-on-node': 'permalink_not_on_node',
                'no-access': 'permalink_no_access',
                'no-access-joinable': 'permalink_no_access',
                'channel-gone': 'permalink_channel_gone',
              }[jumpNotice()!])}</span>
              <Show when={jumpNotice() === 'not-on-node'}>
                <span class="jump-notice-try">{t('permalink_try_other_node')}</span>
                <NodeSelector />
              </Show>
              <Show when={jumpNotice() === 'no-access-joinable' && props.channelId}>
                <button class="jump-banner-btn" onClick={() => navigate(`/join/${props.channelId}`)}>{t('permalink_join_channel')}</button>
              </Show>
              <button class="jump-notice-close" onClick={() => setJumpNotice(null)} aria-label={t('media_close')}>✕</button>
            </div>
          </Show>
        </div>

        {/* Input area — hidden in broadcast (ReadPublic) channels for non-mod members */}
        <Show when={canPostHere()}>
        {/* @-mention autocomplete popover — anchored to whichever textarea
            is currently bound to inputRef (Modern or Legacy). Inserts
            `@<DisplayName>` into the visible content while pushing the
            resolved klv1... address into pendingMentions, which the send
            handler merges with raw @klv1 mentions in the text. */}
        <MentionPopover
          textareaRef={inputRef}
          onSelect={(hit, range) => {
            const el = inputRef();
            if (!el) return;
            // Visible token: prefer display_name; fall back to short address.
            const insert = `@${hit.display_name && hit.display_name.trim() ? hit.display_name : hit.address.slice(0, 12)}`;
            const v = messageInput();
            const next = `${v.slice(0, range.start)}${insert} ${v.slice(range.end)}`;
            setMessageInput(next);
            setPendingMentions((prev) => Array.from(new Set([...prev, hit.address])));
            // Move caret to just after the inserted token + space
            const newCursor = range.start + insert.length + 1;
            queueMicrotask(() => {
              el.focus();
              el.setSelectionRange(newCursor, newCursor);
              // Trigger input event so any auto-resize listeners pick up
              // the new content height
              el.style.height = 'auto';
              el.style.height = Math.min(el.scrollHeight, 160) + 'px';
            });
          }}
        />
        {/* `/`-command autocomplete (frontend §6.1.2). Channel composers only,
            and only at position 0 — a mid-message `/` is a path or a date.
            Picking a command sends an ordinary chat message (`/name ...`); when
            two bots in the channel expose the same command name it also pushes
            the bot's wallet into pendingMentions, so the ADDRESS routes rather
            than the self-declared, non-unique handle. */}
        <CommandPopover
          textareaRef={inputRef}
          channelId={() => props.channelId ?? undefined}
          onSelect={(insertValue, botAddress) => {
            const el = inputRef();
            if (!el) return;
            setMessageInput(insertValue);
            if (botAddress) {
              setPendingMentions((prev) => Array.from(new Set([...prev, botAddress])));
            }
            queueMicrotask(() => {
              el.focus();
              el.setSelectionRange(insertValue.length, insertValue.length);
              el.style.height = 'auto';
              el.style.height = Math.min(el.scrollHeight, 160) + 'px';
            });
          }}
        />
        <Show when={isModernStyle()} fallback={
          <div class="chat-input-area">
            <div class="chat-input">
              <textarea
                ref={(el) => setInputRef(el)}
                class="chat-textarea"
                rows={3}
                placeholder={authStatus() === 'ready' ? t('chat_placeholder') : t('auth_connect_prompt')}
                value={messageInput()}
                onInput={(e) => setMessageInput(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && (messageInput().trim() || attachments().length > 0)) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                onPaste={(e) => {
                  const items = e.clipboardData?.items;
                  if (!items || !walletAddress()) return;
                  const imageItem = Array.from(items).find((i) => i.type.startsWith('image/'));
                  if (!imageItem) return;
                  e.preventDefault();
                  const raw = imageItem.getAsFile();
                  if (!raw) return;
                  const named = new File([raw], `paste-${Date.now()}.${raw.type.split('/')[1] || 'png'}`, { type: raw.type });
                  void attachFile(named);
                }}
                disabled={sending() || !walletAddress()}
              />
              <div class="chat-input-actions">
                <div class="emoji-container">
                  <button class="emoji-toggle" onClick={() => walletAddress() && setShowEmoji(!showEmoji())} title="Emoji" disabled={!walletAddress()}>😊</button>
                  <Show when={showEmoji()}><EmojiPicker onSelect={insertEmoji} onClose={() => setShowEmoji(false)} /></Show>
                </div>
                <button class="send-btn" onClick={handleSend} disabled={sending() || (!messageInput().trim() && attachments().length === 0) || !walletAddress()}>{t('chat_send')}</button>
              </div>
            </div>
          </div>
        }>
          {/* Modern input: [emoji] [attach] [textarea] [send] */}
          <div class="chat-input-area">
            {/* Attachment preview strip. The `.chat-media-bar` (which
                holds the classic MediaUpload preview) is hidden in
                modern via design-styles.css, so without this strip the
                user sees no feedback after picking a file or pasting
                an image — the upload succeeds silently and the message
                looks empty. Each chip can be removed individually. */}
            <Show when={attachments().length > 0}>
              <div class="modern-attachments-preview">
                <For each={attachments()}>
                  {(att, i) => (
                    <div class="modern-attach-chip">
                      <Show
                        when={att.mime_type.startsWith('image/')}
                        fallback={<span class="modern-attach-icon">{att.mime_type.startsWith('video/') ? '🎬' : '📎'}</span>}
                      >
                        <img
                          class="modern-attach-thumb"
                          src={att.previewUrl || getClient().getMediaUrl(att.thumbnail_cid || att.cid)}
                          alt={att.filename || ''}
                          loading="lazy"
                        />
                      </Show>
                      <span class="modern-attach-name">{safeAttachmentName(att, 10)}</span>
                      <button
                        class="modern-attach-remove"
                        onClick={() =>
                          setAttachments((prev) => {
                            const gone = prev[i()];
                            if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl);
                            return prev.filter((_, idx) => idx !== i());
                          })
                        }
                        title={t('cancel')}
                      >
                        ✕
                      </button>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <div class="chat-input">
              <div class="emoji-container">
                <button class="input-icon-btn" onClick={() => walletAddress() && setShowEmoji(!showEmoji())} disabled={!walletAddress()}>😊</button>
                <Show when={showEmoji()}><EmojiPicker onSelect={insertEmoji} onClose={() => setShowEmoji(false)} /></Show>
              </div>
              <button class="input-icon-btn" onClick={() => walletAddress() && channelInfoResolved() && document.querySelector<HTMLInputElement>('.modern-attach-input')?.click()} disabled={!walletAddress() || !channelInfoResolved()}>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" /></svg>
              </button>
              <input type="file" class="modern-attach-input" style="display:none" onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                if (file && walletAddress()) void attachFile(file);
                e.currentTarget.value = '';
              }} />
              <textarea
                ref={(el) => setInputRef(el)}
                class="chat-textarea"
                rows={1}
                placeholder={authStatus() === 'ready' ? t('chat_placeholder') : t('auth_connect_prompt')}
                value={messageInput()}
                onInput={(e) => { setMessageInput(e.currentTarget.value); e.currentTarget.style.height = 'auto'; e.currentTarget.style.height = Math.min(e.currentTarget.scrollHeight, 160) + 'px'; }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && (messageInput().trim() || attachments().length > 0)) { e.preventDefault(); handleSend(); }
                }}
                onPaste={(e) => {
                  const items = e.clipboardData?.items;
                  if (!items || !walletAddress()) return;
                  const imageItem = Array.from(items).find((i) => i.type.startsWith('image/'));
                  if (!imageItem) return;
                  e.preventDefault();
                  const raw = imageItem.getAsFile();
                  if (!raw) return;
                  const named = new File([raw], `paste-${Date.now()}.${raw.type.split('/')[1] || 'png'}`, { type: raw.type });
                  void attachFile(named);
                }}
                disabled={sending() || !walletAddress()}
              />
              <button
                class="send-btn"
                onClick={handleSend}
                disabled={sending() || (!messageInput().trim() && attachments().length === 0) || !walletAddress()}
                title={t('chat_send')}
              >
                <svg class="send-btn-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5" /><polyline points="5 12 12 5 19 12" /></svg>
              </button>
            </div>
          </div>
        </Show>
        </Show>
      </Show>

      {/* User context menu */}
      <Show when={userMenu()}>
        <div
          class="user-context-menu"
          style={{ left: `${userMenu()!.x}px`, top: `${userMenu()!.y}px` }}
          ref={(el) => {
            ctxMenuRef = el;
            // Re-measure once mounted: the openUserMenu() pre-clamp uses an
            // estimated size; if the menu is taller (e.g. all moderator
            // actions visible), nudge it back into the viewport.
            if (!el) return;
            requestAnimationFrame(() => {
              const rect = el.getBoundingClientRect();
              if (rect.bottom > window.innerHeight - MENU_EDGE_MARGIN) {
                el.style.top = `${Math.max(MENU_EDGE_MARGIN, window.innerHeight - rect.height - MENU_EDGE_MARGIN)}px`;
              }
              if (rect.right > window.innerWidth - MENU_EDGE_MARGIN) {
                el.style.left = `${Math.max(MENU_EDGE_MARGIN, window.innerWidth - rect.width - MENU_EDGE_MARGIN)}px`;
              }
            });
          }}
        >
          {/* Emoji reactions — modern style shows expandable grid */}
          <Show when={isModernStyle() && walletAddress() && !msgById().get(userMenu()!.msgId)?.deleted}>
            {(() => {
              const quickEmojis = ['❤️', '😂', '👍', '🙏', '🔥', '👎'];
              const extraEmojis = ['😊','😍','🤔','😢','😤','🤯','🥳','👏','🤝','✌️','💪','👋','🧡','💛','💚','💙','💜','⭐','✨','💎','🎉','🎊'];
              const reactTo = (emoji: string) => {
                const m = msgById().get(userMenu()!.msgId);
                if (m) handleReact(m, emoji);
                setUserMenu(null);
              };
              return (
                <div style="border-bottom:1px solid var(--color-border); margin-bottom:4px">
                  <div style="display:flex; align-items:center; gap:2px; padding:4px 6px">
                    {quickEmojis.map((emoji) => (
                      <button style="font-size:20px; padding:4px 5px; border-radius:var(--radius-sm); cursor:pointer; line-height:1; transition:transform 0.1s" onClick={() => reactTo(emoji)}>{emoji}</button>
                    ))}
                    <button style="display:flex; align-items:center; justify-content:center; color:var(--color-text-secondary); margin-left:2px; padding:4px 5px; cursor:pointer"
                      onClick={(e) => { e.stopPropagation(); setCtxEmojiExpanded(!ctxEmojiExpanded()); }}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d={ctxEmojiExpanded() ? 'M18 15l-6-6-6 6' : 'M6 9l6 6 6-6'} />
                      </svg>
                    </button>
                  </div>
                  <Show when={ctxEmojiExpanded()}>
                    <div style="display:flex; flex-wrap:wrap; gap:2px; padding:4px 6px; max-width:240px">
                      {extraEmojis.map((emoji) => (
                        <button style="font-size:20px; padding:4px 5px; border-radius:var(--radius-sm); cursor:pointer; line-height:1; transition:transform 0.1s" onClick={() => reactTo(emoji)}>{emoji}</button>
                      ))}
                    </div>
                  </Show>
                </div>
              );
            })()}
          </Show>
          <button class="ctx-item" onClick={() => handleUserAction('reply')}>↩ {t('chat_reply')}</button>
          <Show when={(() => { const m = msgById().get(userMenu()!.msgId); return m && canEdit(m); })()}>
            <button class="ctx-item" onClick={() => handleUserAction('edit')}>✏ {t('chat_edit')}</button>
          </Show>
          <Show when={(() => { const m = msgById().get(userMenu()!.msgId); return m && canDelete(m); })()}>
            <button class="ctx-item ctx-danger" onClick={() => handleUserAction('delete')}>🗑 {t('chat_delete')}</button>
          </Show>
          <div class="ctx-divider" />
          <button class="ctx-item" onClick={() => handleUserAction('profile')}>👤 {t('channel_view_profile')}</button>
          <button class="ctx-item" onClick={() => handleUserAction('copy-link')}>🔗 {t('share_message_link')}</button>
          <Show when={isMod()}>
            <button class="ctx-item" onClick={() => handleUserAction('pin')}>📌 {t('channel_pin_message')}</button>
          </Show>
          <Show when={walletAddress() && userMenu()!.address !== walletAddress()}>
            <button class="ctx-item" onClick={() => handleUserAction('report')}>🚩 {t('report_title')}</button>
          </Show>
          <Show when={isMod() && userMenu()!.address !== walletAddress()}>
            <div class="ctx-divider" />
            <button class="ctx-item ctx-warn" onClick={() => handleUserAction('mute')}>🔇 {t('channel_mute')}</button>
            <button class="ctx-item ctx-warn" onClick={() => handleUserAction('kick')}>⚡ {t('channel_kick')}</button>
            <button class="ctx-item ctx-danger" onClick={() => handleUserAction('ban')}>⛔ {t('channel_ban')}</button>
          </Show>
        </div>
      </Show>

      <Show when={shareToast()}>
        <div class="share-toast">{shareToast()}</div>
      </Show>

      <style>{`
        .chat-view { display: flex; flex-direction: column; height: 100%; height: 100dvh; max-height: -webkit-fill-available; }
        .chat-messages { flex: 1; overflow-y: auto; padding: var(--spacing-md); display: flex; flex-direction: column; }
        .chat-messages > * + * { margin-top: var(--spacing-sm); }
        .chat-messages > .message.continuation { margin-top: 0; }
        .chat-empty { display: flex; align-items: center; justify-content: center; height: 100%; color: var(--color-text-secondary); }
        .unread-divider {
          display: flex;
          align-items: center;
          gap: var(--spacing-sm);
          padding: var(--spacing-sm) 0;
        }
        .unread-divider::before, .unread-divider::after {
          content: '';
          flex: 1;
          border-top: 2px solid var(--color-accent-primary);
        }
        .unread-divider-label {
          font-size: var(--font-size-xs);
          color: var(--color-accent-primary);
          white-space: nowrap;
          font-weight: 700;
        }
        .date-separator {
          display: flex;
          align-items: center;
          gap: var(--spacing-sm);
          padding: var(--spacing-sm) 0;
        }
        .date-separator::before, .date-separator::after {
          content: '';
          flex: 1;
          border-top: 1px solid var(--color-border);
        }
        .date-separator-label {
          font-size: var(--font-size-xs);
          color: var(--color-text-secondary);
          white-space: nowrap;
          font-weight: 600;
          background: var(--color-bg-tertiary);
          padding: 3px 10px;
          border-radius: var(--radius-full);
          border: 1px solid var(--color-border);
        }
        .chat-date-float {
          position: absolute; top: 8px; left: 50%; transform: translateX(-50%);
          z-index: 5; pointer-events: none;
        }
        .chat-date-float .date-separator-label { pointer-events: auto; }
        .scroll-to-bottom-btn {
          position: absolute; bottom: var(--spacing-md); right: var(--spacing-md);
          width: 44px; height: 44px; border-radius: var(--radius-full);
          background: var(--color-bg-secondary); border: 1px solid var(--color-border);
          color: var(--color-text-primary); display: flex; align-items: center; justify-content: center;
          cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,0.25); z-index: 5;
        }
        .scroll-to-bottom-btn:hover { background: var(--color-bg-tertiary); }
        .scroll-arrow { font-size: 18px; }
        .scroll-badge {
          position: absolute; top: -6px; right: -6px; min-width: 20px; height: 20px;
          border-radius: var(--radius-full); background: var(--color-accent-primary);
          color: var(--color-text-inverse); font-size: 11px; font-weight: 700;
          display: flex; align-items: center; justify-content: center; padding: 0 5px;
        }
        .message {
          padding: var(--spacing-sm) var(--spacing-md);
          border-radius: var(--radius-lg);
          max-width: 85%;
          align-self: flex-start;
          background: var(--color-bg-secondary);
          border: 1px solid var(--color-border);
        }
        .message.continuation {
          border-top-left-radius: var(--radius-sm);
          border-top-right-radius: var(--radius-sm);
          padding-top: 2px;
          border-top-color: transparent;
        }
        .message.own.continuation {
          border-top-right-radius: var(--radius-sm);
          border-top-left-radius: var(--radius-sm);
        }
        .msg-react-hover {
          display: none;
          position: absolute;
          top: -14px;
          right: var(--spacing-sm);
          background: var(--color-bg-secondary);
          border: 1px solid var(--color-border);
          border-radius: var(--radius-full);
          padding: 1px 4px;
          gap: 2px;
          box-shadow: 0 1px 4px rgba(0,0,0,0.2);
          z-index: 10;
        }
        .message { position: relative; }
        .message:has(.message-reactions) { min-width: 120px; }
        .message:hover .msg-react-hover { display: flex; }
        .message.own .msg-react-hover { right: auto; left: var(--spacing-sm); }
        .react-hover-btn {
          font-size: 14px;
          padding: 1px 3px;
          border-radius: var(--radius-sm);
          cursor: pointer;
          line-height: 1;
        }
        .react-hover-btn:hover { background: var(--color-bg-tertiary); transform: scale(1.2); }
        .message.own {
          align-self: flex-end;
          background: color-mix(in srgb, var(--color-accent-primary) 15%, var(--color-bg-secondary));
          color: var(--color-text-primary);
          border-color: color-mix(in srgb, var(--color-accent-primary) 40%, var(--color-border));
        }
        .message.own .message-author { color: var(--color-accent-primary); }
        .message.own .message-time { color: var(--color-text-secondary); }
        .message.own .reply-preview { background: rgba(0,0,0,0.15); border-left-color: var(--color-accent-primary); }
        .message-header { display: flex; gap: var(--spacing-sm); align-items: center; }
        .msg-avatar {
          width: 22px;
          height: 22px;
          border-radius: var(--radius-full);
          object-fit: cover;
          flex-shrink: 0;
        }
        .msg-avatar-placeholder {
          width: 22px;
          height: 22px;
          border-radius: var(--radius-full);
          background: var(--color-accent-secondary);
          color: var(--color-text-inverse);
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 9px;
          font-weight: 700;
          flex-shrink: 0;
        }
        .message-author {
          font-weight: 600;
          font-size: var(--font-size-sm);
          color: var(--color-accent-primary);
          cursor: pointer;
        }
        .message-author:hover { text-decoration: underline; }
        .msg-verified {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 14px;
          height: 14px;
          border-radius: var(--radius-full);
          background: var(--color-accent-primary);
          color: var(--color-text-inverse);
          font-size: 9px;
          font-weight: 700;
          flex-shrink: 0;
        }
        .message-time { font-size: var(--font-size-xs); color: var(--color-text-secondary); }
        .message-body { margin-top: var(--spacing-xs); font-size: var(--font-size-md); line-height: 1.5; }
        .message.deleted .message-header { opacity: 0.5; }
        .message-deleted-text { font-style: italic; color: var(--color-text-secondary); opacity: 0.6; }
        .message.muted { opacity: 0.4; }
        .message-muted-text { font-style: italic; color: var(--color-text-secondary); cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .message-muted-text:hover { opacity: 0.8; }
        .edited-indicator { font-size: var(--font-size-xs); color: var(--color-text-secondary); }
        .message-reactions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: var(--spacing-xs); }
        .reaction-badge {
          display: inline-flex;
          align-items: center;
          gap: 2px;
          padding: 2px 6px;
          font-size: var(--font-size-xs);
          background: var(--color-bg-tertiary);
          border: 1px solid var(--color-border);
          border-radius: var(--radius-full);
        }
        .inline-react-picker {
          display: flex;
          gap: 4px;
          padding: var(--spacing-xs) 0;
        }
        .inline-react-btn {
          font-size: var(--font-size-md);
          padding: 2px 4px;
          border-radius: var(--radius-sm);
          cursor: pointer;
        }
        .inline-react-btn:hover { background: var(--color-bg-tertiary); }
        .send-error-banner {
          padding: var(--spacing-xs) var(--spacing-md);
          background: var(--color-error);
          color: white;
          font-size: var(--font-size-sm);
          cursor: pointer;
          text-align: center;
        }
        .edit-indicator {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: var(--spacing-xs) var(--spacing-md);
          background: var(--color-bg-tertiary);
          border-top: 1px solid var(--color-accent-primary);
          font-size: var(--font-size-sm);
        }
        .edit-indicator-label { color: var(--color-accent-primary); font-weight: 600; }
        .edit-cancel {
          font-size: var(--font-size-xs);
          color: var(--color-text-secondary);
          cursor: pointer;
          padding: var(--spacing-xs) var(--spacing-sm);
          border-radius: var(--radius-sm);
        }
        .edit-cancel:hover { background: var(--color-bg-secondary); color: var(--color-text-primary); }

        .reply-preview {
          display: flex;
          flex-direction: column;
          border-left: 3px solid var(--color-accent-primary);
          background: var(--color-bg-tertiary);
          border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
          padding: var(--spacing-xs) var(--spacing-sm);
          margin-bottom: var(--spacing-xs);
          cursor: pointer;
          transition: background 0.15s;
          max-width: 400px;
        }
        .reply-preview:hover { background: var(--color-bg-secondary); }
        .reply-preview-author {
          font-size: var(--font-size-xs);
          font-weight: 700;
          color: var(--color-accent-primary);
          line-height: 1.3;
        }
        .reply-preview-text {
          font-size: var(--font-size-xs);
          color: var(--color-text-secondary);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          line-height: 1.3;
        }

        .message-highlight { animation: msg-flash 1.5s ease-out; }
        .message-permalink { box-shadow: inset 3px 0 0 var(--color-accent-primary); background: var(--color-accent-bg, color-mix(in srgb, var(--color-accent-primary) 12%, transparent)); border-radius: var(--radius-sm); }
        .jump-loading {
          position: absolute; inset: 0; z-index: 6;
          display: flex; align-items: center; justify-content: center;
          background: var(--color-bg-primary); opacity: 0.92;
        }
        .jump-loading-text { color: var(--color-text-secondary); font-size: var(--font-size-sm); }
        .jump-banner {
          position: absolute; top: var(--spacing-sm); left: 50%; transform: translateX(-50%); z-index: 5;
          display: flex; align-items: center; gap: var(--spacing-sm); flex-wrap: wrap; justify-content: center;
          max-width: calc(100% - 2 * var(--spacing-md));
          padding: var(--spacing-xs) var(--spacing-sm);
          background: var(--color-bg-secondary); color: var(--color-text-primary);
          border: 1px solid var(--color-border); border-radius: var(--radius-md);
          box-shadow: 0 2px 8px rgba(0,0,0,0.15); font-size: var(--font-size-sm);
        }
        .jump-banner-text { color: var(--color-text-secondary); }
        .jump-banner-btn {
          background: var(--color-accent-primary); color: var(--color-text-inverse);
          border: none; border-radius: var(--radius-sm); padding: 2px var(--spacing-sm);
          font-size: var(--font-size-sm); cursor: pointer;
        }
        .jump-notice {
          position: absolute; bottom: var(--spacing-sm); left: var(--spacing-md); right: var(--spacing-md); z-index: 5;
          display: flex; align-items: center; gap: var(--spacing-sm); flex-wrap: wrap;
          padding: var(--spacing-sm);
          background: var(--color-bg-secondary); color: var(--color-text-primary);
          border: 1px solid var(--color-warning); border-radius: var(--radius-md);
          font-size: var(--font-size-sm);
        }
        .jump-notice-text { font-weight: 600; }
        .jump-notice-try { color: var(--color-text-secondary); }
        .jump-notice-close {
          margin-left: auto; background: none; border: none; cursor: pointer;
          color: var(--color-text-secondary); font-size: var(--font-size-sm);
        }
        @keyframes msg-flash {
          0% { background: var(--color-accent-primary); border-radius: var(--radius-sm); }
          100% { background: transparent; }
        }

        /* @-mention highlight: when a message @-mentions the viewer, render
           the bubble with a clearly different fill, an accent stripe on the
           left, and a soft outer glow so it's obvious at a glance. Uses
           existing theme accent tokens so it works in both light and dark. */
        .message.mentioned {
          background: color-mix(in srgb, var(--color-accent-primary) 16%, transparent);
          border-left: 3px solid var(--color-accent-primary);
          padding-left: calc(var(--spacing-md) - 3px);
          border-radius: var(--radius-sm);
        }
        .message-bubble.mentioned {
          /* Stronger tint than non-mention bubbles, plus a thicker accent
             border. The pseudo-element below paints a left stripe so the
             highlight is unmistakable even when the bubble sits flush with
             the avatar column. */
          position: relative;
          background: color-mix(in srgb, var(--color-accent-primary) 28%, var(--color-bg-secondary));
          border: 1px solid color-mix(in srgb, var(--color-accent-primary) 65%, transparent);
          box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-accent-primary) 35%, transparent),
                      0 2px 12px color-mix(in srgb, var(--color-accent-primary) 18%, transparent);
        }
        .message-bubble.mentioned::before {
          content: '';
          position: absolute;
          left: 0;
          top: 0;
          bottom: 0;
          width: 3px;
          background: var(--color-accent-primary);
          border-top-left-radius: inherit;
          border-bottom-left-radius: inherit;
        }
        .message-bubble.mentioned.own {
          background: color-mix(in srgb, var(--color-accent-primary) 35%, var(--color-accent-secondary, var(--color-accent-primary)));
        }

        /* Transient bottom-of-screen toast for share-link copy feedback. */
        .share-toast {
          position: fixed;
          left: 50%;
          bottom: 80px;
          transform: translateX(-50%);
          background: var(--color-bg-secondary);
          color: var(--color-text-primary);
          border: 1px solid var(--color-border);
          padding: var(--spacing-sm) var(--spacing-md);
          border-radius: var(--radius-md);
          box-shadow: 0 4px 16px rgba(0,0,0,0.3);
          z-index: 200;
          font-size: var(--font-size-sm);
          pointer-events: none;
          animation: share-toast-in 0.2s ease-out;
        }
        @keyframes share-toast-in {
          from { opacity: 0; transform: translate(-50%, 10px); }
          to   { opacity: 1; transform: translate(-50%, 0); }
        }

        .reply-indicator {
          display: flex;
          align-items: stretch;
          gap: var(--spacing-sm);
          padding: var(--spacing-xs) var(--spacing-md);
          background: var(--color-bg-tertiary);
          border-top: 1px solid var(--color-border);
        }
        .reply-indicator-content {
          flex: 1;
          display: flex;
          flex-direction: column;
          border-left: 3px solid var(--color-accent-primary);
          padding-left: var(--spacing-sm);
          min-width: 0;
        }
        .reply-indicator-author { font-size: var(--font-size-xs); font-weight: 700; color: var(--color-accent-primary); }
        .reply-indicator-text {
          font-size: var(--font-size-xs);
          color: var(--color-text-secondary);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .reply-cancel {
          cursor: pointer;
          color: var(--color-text-secondary);
          font-size: var(--font-size-md);
          align-self: center;
          padding: var(--spacing-xs);
        }
        .reply-cancel:hover { color: var(--color-text-primary); }

        .channel-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: var(--spacing-xs) var(--spacing-md);
          border-bottom: 1px solid var(--color-border);
          font-size: var(--font-size-sm);
          color: var(--color-text-secondary);
        }
        .pinned-info { display: flex; align-items: center; gap: var(--spacing-xs); }
        .pinned-icon { font-size: var(--font-size-md); }
        .pinned-count { color: var(--color-accent-primary); font-weight: 600; }
        .channel-settings-btn {
          font-size: var(--font-size-md);
          color: var(--color-text-secondary);
          cursor: pointer;
          padding: var(--spacing-xs);
          border-radius: var(--radius-sm);
        }
        .channel-settings-btn:hover { background: var(--color-bg-tertiary); color: var(--color-text-primary); }
        .user-context-menu {
          position: fixed;
          background: var(--color-bg-secondary);
          border: 1px solid var(--color-border);
          border-radius: var(--radius-md);
          box-shadow: 0 2px 12px rgba(0,0,0,0.3);
          z-index: 100;
          padding: 4px;
          min-width: 170px;
        }
        .ctx-item {
          display: block;
          width: 100%;
          text-align: left;
          padding: var(--spacing-sm) var(--spacing-md);
          font-size: var(--font-size-sm);
          border-radius: var(--radius-sm);
          cursor: pointer;
          color: var(--color-text-primary);
        }
        .ctx-item:hover { background: var(--color-bg-tertiary); }
        .ctx-warn { color: var(--color-text-secondary); }
        .ctx-danger { color: #f44; }
        .ctx-danger:hover { background: rgba(255,68,68,0.1); }
        .ctx-divider { height: 1px; background: var(--color-border); margin: 4px 0; }

        .chat-media-bar {
          padding: var(--spacing-xs) var(--spacing-md);
          border-top: 1px solid var(--color-border);
        }
        .chat-input-area {
          border-top: 1px solid var(--color-border);
          padding: var(--spacing-sm) var(--spacing-md);
        }
        .chat-input {
          display: flex;
          gap: var(--spacing-sm);
          align-items: flex-end;
        }
        .chat-textarea {
          flex: 1;
          padding: var(--spacing-sm) var(--spacing-md);
          border: 1px solid var(--color-border);
          border-radius: var(--radius-md);
          background: var(--color-bg-tertiary);
          color: var(--color-text-primary);
          font-family: inherit;
          font-size: var(--font-size-md);
          resize: none;
          line-height: 1.4;
        }
        .chat-textarea:focus { outline: none; border-color: var(--color-accent-primary); }
        .chat-textarea:disabled { opacity: 0.6; }
        .chat-input-actions {
          display: flex;
          flex-direction: column;
          gap: var(--spacing-xs);
          align-items: center;
        }
        .emoji-container { position: relative; }
        .emoji-toggle {
          font-size: var(--font-size-lg);
          padding: var(--spacing-xs);
          border-radius: var(--radius-sm);
          cursor: pointer;
        }
        .emoji-toggle:hover { background: var(--color-bg-tertiary); }
        .send-btn {
          padding: var(--spacing-sm) var(--spacing-lg);
          background: var(--color-accent-primary);
          color: var(--color-text-inverse);
          border-radius: var(--radius-md);
          font-weight: 600;
          font-size: var(--font-size-sm);
          white-space: nowrap;
        }
        .send-btn:hover { opacity: 0.9; }
        .send-btn:disabled { opacity: 0.5; cursor: not-allowed; }
      `}</style>
    </div>
  );
};
