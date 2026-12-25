/**
 * Vault v2 first-mint confirmation on OTHER nodes (web 0.88.0; clients
 * §8.5.1 "Confirmation", decision D34).
 *
 * `n` = how many other nodes in the client's node list last reported
 * `key_vault_v2` in `/health` ON THE CONFIGURED NETWORK (persisted per network
 * and URL in `kv2Nodes`, a node of the other network never counts; one that
 * can't be reached now still counts and answers nothing). The reachable ones
 * are asked `GET /api/v1/key-vault-v2` with the same peer selection, privacy
 * and timeout rules as the 3-node `key-commitment` check (no private hosts,
 * the current node excluded, `redirect: 'error'`, a capped body) — the cap
 * raised to fit a v2 vault. Only a 404 whose body carries `dm_sync_head`
 * confirms; a 200 is a vault to adopt (or block on); anything else is no
 * confirmation.
 */
import { OgmaraClient, validateNodeUrl, type Health, type KeyVaultV2Response } from '@ogmara/sdk';
import { getClientNodeUrl, getKnownNodes } from './api';
import { getSigner } from './auth';
import { clientNetwork } from './clientNetwork';
import { MAX_PEER_NODES, PEER_TIMEOUT_MS, peerHostAllowed, readBodyCapped } from './epochWiring';
import { getSetting, setSetting } from './settings';
import { noteKv2Node } from './vaultMarkers';
import { lookOfFailure, surveyKv2Nodes } from './kv2Survey';
import type { PeerAnswer } from './keyVaultV2Core';

/**
 * Body cap for a peer's v2 answer: a 2 MiB vault (`MAX_KEY_VAULT_V2_SIZE`)
 * serialized as a JSON byte array is up to ~4 characters per byte, plus the
 * 64 KiB header.
 */
const PEER_V2_BODY_MAX_BYTES = 10 * 1024 * 1024;

const norm = (u: string) => u.replace(/\/+$/, '').toLowerCase();

/** Record what `url`'s `/health` said about `key_vault_v2`, under the network it reported. */
export function noteNodeVaultV2(url: string, health: Pick<Health, 'features' | 'network'> | null): void {
  if (!url || !health) return;
  const has = Array.isArray(health.features) && health.features.includes('key_vault_v2');
  const next = noteKv2Node(getSetting('kv2Nodes') ?? {}, norm(url), health.network, has, Date.now());
  if (next) setSetting('kv2Nodes', next);
}

/** The other nodes to consider (validated, no private hosts, current node excluded). */
function otherNodes(): string[] {
  const current = norm(getClientNodeUrl() || '');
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
 * then ask up to {@link MAX_PEER_NODES} (plus as many second URLs) of those that reported `key_vault_v2`.
 */
export async function confirmV2AbsentOnPeers(): Promise<{ n: number; answers: PeerAnswer[] }> {
  return surveyKv2Nodes<PeerAnswer>(otherNodes(), MAX_PEER_NODES, {
    network: clientNetwork(),
    norm,
    record: () => getSetting('kv2Nodes') ?? {},
    homeId: async () => (await new OgmaraClient({ nodeUrl: getClientNodeUrl(), timeout: PEER_TIMEOUT_MS }).health()).node_id ?? null,
    look: async (u) => {
      let h: Health;
      try {
        h = await new OgmaraClient({ nodeUrl: u, timeout: PEER_TIMEOUT_MS }).health();
      } catch (e) {
        return lookOfFailure(e);
      }
      try {
        noteNodeVaultV2(u, h);
        return { id: h.node_id ?? null };
      } catch {
        return 'unknown'; // it answered but could not be recorded (storage full)
      }
    },
    ask: (u) => askPeer(u).catch((): PeerAnswer => ({ kind: 'deny' })),
  });
}
