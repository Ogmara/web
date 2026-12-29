/**
 * Ogmara SDK integration — shared client instance.
 */

import { createSignal } from 'solid-js';
import { t } from '../i18n/init';
import { NodeMismatchError, OgmaraClient, checkNodeIdentity, DEFAULT_NODE_URL, discoverAndPingNodes, pingNode, validateNodeUrl, type NodeWithPing } from '@ogmara/sdk';
import {
  chooseNode, FIRST_PING_TIMEOUT_MS, type MeasuredNode, pingAgain, QUICK_LIMIT_MS, quickPick, rememberNodes,
  SEARCH_LIMIT_MS, SLOW_NODE_MS, SOURCE_LIMIT_MS, startCandidates, withLimit,
} from './nodeLatency';
import { storeDepth } from './historyDepth';
import { getSetting, setSetting } from './settings';
import { getActiveSigner } from './signerRef';
import { allowNetworkAdoption, clientNetwork, expectedNetwork, networkPinned, savedNetwork } from './clientNetwork';

let client: OgmaraClient | null = null;
/** The node URL setting `client` was created with. */
let clientUrl = '';

/**
 * Reactive mirror of the active node URL. localStorage reads aren't reactive
 * in Solid, and `bootstrapNodeSelection()` lands a node via `switchNodeSilent`
 * WITHOUT a reload — so the picker's current-node label (which read the URL
 * once at mount) showed blank until a manual switch. Components read this
 * signal so the label updates the moment bootstrap (or any silent switch)
 * settles on a node. Kept in lockstep with `setSetting('nodeUrl', …)`.
 *
 * Initialized inline (NOT via `getCurrentNodeUrl()`) — calling that at module
 * eval reaches `STALE_NODE_URLS` / `resolveNodeUrl`, which are declared below
 * this line, and reading a `const` before its declaration runs is a temporal
 * dead-zone crash ("Cannot access … before initialization"). The dev-proxy
 * origin on localhost else saved-node else '' mirrors `resolveNodeUrl`'s
 * initial value without the stale-URL migration (which `getClient` still runs
 * lazily on first use).
 */
const [activeNodeUrl, setActiveNodeUrl] = createSignal(
  getSetting('nodeUrl') ||
    (typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
      ? window.location.origin
      : ''),
);
export { activeNodeUrl };

/** Cold-boot bootstrap: fetch a SAME-ORIGIN node list the website serves
 *  (e.g. `ogmara.org/nodes.json`). This gives a fresh browser its first node
 *  WITHOUT calling Klever's RPC directly (which is CORS-blocked + rate-limited)
 *  and WITHOUT a hardcoded node domain baked into the app — anyone self-hosting
 *  the app ships their own list. Once a node is reached, `discoverAndPingNodes`
 *  (the node's `/network/nodes`, SC-derived server-side) takes over. Returns
 *  validated node URLs; best-effort (empty on any error). Accepts either a JSON
 *  array of URL strings or `{ "nodes": ["..."] }`. */
async function fetchBootstrapNodes(): Promise<string[]> {
  if (typeof window === 'undefined') return [];
  try {
    const resp = await fetch(`${window.location.origin}/nodes.json`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) return [];
    const data = await resp.json();
    const raw: unknown[] = Array.isArray(data) ? data : (data?.nodes ?? []);
    return raw.filter(
      (u): u is string => typeof u === 'string' && Boolean(validateNodeUrl(u)),
    );
  } catch {
    return [];
  }
}

/**
 * URLs that point at the website (or other non-node hosts) but were ever
 * written into the saved nodeUrl. Pre-SDK 0.13.1 the DEFAULT_NODE_URL was
 * `https://ogmara.org` (the marketing site, not a node); existing browsers
 * still carry that value in localStorage. Any saved nodeUrl matching one
 * of these gets reset on the next read so the client doesn't keep hitting
 * a non-node host.
 */
