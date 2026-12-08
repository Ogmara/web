/**
 * When to (re)publish this device's enc-key binding (web 0.85.0 audit B2).
 *
 * Private-channel cover now REFUSES enc-key rows without a valid wallet
 * signature (`unbound`, written before l2-node 0.142.0, or `invalid`). Such a
 * row of OUR OWN device could otherwise persist forever: the old flow skipped
 * the publish whenever the registry already listed our current enc_pub and the
 * local marker was set, so this device would never receive a private channel
 * key again. Re-publishing the same `DeviceEncBinding` with a fresh timestamp
 * re-binds it (protocol §3.9.2).
 *
 * Import-free so it runs under `node --test`.
 */

export interface BindingState {
  /** The node lists our CURRENT enc_pub for our device_id. */
  registryHasCurrentKey: boolean;
  /** That row's wallet signature verified locally (`verifyEncKeyBinding` → `bound`). */
  registryBound: boolean;
  /** Our local "already published" marker for (wallet, enc_pub) is set. */
  markerSet: boolean;
  /** Extension / K5 wallet: signing the binding opens a wallet prompt. */
  external: boolean;
  /**
   * The node takes v2 bindings (`pq_kem_v1`) but our wallet-bound row does not
   * carry OUR verified KEM key (web 0.88.0, clients §8.2): publish a v2
   * binding of the same `enc_pub`. Never set for a row whose bound KEM key
   * differs from ours (a different `kem_pub` is never published for one
   * `enc_pub`).
   */
  needsKem?: boolean;
}

export type BindingAction =
  /** Nothing to do. */
  | 'skip'
  /** Publish (or re-publish) the binding. */
  | 'publish'
  /**
   * Our own row needs a re-bind, but for an external wallet that is a NEW
   * wallet prompt on a path that shows none today — skip it and log. The
   * marker is cleared on disconnect, so the next connect re-publishes through
   * the existing (already prompting) path.
   */
  | 'rebind-needs-prompt';

export function bindingAction(s: BindingState): BindingAction {
  if (!s.registryHasCurrentKey || !s.markerSet) return 'publish'; // existing behaviour
  if (s.registryBound) return s.needsKem ? 'publish' : 'skip';
  // Registry has our key and the marker is set, but the row is not wallet-bound.
  return s.external ? 'rebind-needs-prompt' : 'publish';
}

// --- Re-bind gating (web 0.85.0 rewire, item D) -----------------------------------

/**
 * Whether the node stores and serves wallet-signed enc-key bindings
 * (l2-node 0.142.0+; 0.143.0 advertises `key_commitment_v1`). On an older
 * node every row reads `unbound` whatever we publish, so re-binding there
 * only burns the wallet's DeviceEnc budget (10/h): never re-bind on it.
 * Unknown / unparseable → false (fail closed: no re-bind).
 */
export function nodeSupportsSignedBindings(
  health: { version?: unknown; features?: unknown } | null | undefined,
): boolean {
  if (!health) return false;
  if (Array.isArray(health.features) && health.features.includes('key_commitment_v1')) return true;
  if (typeof health.version !== 'string') return false;
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(health.version);
  if (!m) return false;
  const [maj, min] = [Number(m[1]), Number(m[2])];
  return maj > 0 || min >= 142;
}

/** Backoff between re-binds of the SAME (wallet, device, enc_pub): 1 h → 4 h → 24 h. */
export const REBIND_BACKOFF_MS = [3_600_000, 4 * 3_600_000, 24 * 3_600_000] as const;
/** Wait after a 429 (the node allows 10 DeviceEnc envelopes per wallet per hour). */
export const REBIND_RATE_LIMIT_BACKOFF_MS = 3_600_000;

/** Persisted per (wallet scope, device, enc_pub). */
export interface RebindState {
  attempts: number;
  nextAt: number;
}

/** May a re-bind run now? */
export function rebindAllowed(state: RebindState | null | undefined, now: number): boolean {
  return !state || now >= state.nextAt;
}

