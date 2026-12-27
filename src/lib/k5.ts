/**
 * K5 Mobile Wallet: detects a mobile browser and the return from a K5 link.
 *
 * There is no K5 deep link that links a device. The one written for it was
 * never used, and since contract 0.13.0 it could not work: the device has to
 * sign for one wallet, and the browser does not know the K5 wallet yet.
 */

import { createSignal } from 'solid-js';

const [k5Available, setK5Available] = createSignal(false);

export { k5Available };

/**
 * Detect if we're on a mobile browser where K5 deep links are available.
 * K5 deep links work on iOS and Android mobile browsers.
 */
export function detectK5(): void {
  const ua = navigator.userAgent.toLowerCase();
  const isMobile = /android|iphone|ipad|ipod|mobile/.test(ua);
  setK5Available(isMobile);
}

/**
 * Check if we're returning from a K5 delegation callback.
 * Called on app init to handle the return flow.
 */
export function checkK5Callback(): boolean {
  const hash = window.location.hash;
  return hash.startsWith('#/wallet/k5-callback');
}