const STALE_NODE_URLS = new Set([
  'https://ogmara.org',
  'https://ogmara.org/',
  'http://ogmara.org',
  'http://ogmara.org/',
]);

/** Discard saved nodeUrl values that point at known non-node hosts. */
function migrateStaleNodeUrl(): void {
  const saved = getSetting('nodeUrl');
  if (saved && STALE_NODE_URLS.has(saved)) {
    // eslint-disable-next-line no-console
    console.info('[api] Resetting stale nodeUrl', saved, '→ default');
    setSetting('nodeUrl', '');
  }
}

/** In dev mode, route API calls through the Vite dev proxy to avoid CORS. */
function resolveNodeUrl(): string {
  migrateStaleNodeUrl();
  const saved = getSetting('nodeUrl');
  if (saved) return saved;
  // On localhost the dev proxy forwards /api/v1/* to the upstream node.
  // Otherwise there's NO hardcoded seed anymore — the node comes from
  // on-chain SC discovery via `bootstrapNodeSelection()`. Empty until it
  // lands one; calls fail (caught by views) in the meantime.
  const isLocal = typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
  return isLocal ? window.location.origin : '';
}

/**
 * Get or create the shared API client.
 *
 * The signer is RE-ATTACHED on every (re)creation from the vault's
 * in-memory signer. This decouples signer lifetime from client lifetime:
 * any `resetClient()` (every node switch) used to silently drop the
 * signer, so the next authenticated call threw "Signer required for
 * authenticated endpoints". At boot it raced — `bootstrapNodeSelection()`
 * runs concurrently with `initAuth()` and can `resetClient()` AFTER the
 * signer was attached. Re-reading the vault signer here makes the client
 * robust regardless of reset ordering (null when locked/disconnected).
 */
export function getClient(): OgmaraClient {
  if (!client) {
    clientUrl = getCurrentNodeUrl();
    // `expectedNetwork` (web 0.88.0): once the configured network is pinned, a
    // node reporting another one is refused before anything is signed for it.
    client = new OgmaraClient({ nodeUrl: resolveNodeUrl(), expectedNetwork: expectedNetwork() });
    const signer = getActiveSigner();
    if (signer) client.withSigner(signer);
  }
  return client;
}

/**
 * The node the shared client really talks to. The `nodeUrl` setting can
 * already name another one: changed in Settings, or by another tab.
 */
export function getClientNodeUrl(): string {
  return client ? clientUrl : getCurrentNodeUrl();
}

/** Reset the client (e.g., when node URL changes). */
export function resetClient(): void {
  client = null;
}

/** Get the user's persisted list of known node URLs (manually added).
 *  Merged with the default + discovered list by `getAvailableNodes`. */
export function getKnownNodes(): string[] {
  return getSetting('knownNodes') ?? [];
}

/** Max URLs kept in the known-nodes cache. Bounds localStorage growth now that
 *  `getAvailableNodes` auto-persists every reachable peer (2026-06-09). */
const KNOWN_NODES_MAX = 50;

/** Append a URL to the known-nodes list if not already there (capped, FIFO). */
export function addKnownNode(url: string): void {
  const existing = getKnownNodes();
  if (existing.includes(url)) return;
  const next = [...existing, url];
  // Drop the oldest entries past the cap so the picker can't grow unbounded.
  setSetting('knownNodes', next.length > KNOWN_NODES_MAX ? next.slice(next.length - KNOWN_NODES_MAX) : next);
}

/** Remove a URL from the known-nodes list (✕ button in picker). */
export function removeKnownNode(url: string): void {
  const existing = getKnownNodes();
  setSetting('knownNodes', existing.filter((u) => u !== url));
  // Removed by the user: the next start must not bring it back.
  setSetting('fastNodes', getSetting('fastNodes').filter((u) => u !== url));
}