/**
 * The state after a re-bind attempt: a publish (or a failure) counts an
 * attempt and waits the next backoff step; a 429 waits 1 h without counting.
 */
export function afterRebind(
  state: RebindState | null | undefined,
  now: number,
  result: 'published' | 'rate_limited' | 'failed',
): RebindState {
  const attempts = state?.attempts ?? 0;
  if (result === 'rate_limited') return { attempts, nextAt: now + REBIND_RATE_LIMIT_BACKOFF_MS };
  const step = REBIND_BACKOFF_MS[Math.min(attempts, REBIND_BACKOFF_MS.length - 1)]!;
  return { attempts: attempts + 1, nextAt: now + step };
}

/** Parse a persisted {@link RebindState}; anything malformed is null (= allowed). */
export function parseRebindState(v: unknown): RebindState | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  return ok(o.attempts) && ok(o.nextAt) ? { attempts: o.attempts, nextAt: o.nextAt } : null;
}

/**
 * Which of our own rows a stale-key revocation may even consider: same
 * device_id as OURS (M15) and a different enc_pub. The caller must
 * additionally require each row's binding to verify (`bound`) for our wallet.
 */
export function staleRevocationCandidates<T extends { device_id?: string; enc_pub?: string }>(
  keys: readonly T[], deviceId: string, currentEncPub: string,
): T[] {
  const did = deviceId.toLowerCase();
  const cur = currentEncPub.toLowerCase();
  if (!did) return [];
  return keys.filter(
    (k) => (k.device_id ?? '').toLowerCase() === did && (k.enc_pub ?? '').toLowerCase() !== cur,
  );
}

/** Outcome of {@link rebindGate}. */
export type RebindGate = 'proceed' | 'skip-external' | 'skip-old-node' | 'skip-backoff';

/**
 * Gate for publishing our own binding (W1). `fromRequest`: the call came from
 * the epoch protocol's `needs_binding` (requestOwnRebind), not a connect.
 *  - From that path an external (Extension / K5) wallet NEVER publishes: it
 *    would be a wallet prompt per send. The connect path prompts as before.
 *  - Every publish from that path, and every re-bind of an unbound own row,
 *    requires a node that stores signed bindings and the persisted backoff
 *    (1 h → 4 h → 24 h, 1 h after a 429) — the node allows 10 per hour.
 *  - Other connect-path publishes (first binding, marker cleared) proceed.
 */
export function rebindGate(s: {
  fromRequest: boolean;
  external: boolean;
  /**
   * Our current row is listed but not wallet-bound, or (web 0.88.0) bound
   * without our KEM key: either is a re-bind of a listed row.
   */
  needsRebind: boolean;
  nodeSupports: boolean;
  state: RebindState | null;
  now: number;
}): RebindGate {
  if (s.fromRequest && s.external) return 'skip-external';
  if (!s.fromRequest && !s.needsRebind) return 'proceed';
  if (!s.nodeSupports) return 'skip-old-node';
  if (!rebindAllowed(s.state, s.now)) return 'skip-backoff';
  return 'proceed';
}

/**
 * Single flight per key: concurrent calls share one run, and a new run starts
 * only `minGapMs` after the previous one ENDED (several channels reporting
 * `needs_binding` at once collapse into one attempt). Returns the running
 * promise, or null when skipped.
 */
export function createSingleFlight<K>(
  minGapMs: number, now: () => number, maxKeys = 64,
): (key: K, fn: () => Promise<void>) => Promise<void> | null {
  const running = new Map<K, Promise<void>>();
  const endedAt = new Map<K, number>();
  return (key, fn) => {
    const cur = running.get(key);
    if (cur) return cur;
    const last = endedAt.get(key);
    if (last !== undefined && now() - last < minGapMs) return null;
    const p = (async () => {
      try {
        await fn();
      } finally {
        running.delete(key);
        endedAt.delete(key);
        while (endedAt.size >= maxKeys) {
          const first = endedAt.keys().next().value as K;
          endedAt.delete(first);
        }
        endedAt.set(key, now());
      }
    })();
    running.set(key, p);
    return p;
  };
}
