/**
 * Own enc-key (re)binding decision (web 0.85.0 audit B2).
 * Run: node --conditions=browser --test src/lib/encBindingPolicy.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bindingAction, nodeSupportsSignedBindings, rebindAllowed, afterRebind, parseRebindState,
  REBIND_BACKOFF_MS, REBIND_RATE_LIMIT_BACKOFF_MS,
  rebindGate, createSingleFlight, staleRevocationCandidates,
} from './encBindingPolicy.ts';

const base = { registryHasCurrentKey: true, registryBound: true, markerSet: true, external: false };

test('bound + marker → skip', () => {
  assert.equal(bindingAction(base), 'skip');
  assert.equal(bindingAction({ ...base, external: true }), 'skip');
});

test('own row present but NOT wallet-bound → built-in re-binds silently', () => {
  assert.equal(bindingAction({ ...base, registryBound: false }), 'publish');
});

test('own row unbound on an external wallet → no new prompt; skipped (reconnect re-binds)', () => {
  assert.equal(bindingAction({ ...base, registryBound: false, external: true }), 'rebind-needs-prompt');
});

test('marker cleared (after a disconnect) or registry mismatch → existing publish path', () => {
  assert.equal(bindingAction({ ...base, registryBound: false, external: true, markerSet: false }), 'publish');
  assert.equal(bindingAction({ ...base, registryHasCurrentKey: false, external: true }), 'publish');
});

test('D: never re-bind on a node older than 0.142 (unknown = no)', () => {
  assert.equal(nodeSupportsSignedBindings({ version: '0.141.9' }), false);
  assert.equal(nodeSupportsSignedBindings({ version: '0.142.0' }), true);
  assert.equal(nodeSupportsSignedBindings({ version: '0.143.0', features: ['key_commitment_v1'] }), true);
  assert.equal(nodeSupportsSignedBindings({ version: 'garbage' }), false);
  assert.equal(nodeSupportsSignedBindings({ features: ['key_commitment_v1'] }), true);
  assert.equal(nodeSupportsSignedBindings(null), false);
  assert.equal(nodeSupportsSignedBindings({ version: '1.0.0' }), true);
});

test('D: re-bind backoff 1 h → 4 h → 24 h (capped), 1 h after a 429 without counting', () => {
  const t0 = 1_000_000;
  assert.equal(rebindAllowed(null, t0), true);
  let s = afterRebind(null, t0, 'published');
  assert.deepEqual(s, { attempts: 1, nextAt: t0 + REBIND_BACKOFF_MS[0] });
  assert.equal(rebindAllowed(s, t0 + REBIND_BACKOFF_MS[0] - 1), false);
  assert.equal(rebindAllowed(s, t0 + REBIND_BACKOFF_MS[0]), true);
  s = afterRebind(s, t0, 'failed');
  assert.equal(s.nextAt, t0 + REBIND_BACKOFF_MS[1]);
  s = afterRebind(s, t0, 'published');
  assert.equal(s.nextAt, t0 + REBIND_BACKOFF_MS[2]);
  s = afterRebind(s, t0, 'published');
  assert.equal(s.nextAt, t0 + REBIND_BACKOFF_MS[2], 'capped at 24 h');
  const r = afterRebind(s, t0, 'rate_limited');
  assert.deepEqual(r, { attempts: s.attempts, nextAt: t0 + REBIND_RATE_LIMIT_BACKOFF_MS });
  assert.equal(parseRebindState({ attempts: 2, nextAt: 5 })?.attempts, 2);
  assert.equal(parseRebindState({ attempts: -1, nextAt: 5 }), null);
  assert.equal(parseRebindState('x'), null);
});

test('W1: the re-bind REQUEST path never prompts an external wallet, even when our row is missing', () => {
  const base = { fromRequest: true, external: true, needsRebind: false, nodeSupports: true, state: null, now: 0 };
  assert.equal(rebindGate(base), 'skip-external');
  assert.equal(rebindGate({ ...base, needsRebind: true }), 'skip-external');
  // the CONNECT path keeps prompting for a first binding (bindingAction decides)
  assert.equal(rebindGate({ ...base, fromRequest: false }), 'proceed');
});

test('W1: every publish from the request path is node-gated and backed off (not only the unbound-row case)', () => {
  const t0 = 5_000_000;
  const req = { fromRequest: true, external: false, needsRebind: false, nodeSupports: true, state: null, now: t0 };
  assert.equal(rebindGate(req), 'proceed');
  const after = afterRebind(null, t0, 'published');
  assert.equal(rebindGate({ ...req, state: after }), 'skip-backoff', 'second request inside 1 h');
  assert.equal(rebindGate({ ...req, state: after, now: t0 + REBIND_BACKOFF_MS[0] }), 'proceed');
  assert.equal(rebindGate({ ...req, nodeSupports: false }), 'skip-old-node');
  const rl = afterRebind(after, t0, 'rate_limited');
  assert.equal(rebindGate({ ...req, state: rl, now: t0 + REBIND_RATE_LIMIT_BACKOFF_MS - 1 }), 'skip-backoff', '1 h after a 429');
  // connect path: an unbound own row is gated, a first binding is not
  const conn = { ...req, fromRequest: false };
  assert.equal(rebindGate({ ...conn, needsRebind: true, state: after }), 'skip-backoff');
  assert.equal(rebindGate({ ...conn, needsRebind: false, state: after }), 'proceed');
});

test('W1: single flight — parallel requests collapse into one attempt, and no new one within the gap', async () => {
  let t = 1000;
  const flight = createSingleFlight<string>(60_000, () => t);
  let runs = 0;
  let release!: () => void;
  const fn = () => { runs++; return new Promise<void>((r) => { release = r; }); };
  const p1 = flight('w', fn);
  const p2 = flight('w', fn);
  const p3 = flight('w', fn);
  assert.ok(p1 && p1 === p2 && p2 === p3, 'one shared run');
  assert.equal(runs, 1);
  release();
  await p1;
  assert.equal(flight('w', fn), null, 'within the gap after it ended');
  assert.equal(runs, 1);
  assert.notEqual(flight('other', async () => { runs++; }), null, 'per key');
  t += 60_000;
  const p4 = flight('w', async () => { runs++; });
  assert.ok(p4);
  await p4;
  assert.equal(runs, 3);
});

test('M15: stale revocation considers only rows of OUR device_id with another enc_pub', () => {
  const rows = [
    { device_id: 'AA'.repeat(32), enc_pub: '11'.repeat(32) }, // ours, current
    { device_id: 'aa'.repeat(32), enc_pub: '22'.repeat(32) }, // ours, stale
    { device_id: 'bb'.repeat(32), enc_pub: '33'.repeat(32) }, // another device
    { enc_pub: '44'.repeat(32) }, // no device id
  ];
  assert.deepEqual(staleRevocationCandidates(rows, 'aa'.repeat(32), '11'.repeat(32)).map((r) => r.enc_pub), ['22'.repeat(32)]);
  assert.deepEqual(staleRevocationCandidates(rows, '', '11'.repeat(32)), [], 'no device id → nothing');
});