/**
 * Switch to a different node URL.
 *
 * Persists the URL, remembers it in `knownNodes`, resets the HTTP
 * client AND the WebSocket so push events follow the new node — the
 * cached WS subscription would otherwise keep streaming from the old
 * one and mask the switch from the user.
 */
export function switchNode(nodeUrl: string): void {
  switchNodeSilent(nodeUrl);
  // An explicit picker choice may move the pinned network (web 0.88.0): the
  // user chose a node on that network. Consumed by the boot after the reload.
  allowNetworkAdoption(nodeUrl);
  // Mark this as an EXPLICIT user choice so the post-reload
  // `bootstrapNodeSelection()` honors it instead of re-running best-ping
  // (or pinned-default) selection and bouncing the user onto a different
  // node. Without this a manual switch never stuck (the reload re-ran
  // selection). Survives the reload via sessionStorage; consumed at boot.
  try {
    sessionStorage.setItem('ogmara:explicitNode', nodeUrl);
  } catch {
    /* sessionStorage unavailable — fall back to best-ping after reload */
  }
  // Force a full page reload so every `createResource` in the app
  // refetches against the new node. Without this, channels / news /
  // profile / DMs all keep showing the previous node's cached
  // payload until the user manually reloads. The setSetting +
  // addKnownNode in `switchNodeSilent` above are synchronous
  // localStorage writes, so the new node URL persists before
  // reload kicks in.
  if (typeof window !== 'undefined') {
    // The node may be on another network, where a channel number means another channel.
    storeDepth(window.history, 0);
    window.location.reload();
  }
}

/**
 * Silent variant — switches the active node WITHOUT a page reload.
 * Used by [`bootstrapNodeSelection`] to land on the chosen node
 * before any component has mounted, so no `createResource` has yet
 * cached the previous node's payload.
 *
 * Never call from user-driven UI — components built against the
 * previous node won't refetch on their own. Use `switchNode` there.
 */
export function switchNodeSilent(nodeUrl: string): void {
  // Validate at this single chokepoint so EVERY switch path — picker,
  // manual-add, pinned, best-ping, explicit-flag — is covered. A
  // compromised current node can advertise arbitrary peer URLs; web does
  // NOT allow private hosts (browser SSRF), so this also blocks loopback/
  // RFC1918/etc. URLs from being switched to. Keep current node on reject.
  if (!validateNodeUrl(nodeUrl)) {
    return;
  }
  setSetting('nodeUrl', nodeUrl);
  addKnownNode(nodeUrl);
  resetClient();
  // Only after the reset: on a first visit this signal mounts the views at
  // once, and they would fetch through the old client with its empty node URL.
  setActiveNodeUrl(nodeUrl);
  // RECONNECT (not just close) the WebSocket so push events follow the new
  // node — but only when a socket is already live. At cold boot the
  // connection is owned by the auth/init path; a concurrent bootstrap
  // switch must not open its own (possibly anonymous) socket and race it.
  // `initWs()` closes any existing socket first.
  import('./ws').then(({ initWs, wsIsActive }) => {
    if (wsIsActive()) initWs(getActiveSigner() ?? undefined);
  }).catch(() => { /* ws module optional at boot */ });
}

/**
 * User-pinned "always connect here first" node URL (v0.36.0+).
 *
 * Empty string = no pin → [`bootstrapNodeSelection`] picks the
 * lowest-ping node at boot.
 */
export function getDefaultNodeUrl(): string {
  return getSetting('defaultNodeUrl') || '';
}

/**
 * Pin (or clear) the always-connect-here-first node URL. Pass an
 * empty string or `null` to clear the pin and revert to best-ping
 * selection on the next boot. Pinning a URL also adds it to
 * `knownNodes` so the picker keeps surfacing it.
 */
export function setDefaultNodeUrl(url: string | null): void {
  const v = url ?? '';
  setSetting('defaultNodeUrl', v);
  if (v) addKnownNode(v);
}

