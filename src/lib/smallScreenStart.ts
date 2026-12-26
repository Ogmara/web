/**
 * What a small screen shows first: it has room for the sidebar OR the page.
 */
import { splitHashRoute } from './hashQuery.ts';

/** Routes that are a page of their own; `chat` and `dm` alone are lists, shown by the sidebar. */
const PAGES = new Set([
  'news', 'user', 'search', 'bookmarks', 'notifications', 'settings', 'wallet', 'compose', 'join',
]);

/** Whether the address names a page (true) or just a list (false). */
export function startsOnPage(hash: string): boolean {
  const [first, second] = splitHashRoute(hash.replace(/^#\/?/, '')).path.split('/').filter(Boolean);
  if (first === 'chat' || first === 'dm') return Boolean(second);
  if (first === 'channel') return second === 'create';
  return PAGES.has(first);
}

/**
 * Tells the app's own address changes from those that come from outside: a
 * link pasted into the open tab, or the browser's back button.
 */
export function createOwnChanges() {
  const pending: string[] = [];
  return {
    /** The app changed the address to this one; its `hashchange` is still to come. */
    add(hash: string): void {
      pending.push(hash);
    },
    /** For each `hashchange`: whether the app caused it. */
    take(hash: string): boolean {
      const i = pending.indexOf(hash);
      if (i < 0) return false;
      pending.splice(i, 1);
      return true;
    },
  };
}
