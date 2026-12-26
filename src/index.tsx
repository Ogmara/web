/* @refresh reload */
import { render } from 'solid-js/web';
import { App } from './App';
import { initI18n } from './i18n/init';
import { initTheme } from './lib/theme';
import { initAuth } from './lib/auth';
import { initWs, wsIsActive } from './lib/ws';
import { detectKleverExtension, setContractAddress, setKleverNetwork, resolveNetworkReadyFallback } from './lib/klever';
import { detectK5, checkK5Callback } from './lib/k5';
import { getActiveSigner } from './lib/signerRef';
import { getClient, bootstrapNodeSelection, getCurrentNodeUrl, scheduleRecheck, resetClient, getClientNodeUrl } from './lib/api';
import { withLimit } from './lib/nodeLatency';
import { decideNodeNetwork, networkPinned, pinSavedNetwork, previousNetwork, takeNetworkAdoption } from './lib/clientNetwork';
import { migrateVaultMarkers } from './lib/vaultMarkers';
import { installNetworkActivityTracker } from './lib/network-activity';
// Side-effect import: registers the E2E key-recovery vault (P3) backup/restore hooks
// into the DM + channel key caches.
import { onVaultNetworkPinned } from './lib/keyVault';
import './styles/global.css';
import './styles/design-styles.css';
import './styles/chat-view.css';

installNetworkActivityTracker();

// Initialize i18n before rendering
initI18n();

// Apply theme before first paint (prevents flash)
initTheme();

// Apply compact layout class if saved
import { getSetting } from './lib/settings';
import { isMobileViewport, showMobileDetail } from './lib/mobile-nav';
import { startsOnPage } from './lib/smallScreenStart';
import { redirectNow } from './lib/router';
if (getSetting('compactLayout')) {
  document.documentElement.classList.add('compact');
}

// Apply user's default landing view if no specific route is in the URL
const initialHash = window.location.hash;
if (!initialHash || initialHash === '#' || initialHash === '#/') {
  const defaultView = getSetting('defaultLandingView');
  // Replaces the bare address, so that "back" does not stop there.
  redirectNow(defaultView === 'chat' ? '/chat' : '/news');
}
// A small screen shows the sidebar OR the page: open what the address names.
if (isMobileViewport() && startsOnPage(window.location.hash)) showMobileDetail();

// Detect wallet integrations
detectKleverExtension();
detectK5();

// Key-vault markers became per network: take over the older rows while the
// saved network is still the one they were written on, i.e. BEFORE the boot
// below can move it (a node switch reloads into this very code).
migrateVaultMarkers(localStorage, previousNetwork());

/** The network was just pinned. */
function applyNetworkPin(): void {
  // Re-create the API client (and socket) so they carry `expectedNetwork`.
  resetClient();
  if (wsIsActive()) initWs(getActiveSigner() ?? undefined);
  onVaultNetworkPinned();
}

/** Wait before asking the node again for its config, while that failed. */
const NODE_CONFIG_RETRY_MS = [5_000, 15_000, 60_000];

/**
 * Fetch the node config for on-chain operations (contract address + network),
 * and pin the network. Repeated until it worked: before the first pin no key
 * backup runs, so one failed call must not decide the whole session.
 */
function loadNodeConfig(attempt = 0): void {
  const again = () => {
    setTimeout(() => loadNodeConfig(attempt + 1), NODE_CONFIG_RETRY_MS[Math.min(attempt, NODE_CONFIG_RETRY_MS.length - 1)]);
  };
  const client = getClient();
  const url = getClientNodeUrl();
  client.networkStats().then((stats: any) => {
    // The client was replaced meanwhile: this answer is not from our node.
    if (getClient() !== client) return loadNodeConfig(attempt);
    if (stats?.contract_address) setContractAddress(stats.contract_address);
    // The CONFIGURED network is pinned (web 0.88.0): a node's value is adopted
    // only on the first boot or right after the user picked this node.
    // The user's choice is only used up by an answer that names a network.
    const named = stats?.network === 'mainnet' || stats?.network === 'testnet';
    const d = decideNodeNetwork(stats?.network, named && takeNetworkAdoption(url));
    if (d.mismatch) console.warn('[network] the node reports another network than the configured one — it is not used for signing');
    setKleverNetwork(d.network);
    if (d.pinChanged) applyNetworkPin();
    if (!networkPinned()) again(); // the node named no usable network
  }).catch(() => {
    // Node unreachable — resolve networkReady so connectExtension() doesn't
    // hang forever. It will use mainnet provider URLs as a fallback.
    resolveNetworkReadyFallback();
    if (pinSavedNetwork()) applyNetworkPin();
    again();
  });
}

/** Longest wait for the node choice before the app is shown. */
const START_WAIT_MS = 300;

// Bootstrap node selection (v0.36.0+ / spec 5 §1.1): land on the
// pinned default if set and reachable, otherwise pick the lowest-
// ping candidate (the node used last is kept while none is clearly
// faster). Runs BEFORE auth / networkStats so those fetches
// hit the chosen node — no reload needed mid-boot.
const returning = !!getCurrentNodeUrl();
const nodeChosen = bootstrapNodeSelection();
nodeChosen
  .catch(() => { /* leave nodeUrl as-is; downstream catches will handle */ })
  .finally(() => {
    initAuth().then(() => {
      const signer = getActiveSigner();
      initWs(signer ?? undefined);
      if (checkK5Callback()) {
        // K5 callback handling is done by the router + WalletView
      }
    });

    loadNodeConfig();
    // Probe whether this node can host media (IPFS up). Gates the attach
    // button + image placeholders. Fire-and-forget — defaults to "available"
    // until this resolves with an explicit false.
    import('./lib/media').then(({ refreshMediaCapability }) => {
      refreshMediaCapability();
    }).catch(() => { /* non-critical */ });
    if (getCurrentNodeUrl()) scheduleRecheck();
  });

// Disable native browser context menu globally so only in-app right-click menus appear.
// Allow native context menu on text inputs/textareas for paste/spellcheck.
document.addEventListener('contextmenu', (e) => {
  const target = e.target as HTMLElement;
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return;
  e.preventDefault();
});

const root = document.getElementById('root');
if (root) {
  // A returning user's views load as soon as they mount: give the remembered nodes a
  // moment to answer, so they load from the fast one instead of the one used last.
  const settled = returning
    ? withLimit(nodeChosen.then(() => undefined), START_WAIT_MS, undefined)
    : Promise.resolve();
  void settled.then(() => render(() => <App />, root));
}