/**
 * Boot-time node-selection driver (v0.36.0+ / spec 5 §1.1).
 *
 * Decision tree:
 *   1. If `defaultNodeUrl` is pinned: try it with a 3 s ping timeout.
 *      Reach? → land on it. Unreachable? → fall through with a
 *      `default-unreachable-fallback` reason on the result so the
 *      UI can surface a one-time notice.
 *   2. Otherwise (or after step 1's fallback): ask the remembered nodes at
 *      the same moment and take the first that answers (`rememberedNode`).
 *      When none does: ping every candidate from `getAvailableNodes()`. The
 *      node used last is kept while no other one is clearly faster.
 *   3. If no candidate is reachable, leave `nodeUrl` as-is and
 *      return `no-candidates` — the app will show a "Network
 *      unavailable" placeholder via the usual error path.
 *
 * Must be called BEFORE any `getClient()` use that fetches data —
 * otherwise components will mount against `nodeUrl`'s pre-boot value
 * and only update after a reload. In `src/index.tsx` it's the
 * first awaited call.
 */
export type BootstrapReason =
  | 'default'
  | 'default-unreachable-fallback'
  | 'best-ping'
  | 'no-candidates';

export interface BootstrapResult {
  chosen: string;
  reason: BootstrapReason;
}

// Reactive so the no-node landing gate can tell "boot still running" (null)
// from "boot finished, no node found" (a result with reason 'no-candidates').
const [lastBootstrapResult, setLastBootstrapResult] = createSignal<BootstrapResult | null>(null);

/**
 * Returns the most recent boot-time selection result, or `null` if
 * boot hasn't completed yet. Picker UIs use this to surface a one-
 * time notice when the pinned default was unreachable. Reactive.
 */
export function getLastBootstrapResult(): BootstrapResult | null {
  return lastBootstrapResult();
}

/** 3 s for the node's answer, 1.5 s for the check of its ID. */
const CHECKED_LIMIT_MS = 4500;

/** At most this many candidates are asked for their network during boot selection. */
const MAX_NETWORK_PROBES = 6;

/**
 * Whether `url` reports the configured network in `/health`. Always true on a
 * first visit (nothing pinned or saved: that boot adopts the network). A network
 * saved by a release before the pin counts, since this boot will pin it.
 * Unreachable or unparseable = false.
 */
async function onConfiguredNetwork(url: string): Promise<boolean> {
  if (!networkPinned() && savedNetwork() === null) return true; // clientNetwork() reads a saved, not yet pinned value live
  const h = await withLimit(new OgmaraClient({ nodeUrl: url, timeout: 3000 }).checkedHealth(), CHECKED_LIMIT_MS, null);
  return h !== null && h.network === clientNetwork();
}

/**
 * The node to use now: the fastest one on the configured network, or the current
 * one while no other is clearly faster. Null when none answered.
 */
async function fastestNode(fresh = false): Promise<MeasuredNode | null> {
  const candidates = await getAvailableNodes(fresh).catch(() => [] as NodeWithPing[]);
  const reachable = candidates.filter((c) => c.ping !== Infinity);
  reachable.sort((a, b) => a.ping - b.ping);
  // Fastest node ON THE CONFIGURED NETWORK (web 0.88.0): a node reporting
  // another network is skipped, never adopted. Bounded: a few health reads.
  // Probed in parallel (audit N15): the fastest node that passes wins.
  const saved = getCurrentNodeUrl();
  const probed = reachable.filter((c, i) => i < MAX_NETWORK_PROBES || c.url === saved);
  const ok = await Promise.all(probed.map((c) => onConfiguredNetwork(c.url)));
  // The node used last is kept unless another one is clearly faster.
  const good = probed.filter((_, i) => ok[i]);
  if (good.length > 0) setSetting('fastNodes', rememberNodes(good.map((n) => n.url), getSetting('fastNodes')));
  const best = chooseNode(good, saved);
  return good.find((n) => n.url === best) ?? null;
}

