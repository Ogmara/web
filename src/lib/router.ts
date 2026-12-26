/**
 * Hash-based URL router for the Ogmara web app.
 *
 * Uses hash fragments (#/path) to avoid server configuration requirements.
 * Works with static file hosting and Vite dev server.
 *
 * Routes:
 *   #/chat                  — Channel list (default)
 *   #/chat/:channelId       — Channel messages
 *   #/news                  — News feed
 *   #/news/:msgId           — News post detail
 *   #/dm                    — DM conversations list
 *   #/dm/:address           — DM conversation
 *   #/user/:address         — User profile
 *   #/search                — Search
 *   #/search?q=term         — Search with query
 *   #/bookmarks             — Bookmarks
 *   #/settings              — Settings
 *   #/wallet                — Wallet management
 *   #/wallet/k5-callback    — K5 wallet callback
 */

import { isMobileViewport, showMobileDetail, showMobileList } from './mobile-nav';
import { createHistoryDepth } from './historyDepth';
import { createOwnChanges, startsOnPage } from './smallScreenStart';
import { createSignal } from 'solid-js';
import { getSetting } from './settings';
import { registerWalletSwitchReset } from './walletScope';
import { splitHashRoute } from './hashQuery';
import { permalinkFromHashRoute } from './permalinkRoute';
import type { PermalinkTarget } from '@ogmara/sdk';

export type ViewName =
  | 'chat'
  | 'news'
  | 'news-detail'
  | 'dm'
  | 'dm-conversation'
  | 'user'
  | 'search'
  | 'bookmarks'
  | 'settings'
  | 'topics-settings'
  | 'wallet'
  | 'compose'
  | 'channel-create'
  | 'channel-settings'
  | 'channel-join'
  | 'notifications'
  | 'follow-list';

export interface Route {
  view: ViewName;
  params: Record<string, string>;
  query: Record<string, string>;
  /**
   * The route parsed as a share link by the SDK's `parsePermalink` (spec 06
   * §6.5), or null when it is not a well-formed chat / news / join permalink.
   * Consumers read ids (`?msg=`, `?c=`, `?node=`, `inv=`) from HERE, never
   * from the raw `query`, so a malformed or hostile link is ignored.
   */
  permalink: PermalinkTarget | null;
}

