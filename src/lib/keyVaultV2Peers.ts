/**
 * Vault v2 first-mint confirmation on OTHER nodes (web 0.88.0; clients
 * §8.5.1 "Confirmation", decision D34).
 *
 * `n` = how many other nodes in the client's node list last reported
 * `key_vault_v2` in `/health` (persisted per URL in `kv2Nodes`; a node that
 * can't be reached now still counts and answers nothing). The reachable ones
 * are asked `GET /api/v1/key-vault-v2` with the same peer selection, privacy
 * and timeout rules as the 3-node `key-commitment` check (no private hosts,
 * the current node excluded, `redirect: 'error'`, a capped body) — the cap
 * raised to fit a v2 vault. Only a 404 whose body carries `dm_sync_head`
 * confirms; a 200 is a vault to adopt (or block on); anything else is no
 * confirmation.
 */
import { OgmaraClient, validateNodeUrl, type Health, type KeyVaultV2Response } from '@ogmara/sdk';
import { getCurrentNodeUrl, getKnownNodes } from './api';
import { getSigner } from './auth';
import { clientNetwork } from './clientNetwork';
import { MAX_PEER_NODES, PEER_TIMEOUT_MS, peerHostAllowed, readBodyCapped } from './epochWiring';
import { getSetting, setSetting } from './settings';
import type { PeerAnswer } from './keyVaultV2Core';

/**
 * Body cap for a peer's v2 answer: a 2 MiB vault (`MAX_KEY_VAULT_V2_SIZE`)
 * serialized as a JSON byte array is up to ~4 characters per byte, plus the
 * 64 KiB header.
 */
const PEER_V2_BODY_MAX_BYTES = 10 * 1024 * 1024;
/** Entries kept in the per-node feature record. */
const KV2_NODES_MAX = 64;

const norm = (u: string) => u.replace(/\/+$/, '').toLowerCase();

/** Record what `url`'s `/health` said about `key_vault_v2`. */
export function noteNodeVaultV2(url: string, health: Pick<Health, 'features'> | null): void {
  if (!url || !health) return;
  const key = norm(url);
  const has = Array.isArray(health.features) && health.features.includes('key_vault_v2');
  const cur = { ...(getSetting('kv2Nodes') ?? {}) } as Record<string, number>;
  if (has) cur[key] = Date.now();
  else if (key in cur) delete cur[key];
  else return;
  const entries = Object.entries(cur).sort((a, b) => b[1] - a[1]).slice(0, KV2_NODES_MAX);
  setSetting('kv2Nodes', Object.fromEntries(entries));
}

/** The other nodes to consider (validated, no private hosts, current node excluded). */
function otherNodes(): string[] {
  const current = norm(getCurrentNodeUrl() || '');
  const out: string[] = [];
  for (const raw of getKnownNodes()) {
    const u = typeof raw === 'string' ? validateNodeUrl(raw) : null;
    if (!u || !peerHostAllowed(u) || norm(u) === current || out.some((x) => norm(x) === norm(u))) continue;
    out.push(u.replace(/\/+$/, ''));
  }
  return out;
}

/** One authenticated v2 read on a peer, classified. */
async function askPeer(url: string): Promise<PeerAnswer> {
  const signer = getSigner();
  if (!signer) return { kind: 'deny' };
  const client = new OgmaraClient({ nodeUrl: url, timeout: PEER_TIMEOUT_MS, expectedNetwork: clientNetwork() }).withSigner(signer);
  const path = '/api/v1/key-vault-v2';
  const headers = await client.authHeaders('GET', path);
  const resp = await fetch(`${url}${path}`, {
    headers: { ...headers }, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(PEER_TIMEOUT_MS),
  });
  const text = await readBodyCapped(resp.body, PEER_V2_BODY_MAX_BYTES);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { kind: 'deny' };
  }
  if (!body || typeof body !== 'object') return { kind: 'deny' };
  if (resp.status === 404) {
    const b = body as { error?: unknown; dm_sync_head?: unknown };
    return b.error === 'not_found' && 'dm_sync_head' in b ? { kind: 'confirm' } : { kind: 'deny' };
  }
  if (resp.status === 200) return { kind: 'vault', vault: body as KeyVaultV2Response };
  return { kind: 'deny' };
}

/**
 * The D34 confirmation: refresh the feature record of the other known nodes,
 * then ask up to {@link MAX_PEER_NODES} of those that reported `key_vault_v2`.
 */
export async function confirmV2AbsentOnPeers(): Promise<{ n: number; answers: PeerAnswer[] }> {
  const others = otherNodes();
  // Refresh the record for the nodes we may ask (bounded: a few health reads).
  await Promise.all(
    others.slice(0, MAX_PEER_NODES * 2).map(async (u) => {
      try {
        const h = await new OgmaraClient({ nodeUrl: u, timeout: PEER_TIMEOUT_MS }).health();
        // A node on another network is not one of ours: never counted.
        if (h.network !== clientNetwork()) return;
        noteNodeVaultV2(u, h);
      } catch {
        /* unreachable: its last report stands (it still counts, answers nothing) */
      }
    }),
  );
  const rec = getSetting('kv2Nodes') ?? {};
  const kv2 = others.filter((u) => norm(u) in rec);
  const answers = await Promise.all(
    kv2.slice(0, MAX_PEER_NODES).map((u) => askPeer(u).catch((): PeerAnswer => ({ kind: 'deny' }))),
  );
  return { n: kv2.length, answers };
}