/**
 * Not remembered any longer when it names the ID of another node. Doesn't hold up
 * the start: the client signs nothing for it, and {@link leaveRefusedNode} follows.
 */
function forgetIfWrong(url: string, h: { node_id?: string; network?: string }): void {
  if (!h.node_id || !h.network) return;
  void checkNodeIdentity(url, h.node_id, h.network).then(({ status }) => {
    if (status === 'mismatch') removeKnownNode(url);
  });
}

/**
 * The fastest of the nodes remembered from earlier sessions, without waiting for
 * the full search. Null on a first start, or when none answers in time.
 */
async function rememberedNode(): Promise<string | null> {
  const saved = getCurrentNodeUrl();
  const urls = startCandidates(saved, getSetting('fastNodes'), getKnownNodes())
    .filter((u) => validateNodeUrl(u));
  return quickPick(urls, saved, async (url) => {
    const h = await new OgmaraClient({ nodeUrl: url, timeout: QUICK_LIMIT_MS }).health();
    forgetIfWrong(url, h);
    return (!networkPinned() && savedNetwork() === null) || h.network === clientNetwork();
  });
}

export async function bootstrapNodeSelection(): Promise<BootstrapResult> {
  // One-time cleanup: purge the deprecated hardcoded seed
  // (`node.ogmara.org`) from persisted known-nodes if present. It's now
  // dead and used to linger in the picker as an unremovable ∞ row.
  removeKnownNode(DEFAULT_NODE_URL);

  // Dev-mode shortcut: when running under Vite on localhost, the dev
  // proxy is the only sensible target — skip discovery entirely.
  const isLocal =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
  if (isLocal) {
    const result: BootstrapResult = { chosen: getCurrentNodeUrl(), reason: 'best-ping' };
    setLastBootstrapResult(result);
    return result;
  }

  // An explicit user switch (picker / manual-add) triggers a reload, which
  // re-enters this function. Honor that choice verbatim — skip pin +
  // best-ping — so the user lands on the node they picked. One-shot flag.
  let explicit = '';
  try {
    explicit = sessionStorage.getItem('ogmara:explicitNode') || '';
    if (explicit) sessionStorage.removeItem('ogmara:explicitNode');
  } catch {
    /* sessionStorage unavailable — fall through to normal selection */
  }
  if (explicit) {
    chosenByUser = true;
    if (explicit !== getCurrentNodeUrl()) switchNodeSilent(explicit);
    const result: BootstrapResult = { chosen: explicit, reason: 'default' };
    setLastBootstrapResult(result);
    return result;
  }

  const pinned = getDefaultNodeUrl();
  if (pinned) {
    const ping = await pingNode(pinned, 3000);
    if (ping !== Infinity && (await onConfiguredNetwork(pinned))) {
      if (pinned !== getCurrentNodeUrl()) switchNodeSilent(pinned);
      const result: BootstrapResult = { chosen: pinned, reason: 'default' };
      setLastBootstrapResult(result);
      return result;
    }
    // Fall through to best-ping with the default-fallback reason; the second look
    // asks the favourite again.
    missedFavorite = pinned;
  }

  // The remembered nodes' IDs are not checked here, that would wait for Klever; the
  // client refuses a wrong node and the later search leaves it out.
  // Latency first: the remembered nodes answer in a moment, the full search takes
  // seconds. It runs afterwards (`scheduleRecheck`) and may find a faster one.
  const best = (await rememberedNode()) ?? (await fastestNode())?.url;
  if (best) {
    if (best !== getCurrentNodeUrl()) switchNodeSilent(best);
    const result: BootstrapResult = {
      chosen: best,
      reason: pinned ? 'default-unreachable-fallback' : 'best-ping',
    };
    setLastBootstrapResult(result);
    return result;
  }
  const result: BootstrapResult = { chosen: getCurrentNodeUrl(), reason: 'no-candidates' };
  setLastBootstrapResult(result);
  return result;
}