function parseHash(hash: string): Route {
  const r = parseHashRoute(hash);
  return { ...r, permalink: permalinkFromHashRoute(hash.replace(/^#\/?/, '')) };
}

function parseHashRoute(hash: string): Omit<Route, 'permalink'> {
  // Remove leading # and /
  const raw = hash.replace(/^#\/?/, '');
  // Path ends at the first `?`; each pair splits on its first `=`; a malformed
  // escape drops that pair instead of throwing; null-prototype query object
  // (lib/hashQuery.ts, shared with desktop).
  const { path, query } = splitHashRoute(raw);
  const segments = path.split('/').filter(Boolean);

  const first = segments[0] || 'news';
  const second = segments[1] || '';
  const third = segments[2] || '';

  switch (first) {
    case 'chat':
      if (second && third === 'settings') {
        return { view: 'channel-settings', params: { channelId: second }, query };
      }
      if (second) {
        return { view: 'chat', params: { channelId: second }, query };
      }
      // No channelId in URL — restore last visited channel if available
      {
        const last = getSetting('lastChannel');
        if (last) {
          return { view: 'chat', params: { channelId: String(last) }, query };
        }
      }
      return { view: 'chat', params: {}, query };

    case 'news':
      if (second) {
        return { view: 'news-detail', params: { msgId: second }, query };
      }
      return { view: 'news', params: {}, query };

    case 'dm':
      if (second) {
        return { view: 'dm-conversation', params: { address: second }, query };
      }
      return { view: 'dm', params: {}, query };

    case 'user':
      if (third === 'followers') {
        return { view: 'follow-list', params: { address: second, tab: 'followers' }, query };
      }
      if (third === 'following') {
        return { view: 'follow-list', params: { address: second, tab: 'following' }, query };
      }
      return { view: 'user', params: { address: second }, query };

    case 'search':
      return { view: 'search', params: {}, query };

    case 'bookmarks':
      return { view: 'bookmarks', params: {}, query };

    case 'notifications':
      return { view: 'notifications', params: {}, query };

    case 'settings':
      // `/settings/topics` is its own view rather than an inline sidebar
      // panel — see `TopicsSettingsView` — so managing topics can be linked
      // to and backed out of like everything else.
      if (second === 'topics') return { view: 'topics-settings', params: {}, query };
      return { view: 'settings', params: {}, query };

    case 'wallet':
      return { view: 'wallet', params: { sub: second }, query };

    case 'compose':
      return { view: 'compose', params: {}, query };

    case 'channel':
      if (second === 'create') {
        return { view: 'channel-create', params: {}, query };
      }
      return { view: 'chat', params: {}, query };

    case 'join':
      return { view: 'channel-join', params: { channelId: second }, query };

    default:
      return { view: 'chat', params: {}, query };
  }
}

const [route, setRoute] = createSignal<Route>(parseHash(window.location.hash));

const ownChanges = createOwnChanges();

// Lets goBack() tell "came from elsewhere in the app" from a fresh deep link,
// where going back would leave the app.
const depth = createHistoryDepth(window.history);
// Also fires when two entries have the same address, unlike `hashchange`.
window.addEventListener('popstate', () => depth.sync());

// Listen for hash changes. An identical route is not re-published (see
// `redirectNow`, which applies its route synchronously before this fires).
window.addEventListener('hashchange', (e) => {
  depth.sync();
  const next = parseHash(window.location.hash);
  if (!sameRoute(route(), next)) setRoute(next);
  // A link pasted into the open tab: show its page, not the menu lying over it.
  const own = ownChanges.take(new URL(e.newURL).hash);
  if (!own && isMobileViewport() && startsOnPage(window.location.hash)) showMobileDetail();
});

/** Structural equality for two parsed routes (view + params + query). */
function sameRoute(a: Route, b: Route): boolean {
  if (a.view !== b.view) return false;
  const eq = (x: Record<string, string>, y: Record<string, string>) => {
    const kx = Object.keys(x);
    if (kx.length !== Object.keys(y).length) return false;
    return kx.every((k) => Object.prototype.hasOwnProperty.call(y, k) && x[k] === y[k]);
  };
  return eq(a.params, b.params) && eq(a.query, b.query)
    && JSON.stringify(a.permalink) === JSON.stringify(b.permalink);
}

// `parseHash` resolves a bare `#/chat` to the ACTIVE account's per-wallet
// `lastChannel`, but only when the hash is parsed. A wallet switch does not
// change the hash, so the route kept pointing at the PREVIOUS account's last
// channel (possibly a private one) until the next navigation. Re-parse on
// every wallet-scope change and publish only a real difference, so an
// unchanged route does not re-trigger every route-dependent effect.
registerWalletSwitchReset(() => {
  const next = parseHash(window.location.hash);
  if (!sameRoute(route(), next)) setRoute(next);
});

export { route };

/**
 * Replace the current route IMMEDIATELY (no history entry, no wait for the
 * async `hashchange`). Used when the current route must not stay mounted for
 * even one more task — e.g. a previous account's channel/DM after an account
 * change (see lib/accountRoutes.ts).
 */
export function redirectNow(path: string): void {
  const p = path.startsWith('/') ? path : `/${path}`;
  const hash = `#${p}`;
  try {
    window.history.replaceState(window.history.state, '', hash);
  } catch {
    window.location.replace(hash);
  }
  const next = parseHash(hash);
  if (!sameRoute(route(), next)) setRoute(next);
}

/** Navigate to a new route. */
export function navigate(path: string): void {
  const before = window.location.hash;
  window.location.hash = path.startsWith('/') ? path : `/${path}`;
  // The same address again adds no history entry, so there is nothing to go back to.
  if (window.location.hash !== before) {
    depth.sync();
    ownChanges.add(window.location.hash);
  }
}

/** Navigate from outside the menu: on a small screen also show the page instead of the menu. */
export function openPage(path: string): void {
  navigate(path);
  if (!isMobileViewport()) return;
  if (path === '/chat') showMobileList(); // no channel yet: they are listed in the menu
  else showMobileDetail();
}

/**
 * Navigate back to wherever the user actually came from within the app.
 * Falls back to `fallback` when there's no in-app history to return to
 * (e.g. the view was opened via a deep link / page reload).
 */
export function goBack(fallback: string = '/chat'): void {
  if (depth.takeStepBack()) {
    window.history.back();
  } else if (fallback === '/chat' && isMobileViewport()) {
    // On a small screen the chat's start is the sidebar; `/chat` itself is an empty page there.
    showMobileList();
  } else {
    // Replaces this step: a new one would make the next "back" return here, in a circle.
    redirectNow(fallback);
  }
}

/** The pages so far belong to another account: `goBack` must not return to them. */
export function forgetWayBack(): void {
  depth.reset();
}

/** Get a route parameter. */
export function routeParam(key: string): string | undefined {
  return route().params[key];
}

/** The current route's validated share-link target, if any (see `Route.permalink`). */
export function routePermalink(): PermalinkTarget | null {
  return route().permalink;
}

/** Get a query parameter. */
export function queryParam(key: string): string | undefined {
  return route().query[key];
}
