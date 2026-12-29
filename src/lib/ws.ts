/**
 * WebSocket real-time manager — wraps SDK subscribe() with reactive state.
 *
 * Manages a single WebSocket connection to the L2 node with auto-reconnect.
 * Components register event handlers that are called when events arrive.
 */

import { createSignal } from 'solid-js';
import { subscribe, NetworkMismatchError, NodeMismatchError, type WsSubscription, type WsEvent, type WalletSigner } from '@ogmara/sdk';
import { getCurrentNodeUrl, leaveRefusedNode } from './api';
import { expectedNetwork } from './clientNetwork';

type EventHandler = (event: WsEvent) => void;

const [wsConnected, setWsConnected] = createSignal(false);
const handlers = new Set<EventHandler>();

let subscription: WsSubscription | null = null;

export { wsConnected };

/** Initialize the WebSocket connection. */
export function initWs(signer?: WalletSigner): void {
  closeWs();

  const nodeUrl = getCurrentNodeUrl();
  if (!nodeUrl) return;

  subscription = subscribe({
    nodeUrl,
    signer,
    // Pinned configured network (web 0.88.0): a node on another one is
    // refused before anything is signed, and the subscription closes.
    expectedNetwork: expectedNetwork(),
    onError: (e: Error) => {
      if (e instanceof NetworkMismatchError) console.warn('[ws] node is on another network — not connected');
      if (e instanceof NodeMismatchError) {
        console.warn('[ws] not connected:', e.message);
        void leaveRefusedNode(nodeUrl);
      }
    },
    subscribeDm: !!signer,
    autoReconnect: true,
    reconnectDelay: 1000,
    maxReconnectDelay: 30000,
    onEvent: (event: WsEvent) => {
      for (const handler of handlers) {
        try {
          handler(event);
        } catch {
          // Don't let one handler crash others
        }
      }
    },
    onStateChange: (connected: boolean) => {
      setWsConnected(connected);
    },
  });
}

/**
 * True if a WebSocket subscription currently exists. `switchNodeSilent`
 * uses this to only follow a node switch with a reconnect once the app's
 * own auth/init path has opened the (signed) connection — so a concurrent
 * cold-boot bootstrap switch doesn't race it with an anonymous socket.
 */
export function wsIsActive(): boolean {
  return subscription !== null;
}

/** Close the WebSocket connection. */
export function closeWs(): void {
  if (subscription) {
    subscription.close();
    subscription = null;
  }
  setWsConnected(false);
}

/** Subscribe to specific channels for real-time updates. */
export function wsSubscribeChannels(channelIds: string[]): void {
  if (subscription && channelIds.length > 0) {
    subscription.subscribe(channelIds);
  }
}

/** Unsubscribe from channels. */
export function wsUnsubscribeChannels(channelIds: string[]): void {
  if (subscription && channelIds.length > 0) {
    subscription.unsubscribe(channelIds);
  }
}

/**
 * Register an event handler. Returns an unsubscribe function.
 * Call the returned function in Solid.js onCleanup() for automatic cleanup.
 */
export function onWsEvent(handler: EventHandler): () => void {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}