/** Wait before {@link recheckNode}: the first loads after a start come first. */
const RECHECK_AFTER_MS = 5000;
/** Wait before looking again when the node is still slow or none was measured. */
const LOOK_AGAIN_MS = 30_000;

/**
 * After every start that chose the node itself: {@link recheckNode}, once the
 * network is pinned (before that any network would be accepted; gives up after a
 * minute). Once more later when that found no fast node, because the first
 * seconds of a start are a bad moment to measure.
 */
export function scheduleRecheck(tries = 12): void {
  setTimeout(() => {
    if (networkPinned()) {
      void recheckNode().then((fast) => {
        if (!fast) setTimeout(() => void recheckNode(), LOOK_AGAIN_MS);
      });
    } else if (tries > 1) scheduleRecheck(tries - 1);
  }, RECHECK_AFTER_MS);
}

/** The node this page load was told to use by the user, not by a measurement. */
let chosenByUser = false;
/** The user typed a node in Settings: no measurement of this page load replaces it. */
export function keepNodeOfUser(): void {
  chosenByUser = true;
}
/** The favourite that did not answer at the start, '' when there is none. */
let missedFavorite = '';

let leftAt = 0;
/** Between two searches for another node: the socket reports a refused node again and again. */
const LEAVE_EVERY_MS = 60_000;
/** `refused`, the node in use, names the ID of another node: go to the fastest other one, whoever chose it. */
export async function leaveRefusedNode(refused: string): Promise<void> {
  // Before the network is known any network would be accepted; the socket reports again.
  if (getCurrentNodeUrl() !== refused || !networkPinned() || Date.now() - leftAt < LEAVE_EVERY_MS) return;
  leftAt = Date.now();
  const best = await fastestNode(true).catch(() => null);
  if (best && best.url !== refused && getCurrentNodeUrl() === refused) useNode(best.url);
}

/** Why a node chosen by the user can't be used, or null (also when it does not answer). */
export async function wrongNodeText(url: string): Promise<string | null> {
  try {
    await new OgmaraClient({ nodeUrl: url, timeout: 3000 }).checkedHealth();
  } catch (e) {
    if (e instanceof NodeMismatchError) return t('node_wrong_id', { hosts: e.expected });
  }
  return null;
}

/** Switch without a reload, for a choice the app makes itself. */
function useNode(url: string): void {
  switchNodeSilent(url);
  import('./channelCrypto').then((m) => m.noteNodeChanged()).catch(() => { /* non-critical */ });
  // Uploads depend on the node.
  import('./media').then((m) => m.refreshMediaCapability()).catch(() => { /* non-critical */ });
}

/**
 * Look at all nodes again (registry, peers, remembered) and leave the current one
 * when another is clearly faster. Whether the node in use is now a fast one, or the
 * user's own choice.
 */
async function recheckNode(): Promise<boolean> {
  const before = getCurrentNodeUrl();
  const favorite = getDefaultNodeUrl();
  if (!before || chosenByUser) return true;
  // A favourite is never left for a faster node. One that missed the start is gone
  // back to; one set since then takes effect at the next start, as always.
  if (favorite && (favorite === before || favorite !== missedFavorite)) return true;
  const best = favorite ? await favoriteNode(favorite) : await fastestNode(true).catch(() => null);
  // Set or changed by the user meanwhile: that choice stands.
  if (chosenByUser || getDefaultNodeUrl() !== favorite || getCurrentNodeUrl() !== before) return true;
  if (best && best.url !== before) useNode(best.url);
  return best !== null && (!!favorite || best.ping < SLOW_NODE_MS);
}

