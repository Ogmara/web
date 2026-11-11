/**
 * The Klever network THIS CLIENT is configured for ("mainnet" | "testnet").
 *
 * Persisted in the browser-scoped `kleverNetwork` setting (written by
 * `setKleverNetwork` at boot from the first reachable node's stats). Security
 * state that must not move when a node merely CLAIMS another network — the
 * private-channel creator pins, seen removals and the persisted establishing
 * epoch — is keyed by this value, and a node reporting a different network is
 * not used for private-channel covers (web 0.85.0 rewire). Only two values
 * exist, so a node cannot invent a fresh, pin-less namespace.
 */
import { getSetting } from './settings';

export function clientNetwork(): 'mainnet' | 'testnet' {
  return getSetting('kleverNetwork') === 'testnet' ? 'testnet' : 'mainnet';
}