/** The favourite, when it answers on our network. */
async function favoriteNode(url: string): Promise<MeasuredNode | null> {
  const ping = await pingNode(url, FIRST_PING_TIMEOUT_MS);
  return ping !== Infinity && (await onConfiguredNetwork(url)) ? { url, ping } : null;
}

/** Get the current node URL (dev-proxy origin on localhost, else the saved
 *  node, else '' until SC discovery / a saved node lands one). */
export function getCurrentNodeUrl(): string {
  return resolveNodeUrl();
}

/**
 * Resolve once a node URL is available (i.e. `bootstrapNodeSelection()` has
 * landed one), or after `timeoutMs` with whatever we have (possibly '').
 *
 * Identity-dependent loads (registration status, own profile, DMs) MUST await
 * this before fetching, otherwise a boot-time race where the fetch fires before
 * the node is chosen returns empty and the UI latches "unlinked" until a reload.
 */
export async function awaitNodeUrl(timeoutMs = 8000): Promise<string> {
  const start = Date.now();
  let url = getCurrentNodeUrl();
  while (!url && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 250));
    url = getCurrentNodeUrl();
  }
  return url;
}

/** Discover available nodes with ping times, sorted by latency.
 *
 * Web client does NOT pass `allowPrivateHosts` — the SDK's SSRF
 * block stays on because a hosted page making requests to private
 * IPs IS a real attack surface (DNS rebinding, browser-side SSRF).
 * Desktop is local code so it opts in; web does not.
 *
 * The returned list is the UNION of three sources, deduplicated by
 * URL hostname and with the current node winning any tie:
 *
 * 1. `discoverAndPingNodes` — pings current node + any peers it
 *    advertises in `/api/v1/network/nodes`. Skipped when there's no
 *    current node yet.
 * 2. `fetchBootstrapNodes` — the list the website serves. This REPLACED the dead hardcoded
 *    `DEFAULT_NODE_URL` (`node.ogmara.org`) seed — a single point of
 *    failure that cluttered the picker as a permanently-∞ row.
 * 3. `knownNodes` — every URL the user has successfully switched
 *    to in the past. Solves the "switched to a new node and the
 *    previous one disappeared from the dropdown" UX trap.
 *
 * Hostname-level dedup hides duplicate entries when a node's
 * `public_url` is misconfigured (advertises itself under a wrong
 * scheme/port). Current URL always wins; otherwise lowest ping wins.
 */
export function getAvailableNodes(fresh = false): Promise<NodeWithPing[]> {
  // The node list and the start selection ask at the same moment: one search does.
  // `fresh` never joins one: it would repeat what that one measured earlier.
  const key = [getCurrentNodeUrl(), ...getKnownNodes()].join(' ');
  if (!fresh && runningSearch?.key === key) return runningSearch.nodes;
  const nodes = withLimit(searchNodes(), SEARCH_LIMIT_MS, []).finally(() => {
    if (runningSearch?.nodes === nodes) runningSearch = null;
  });
  runningSearch = { key, nodes };
  return nodes;
}

/** Fastest first, unreachable (Infinity) last. */
const byPing = (a: NodeWithPing, b: NodeWithPing): number => (a.ping === b.ping ? 0 : a.ping - b.ping);

let runningSearch: { key: string; nodes: Promise<NodeWithPing[]> } | null = null;

/** For the current node's peer list and the pings of its peers. */
const PEERS_LIMIT_MS = 12_000;

/**
 * The current node and the peers it lists. A dead one is asked only once: the SDK
 * would wait for its ping and then for its peer list.
 */
async function currentAndPeers(currentUrl: string): Promise<NodeWithPing[]> {
  if (!currentUrl) return [];
  const ping = await pingNode(currentUrl, FIRST_PING_TIMEOUT_MS);
  const known = { url: currentUrl, ping };
  if (ping === Infinity) return [known];
  return withLimit<NodeWithPing[]>(discoverAndPingNodes(currentUrl), PEERS_LIMIT_MS, [known]);
}

async function searchNodes(): Promise<NodeWithPing[]> {
  // In dev mode, skip live discovery (direct fetch to upstream triggers CORS)
  const isLocal = typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
  if (isLocal) {
    return [{ url: getCurrentNodeUrl(), ping: 0 }];
  }
  const currentUrl = getCurrentNodeUrl();
  const discovered = await currentAndPeers(currentUrl);

  const discoveredUrls = new Set(discovered.map((n) => n.url));
  // Not from the on-chain registry: Klever's RPC used to be CORS-blocked. It
  // answers browsers now, seen 2026-12-29 (the SDK checks node IDs there), but limits
  // requests (429), and the full list needs one per node. Node discovery
  // comes from the connected node's `/network/nodes`
  // (`discoverAndPingNodes` above), which the NODE derives from the SC
  // registry server-side. For COLD boot (no node reached yet) we seed from a
  // same-origin bootstrap list the website serves — no hardcoded node domain
  // in the app, and anyone self-hosting ships their own list. Plus every
  // user-added URL.
  const bootstrapUrls = await withLimit<string[]>(fetchBootstrapNodes(), SOURCE_LIMIT_MS, []);
  const extras: string[] = [];
  const pushExtra = (url: string) => {
    if (!url || discoveredUrls.has(url) || url === currentUrl || extras.includes(url)) {
      return;
    }
    extras.push(url);
  };
  for (const url of bootstrapUrls) pushExtra(url);
  for (const url of getKnownNodes()) pushExtra(url);

  // Presence-joined directory (spec 5 §1.1): `client.getKnownNodes()` merges the
  // connected node's `/network/nodes` (SC-derived) with `/network/presence`, and
  // recovers a node's URL from the off-chain presence record when the SC view left
  // `api_endpoint` null. `discoverAndPingNodes` above only reads the raw
  // `/network/nodes` and DROPS null-URL peers — so a node that promotes its URL only
  // via presence (or whose on-chain metadata lacks it) never appeared. Additive +
  // best-effort: any URL it yields is pinged + merged like the other sources.
  if (currentUrl) {
    try {
      const known = await withLimit(getClient().getKnownNodes(), 5000, []);
      for (const n of known) {
        if (n.url && validateNodeUrl(n.url)) pushExtra(n.url);
      }
    } catch {
      /* best-effort — discovery already has the other sources */
    }
  }

  const extraPings = await Promise.all(
    extras.map(async (url) => ({ url, ping: await pingNode(url, FIRST_PING_TIMEOUT_MS) })),
  );

  // Hostname-level dedup — drop duplicate rows when a node's
  // `public_url` is misconfigured. Current URL always wins; otherwise
  // pick the lowest ping.
  const merged = await pingAgain([...discovered, ...extraPings], pingNode);
  const byHost = new Map<string, typeof merged[number]>();
  for (const n of merged) {
    let host: string;
    try { host = new URL(n.url).hostname; } catch { host = n.url; }
    const existing = byHost.get(host);
    if (!existing) { byHost.set(host, n); continue; }
    if (n.url === currentUrl) { byHost.set(host, n); continue; }
    if (existing.url === currentUrl) { continue; }
    if (n.ping < existing.ping) byHost.set(host, n);
  }
  const result = [...byHost.values()].sort(byPing);

  // Remember the nodes we actually REACHED (2026-06-09). Until now only
  // user-switched URLs were persisted (`knownNodes`); auto-discovered peers
  // vanished from the picker the moment live discovery hiccuped or returned
  // empty. Persisting reachable endpoints gives the client a durable cache of
  // the fleet it has seen, so the picker is never empty on a later open even
  // if the connected node is momentarily unreachable. Unreachable (∞) entries
  // are NOT remembered, so dead nodes don't accumulate.
  for (const n of result) {
    if (n.ping !== Infinity) addKnownNode(n.url);
  }
  return result;
}
