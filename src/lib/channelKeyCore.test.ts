/**
 * Web wiring of the shared sdk-js 0.68.0 `ChannelKeyring` (web 0.85.0
 * adoption): the client's check / send / cover / evidence / vault rules run
 * against the REAL SDK keyring and real commitments. The keyring's own rules
 * (ranks, caps, alias names, export budget) are pinned by the SDK's unit and
 * property tests and are not duplicated here; the old `ChannelKeyCache` tests
 * went with the old cache.
 * Run: node --conditions=browser --test src/lib/channelKeyCore.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeChannelScope, computeKeyCommitment, keyCommitmentToHex, sealKeyVault, openKeyVault, ChannelKeyringError,
  type KeyCommitmentInfo, type VerifiedChannelKeyWrap, type VaultKeyring, type KeyVaultSyncData,
} from '@ogmara/sdk';
import { AccountChangedError, captureAccount, makeGuard, type AccountNow } from './privateCover.ts';
import { PRIVATE_CHANNEL_ID_FLOOR } from './privateInvite.ts';
import {
  ChannelKeys, KeyCheckState, checkEntryCore, sendDecision, coverAllowedFor, cacheEarlyKey, cacheEstablishedKey,
  decryptAndNote, rotationBase, decideSend, planLegacyMove, latestCandidate, classifyVaultExportError, EPOCH_HEADROOM,
  planPrune, nextPrunePlan, applyPrune, earlyUseAlone, keepsLatestKey, waitReason,
  type CheckIO, type KeyCheck,
} from './channelKeyCore.ts';
import { runPublish, runRestore } from './keyVaultCore.ts';

const CH = PRIVATE_CHANNEL_ID_FLOOR + 3;
const SCOPE = computeChannelScope(CH);
const SH = Buffer.from(SCOPE).toString('hex');
const key = (b: number) => new Uint8Array(32).fill(b);
const W = 'klv1' + 'q'.repeat(58);
const commit = (epoch: number, kb: Uint8Array, keyTs: number) => computeKeyCommitment(SCOPE, epoch, keyTs, kb);
const pair = (epoch: number, kb: Uint8Array, keyTs = 1) => ({ keyTs, commitment: commit(epoch, kb, keyTs) });
const epochKey = (epoch: number, kb: Uint8Array, keyTs = 1) => ({ epoch, key: kb, keyTs, keyCommitment: commit(epoch, kb, keyTs) });

function guardPair() {
  const acct: AccountNow = { wallet: W, scope: W, signer: { id: 1 }, generation: 1 };
  const guard = makeGuard(captureAccount(acct)!, () => acct);
  return { acct, guard, switchAway: () => { acct.generation++; } };
}

const winner = (epoch: number, kb: Uint8Array, keyTs: number, final: boolean): KeyCommitmentInfo => ({
  channel_id: CH, epoch, state: 'arbitrated', final, finality_ms: 120000,
  key_commitment: keyCommitmentToHex(commit(epoch, kb, keyTs)), key_ts: keyTs,
});

function io(over: Partial<CheckIO> = {}): CheckIO & { noted: number[] } {
  const o = {
    noted: [] as number[],
    getCommitment: async (_e: number): Promise<KeyCommitmentInfo> => { throw new Error('API error (404)'); },
    verifyOwnWrap: async (_e: number): Promise<VerifiedChannelKeyWrap | null> => null,
    noteAuth: (e: number) => { o.noted.push(e); },
    self: W,
    maxEpoch: 1000,
    ...over,
  };
  return o;
}

const ownWrap = (epoch: number, kb: Uint8Array, keyTs: number, author = W): VerifiedChannelKeyWrap => ({
  key: kb.slice(), keyCommitment: commit(epoch, kb, keyTs), keyTs, epoch, wallet: author, signer: author, msgId: 'm',
});
const OTHER = 'klv1' + 'p'.repeat(58);

const primaryOf = (keys: ChannelKeys, epoch: number) => {
  const p = keys.primary(SH, epoch)!;
  return { first: p.key[0], source: p.source, trusted: p.trusted, final: p.final, provisional: p.provisional };
};
/** The distinct key values of a vault record (a `#pri` copy repeats its primary's value). */
const valuesOf = (rec: Record<string, Uint8Array>) => [...new Set(Object.values(rec).map((v) => v[0]!))].sort((a, b) => a - b);

/** The send plan for the latest held key after checking it (the channelCrypto send path, pure). */
async function sendPath(keys: ChannelKeys, nodeHighest: number, i: Partial<CheckIO> = {}, effFloor = 0, moveAllowed = true) {
  const { guard } = guardPair();
  const best = latestCandidate(keys, SH, nodeHighest + EPOCH_HEADROOM);
  if (!best) return { check: null, plan: null };
  best.key.fill(0);
  const check = await checkEntryCore(keys, SH, SCOPE, best.epoch, io(i), guard);
  const p = keys.primary(SH, best.epoch)!;
  const legacy = p.source === 'legacy' || keys.checks.isLegacy(SH, best.epoch);
  let gate = 0;
  const plan = decideSend({
    keys, scopeHex: SH, best: { epoch: best.epoch, legacy }, check, effFloor, nodeHighest, moveAllowed,
    busy: false, highestSeen: 0, gateOk: () => { gate++; return true; },
  });
  return { check, plan, gate };
}

test('W2: a node-served (fetch / legacy) or vault key NEVER takes the unavailable / none / legacy fallbacks', async () => {
  const { guard } = guardPair();
  for (const [label, getCommitment] of [
    ['unavailable', async () => { throw new Error('API error (404): old node'); }],
    ['none', async (e: number) => ({ channel_id: CH, epoch: e, state: 'none', final: false, finality_ms: 120000 })],
    ['legacy', async (e: number) => ({ channel_id: CH, epoch: e, state: 'legacy', final: true, finality_ms: 120000 })],
  ] as const) {
    for (const src of ['fetch', 'legacy', 'vault'] as const) {
      const keys = new ChannelKeys(() => {});
      if (src === 'vault') keys.ring.importFromVault({ [`${SH}:4`]: key(4) });
      else keys.put(SH, 4, key(4), src === 'fetch' ? { source: 'fetch', pair: pair(4, key(4)), verified: true } : { source: 'legacy' });
      const st = await checkEntryCore(keys, SH, SCOPE, 4, io({ getCommitment: getCommitment as CheckIO['getCommitment'] }), guard);
      assert.equal(st, 'unverified', `${label}/${src}`);
      assert.equal(sendDecision(st), 'wait', `${label}/${src}: never sent under`);
    }
  }
  // own keys report the fallback, but the send rule waits for FINAL (l2-node >= 0.143.0 is required)
  const keys = new ChannelKeys(() => {});
  keys.put(SH, 4, key(4), { source: 'establish', pair: pair(4, key(4)), verified: true });
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 4, io(), guard), 'unavailable');
  assert.deepEqual((await sendPath(keys, 4)).plan, { kind: 'wait' });
});

test('W2: a fetch key is sendable only through a verified wrap of exactly THAT key at the FINAL winner', async () => {
  const { guard } = guardPair();
  const kb = key(7);
  const keys = new ChannelKeys(() => {});
  keys.put(SH, 5, kb, { source: 'fetch', pair: pair(5, kb, 11), verified: true });
  const noWrap = await checkEntryCore(keys, SH, SCOPE, 5, io({ getCommitment: async () => winner(5, kb, 11, true) }), guard);
  assert.equal(noWrap, 'unverified');
  assert.equal(primaryOf(keys, 5).source, 'fetch');
  // a wrap of another key / another key_ts is not enough
  for (const w of [ownWrap(5, key(70), 11), ownWrap(5, kb, 12)]) {
    assert.equal(await checkEntryCore(keys, SH, SCOPE, 5, io({ getCommitment: async () => winner(5, kb, 11, true), verifyOwnWrap: async () => w }), guard), 'unverified');
  }
  const i = io({ getCommitment: async () => winner(5, kb, 11, true), verifyOwnWrap: async () => ownWrap(5, kb, 11) });
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 5, i, guard), 'sendable');
  assert.deepEqual(primaryOf(keys, 5), { first: 7, source: 'wrap', trusted: true, final: true, provisional: false });
  assert.deepEqual(i.noted, [5], 'evidence only once verified + final');
  // the node serving a key whose commitment is NOT the winner
  keys.put(SH, 6, key(8), { source: 'fetch', pair: pair(6, key(8)), verified: true });
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 6, io({ getCommitment: async () => winner(6, key(9), 3, true) }), guard), 'mismatch');
});

test('M19: an unconfirmed key is never sent under (adopt / wait for FINAL); cover needs an author-verified pair', async () => {
  const { guard } = guardPair();
  const keys = new ChannelKeys(() => {});
  const kb = key(3);
  keys.put(SH, 2, kb, { source: 'establish', pair: pair(2, kb, 9), verified: true });
  const r = await sendPath(keys, 2, { getCommitment: async () => winner(2, kb, 9, false) });
  assert.equal(r.check, 'unconfirmed');
  assert.deepEqual(r.plan, { kind: 'adopt', epoch: 2, drop: false });
  const all: KeyCheck[] = ['sendable', 'unconfirmed', 'legacy', 'mismatch', 'unavailable', 'none', 'unverified'];
  assert.deepEqual(all.filter((c) => sendDecision(c) === 'send'), ['sendable']);
  const own = keys.primary(SH, 2)!;
  assert.equal(coverAllowedFor('unconfirmed', own), true, 'cover at the existing epoch with the pair is fine');
  assert.equal(coverAllowedFor('legacy', own), false);
  keys.put(SH, 1, key(33), { source: 'fetch', pair: pair(1, key(33)), verified: true });
  assert.equal(coverAllowedFor('sendable', keys.primary(SH, 1)!), false, 'a node-served key never covers');
  // the same key once FINAL is sent
  const fin = await sendPath(keys, 2, { getCommitment: async () => winner(2, kb, 9, true) });
  assert.equal(fin.check, 'sendable');
  assert.equal(fin.plan?.kind, 'send');
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 2, io(), guard), 'sendable', 'trusted + final: no I/O');
});

test('N1/B1: the early key is held back until finalised; fetched (reader) keys ARE backed up; backup signal only when the export grows', () => {
  let notes = 0;
  const keys = new ChannelKeys(() => { notes++; });
  const { guard } = guardPair();
  const sendKey = cacheEarlyKey(keys, SH, epochKey(1, key(1), 5), guard);
  assert.ok(sendKey && sendKey[0] === 1);
  assert.equal(notes, 0, 'no backup signal for a provisional key');
  assert.deepEqual(Object.keys(keys.ring.exportForVault()), []);
  keys.put(SH, 2, key(2), { source: 'fetch', pair: pair(2, key(2)), verified: true });
  assert.equal(notes, 1, 'a fetched key is user data (history): backed up');
  keys.put(SH, 2, key(2), { source: 'fetch', pair: pair(2, key(2)), verified: true });
  assert.equal(notes, 1, 'the same bytes again: nothing new to back up');
  cacheEstablishedKey(keys, SH, epochKey(1, key(1), 5), true, guard);
  assert.equal(notes, 2, 'the early key once FINAL');
  assert.deepEqual(valuesOf(keys.ring.exportForVault()), [1, 2]);
});

test('early key never clobbers a held trusted key, and is never sent under in its place', () => {
  const keys = new ChannelKeys(() => {});
  const { guard } = guardPair();
  keys.put(SH, 1, key(1), { source: 'wrap', pair: pair(1, key(1)), verified: true, final: true });
  assert.equal(cacheEarlyKey(keys, SH, epochKey(1, key(9), 2), guard), null);
  assert.equal(primaryOf(keys, 1).first, 1);
  assert.ok(!valuesOf(keys.ring.exportForVault()).includes(9), 'never backed up before final');
  // our bytes already held as a node-served ALTERNATE (merge → 'stored'): still not the send key
  keys.put(SH, 1, key(8), { source: 'fetch', pair: pair(1, key(8), 3), verified: true });
  assert.equal(cacheEarlyKey(keys, SH, epochKey(1, key(8), 3), guard), null);
});

test('an early key whose establishment ended unconfirmed is finalised as OUR key: kept + backed up, never sent until FINAL', async () => {
  const keys = new ChannelKeys(() => {});
  const { guard } = guardPair();
  const k1 = key(4);
  assert.ok(cacheEarlyKey(keys, SH, epochKey(1, k1, 2), guard));
  // channelCrypto establishOnce `finally`: provisional:false re-put of the same bytes
  keys.put(SH, 1, k1, { source: 'establish', verified: true, provisional: false, pair: pair(1, k1, 2) });
  assert.deepEqual(primaryOf(keys, 1), { first: 4, source: 'establish', trusted: true, final: false, provisional: false });
  assert.deepEqual(valuesOf(keys.ring.exportForVault()), [4]);
  assert.equal((await sendPath(keys, 1, { getCommitment: async () => winner(1, k1, 2, false) })).plan?.kind, 'adopt');
});

test('M20 / M2: early and established keys are cached only after the account guard', () => {
  const keys = new ChannelKeys(() => {});
  const { guard, switchAway } = guardPair();
  switchAway();
  const kb = key(5);
  assert.equal(cacheEarlyKey(keys, SH, epochKey(1, kb, 1), guard), null);
  assert.equal(keys.ring.holds(SH, 1), false);
  assert.ok(kb.every((b) => b === 0), 'the copy is wiped');
  assert.throws(() => cacheEstablishedKey(keys, SH, epochKey(2, key(2)), true, guard), AccountChangedError);
  assert.equal(keys.ring.holds(SH, 2), false);
});

test('generation: a put carrying the generation captured before an account switch is refused (stale)', () => {
  let gen = 1;
  const keys = new ChannelKeys(() => {}, () => gen);
  assert.equal(keys.put(SH, 1, key(1), { source: 'legacy', generation: 1 }), 'stored');
  gen = 2;
  assert.equal(keys.put(SH, 2, key(2), { source: 'legacy', generation: 1 }), 'stale');
  assert.equal(keys.ring.holds(SH, 2), false);
  assert.throws(() => keys.ring.exportForVault(1), ChannelKeyringError);
});

test('M4: epoch evidence is recorded only AFTER a successful decrypt (never from the raw key_epoch)', () => {
  const noted: number[] = [];
  assert.equal(decryptAndNote(() => { throw new Error('aead'); }, () => noted.push(7)).ok, false);
  assert.deepEqual(noted, []);
  assert.deepEqual(decryptAndNote(() => 'pt', () => noted.push(7)), { ok: true, value: 'pt' });
  assert.deepEqual(noted, [7]);
});

test('hostile legacy key at epoch 100000, backed up and restored: never evidence, rotation base, cover or send key', async () => {
  const { guard } = guardPair();
  const before = new ChannelKeys(() => {});
  before.put(SH, 100000, key(9), { source: 'legacy' });
  before.put(SH, 3, key(3), { source: 'establish', pair: pair(3, key(3)), verified: true, final: true });
  const backup = before.ring.exportForVault();
  assert.ok(valuesOf(backup).includes(9), 'backed up (history is user data)');
  // restart: everything is a vault key now
  const keys = new ChannelKeys(() => {});
  keys.ring.importFromVault(backup);
  assert.equal(rotationBase(keys, SH, false, 5 + EPOCH_HEADROOM), 0, 'nothing trusted after a restart');
  assert.equal(keys.ring.bestForSend(SH, { finalOnly: true, maxEpoch: Number.MAX_SAFE_INTEGER }), null);
  // the hostile key is above the send bound: never even the candidate
  assert.equal(latestCandidate(keys, SH, 5 + EPOCH_HEADROOM)!.epoch, 3);
  // with an unbounded candidate (worst case) it stays unverified and the legacy move is bounded
  const legacyNode = io({ getCommitment: async (e) => ({ channel_id: CH, epoch: e, state: 'legacy', final: true, finality_ms: 120000 }) });
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 100000, legacyNode, guard), 'unverified');
  assert.deepEqual(legacyNode.noted, [], 'never evidence');
  let gate = 0;
  const plan = decideSend({
    keys, scopeHex: SH, best: { epoch: 100000, legacy: true }, check: 'unverified', effFloor: 0, nodeHighest: 5,
    moveAllowed: true, busy: false, highestSeen: 4, gateOk: () => { gate++; return true; },
  });
  assert.deepEqual(plan, { kind: 'move', target: 6 }, 'max(base, node highest, seen) + 1, never 100001');
  assert.equal(gate, 1);
  // the restored own key at 3 becomes sendable only after its own-slot wrap re-verified
  const r = await sendPath(keys, 5, { getCommitment: async () => winner(3, key(3), 1, true) });
  assert.equal(r.check, 'unverified');
  assert.deepEqual(r.plan, { kind: 'wait' });
  const ok = await sendPath(keys, 5, { getCommitment: async () => winner(3, key(3), 1, true), verifyOwnWrap: async () => ownWrap(3, key(3), 1) });
  assert.equal(ok.check, 'sendable');
  assert.equal(ok.plan?.kind === 'send' && ok.plan.epoch, 3);
  assert.equal(rotationBase(keys, SH, true, 5 + EPOCH_HEADROOM), 3);
  // and the hostile key still never is evidence, even unbounded
  assert.equal(keys.ring.latestVerified(SH)!.epoch, 3);
});

test('maxEpoch: a trusted FINAL key far above node highest + 256 (malicious member) is never the send key or rotation base', () => {
  const keys = new ChannelKeys(() => {});
  keys.put(SH, 2, key(2), { source: 'establish', pair: pair(2, key(2)), verified: true, final: true });
  keys.put(SH, 5000, key(50), { source: 'wrap', pair: pair(5000, key(50)), verified: true, final: true });
  assert.equal(rotationBase(keys, SH, true, 10 + EPOCH_HEADROOM), 2);
  const plan = decideSend({
    keys, scopeHex: SH, best: { epoch: 2, legacy: false }, check: 'sendable', effFloor: 0, nodeHighest: 10,
    moveAllowed: true, busy: false, highestSeen: 0, gateOk: () => true,
  });
  assert.equal(plan.kind === 'send' && plan.epoch, 2);
});

test('below the floor: a final key under the rotation floor is never sent', () => {
  const keys = new ChannelKeys(() => {});
  keys.put(SH, 3, key(3), { source: 'establish', pair: pair(3, key(3)), verified: true, final: true });
  const plan = decideSend({
    keys, scopeHex: SH, best: { epoch: 9, legacy: false }, check: 'unverified', effFloor: 4, nodeHighest: 9,
    moveAllowed: true, busy: false, highestSeen: 0, gateOk: () => true,
  });
  assert.deepEqual(plan, { kind: 'wait' });
});

test('verified-over-legacy: a trusted final key outranks a node-served / vault primary, which stays held (decrypts, backed up)', () => {
  const keys = new ChannelKeys(() => {});
  keys.ring.importFromVault({ [`${SH}:2`]: key(2) });
  keys.put(SH, 4, key(4), { source: 'legacy' });
  assert.equal(keys.put(SH, 2, key(20), { source: 'establish', pair: pair(2, key(20)), verified: true, final: true }), 'promoted');
  assert.equal(keys.put(SH, 4, key(40), { source: 'wrap', pair: pair(4, key(40)), verified: true, final: true }), 'promoted');
  assert.deepEqual(keys.ring.keysAt(SH, 2).map((x) => x[0]), [20, 2]);
  assert.deepEqual(keys.ring.keysAt(SH, 4).map((x) => x[0]), [40, 4]);
  assert.equal(keys.put(SH, 2, key(77), { source: 'fetch', pair: pair(2, key(77)), verified: true }), 'conflict');
  assert.equal(primaryOf(keys, 2).first, 20, 'a node-served key never displaces it');
  assert.deepEqual(valuesOf(keys.ring.exportForVault()), [2, 4, 20, 40, 77]);
});

test('alternates + conflict: two different FINAL trusted keys at one epoch are both kept, decrypt, and survive a vault round trip', () => {
  const keys = new ChannelKeys(() => {});
  const { guard } = guardPair();
  assert.equal(cacheEstablishedKey(keys, SH, epochKey(1, key(1)), true, guard), 'stored');
  assert.equal(cacheEstablishedKey(keys, SH, epochKey(1, key(2), 2), true, guard), 'conflict', 'channelCrypto logs + gated heal');
  assert.equal(primaryOf(keys, 1).first, 2, 'this node settled on the second one');
  assert.deepEqual(keys.ring.keysAt(SH, 1).map((x) => x[0]), [1, 2], 'the keyring itself keeps the first one on top');
  const out = keys.ring.exportForVault();
  const fresh = new ChannelKeys(() => {});
  fresh.ring.importFromVault(out);
  assert.deepEqual(fresh.ring.keysAt(SH, 1).map((x) => x[0]).sort(), [1, 2]);
  assert.deepEqual(fresh.ring.epochs(SH), [1], 'alternates never create bogus slots');
  assert.deepEqual(valuesOf(fresh.ring.exportForVault()), valuesOf(out));
});

test('two nodes, two final keys for one epoch: the key of the node in use is sent under, also after switching back', async () => {
  const keys = new ChannelKeys(() => {});
  const { guard } = guardPair();
  const sent = () => {
    const t = keys.bestForSend(SH, 300);
    const out = t && [t.epoch, t.key[0], t.final];
    t?.key.fill(0);
    return out;
  };
  cacheEstablishedKey(keys, SH, epochKey(1, key(1)), true, guard);
  assert.deepEqual(sent(), [1, 1, true]);
  // The second node refuses key 1; nothing else is held yet.
  keys.checks.markLost(SH, 1, key(1));
  assert.equal(sent(), null);
  assert.equal(primaryOf(keys, 1).first, 1, 'still there to be checked and to decrypt');
  // A key that is not final, or that a node merely served, is no replacement.
  keys.put(SH, 1, key(3), { source: 'fetch', pair: pair(1, key(3)), verified: true });
  assert.equal(sent(), null);
  cacheEstablishedKey(keys, SH, epochKey(1, key(2), 2), true, guard);
  assert.deepEqual(sent(), [1, 2, true]);
  const plan = decideSend({
    keys, scopeHex: SH, best: { epoch: 1, legacy: false }, check: 'sendable', effFloor: 0, nodeHighest: 1,
    moveAllowed: false, busy: false, highestSeen: 1, useOlder: true, gateOk: () => false,
  });
  assert.equal(plan.kind === 'send' && plan.key[0], 2);
  // Back on the first node (`noteNodeChanged`): nothing is sent before it was
  // asked, then its own key is used, without fetching anything.
  keys.checks.clear();
  assert.equal(sent(), null);
  let asked = 0;
  const node = (won: Uint8Array, ts: number) => io({ getCommitment: async () => { asked++; return winner(1, won, ts, true); } });
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 1, node(key(1), 1), guard), 'sendable');
  assert.deepEqual(sent(), [1, 1, true]);
  // …and on the second one again, where the key on top of the keyring lost.
  keys.checks.clear();
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 1, node(key(2), 2), guard), 'sendable');
  assert.deepEqual(sent(), [1, 2, true]);
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 1, node(key(2), 2), guard), 'sendable');
  assert.equal(asked, 2, 'asked once per node');
});

test('the winner is a key we hold that is not final yet: neither key is used meanwhile', async () => {
  const keys = new ChannelKeys(() => {});
  const { guard } = guardPair();
  cacheEstablishedKey(keys, SH, epochKey(1, key(1)), true, guard);
  keys.put(SH, 1, key(2), { source: 'establish', pair: pair(1, key(2), 2), verified: true });
  keys.checks.markLost(SH, 1, key(1));
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 1, io({ getCommitment: async () => winner(1, key(2), 2, false) }), guard), 'unconfirmed');
  assert.equal(keys.bestForSend(SH, 300), null);
  assert.equal(keys.needsCheck(SH, 1, keys.primary(SH, 1)!.key), true, 'nothing to cover with');
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 1, io({ getCommitment: async () => winner(1, key(2), 2, true) }), guard), 'sendable');
  assert.equal(keys.bestForSend(SH, 300)?.key[0], 2);
});

test('the node settled on a third key: both held ones are refused, then the third is adopted', async () => {
  const keys = new ChannelKeys(() => {});
  const { guard } = guardPair();
  cacheEstablishedKey(keys, SH, epochKey(1, key(1)), true, guard);
  cacheEstablishedKey(keys, SH, epochKey(1, key(2), 2), true, guard);
  keys.checks.markLost(SH, 1, key(2));
  keys.checks.markLost(SH, 1, key(1));
  const third = io({ getCommitment: async () => winner(1, key(3), 3, true) });
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 1, third, guard), 'mismatch', 'adopt');
  assert.equal(keys.bestForSend(SH, 300), null);
  cacheEstablishedKey(keys, SH, epochKey(1, key(3), 3), true, guard);
  assert.equal(keys.bestForSend(SH, 300)?.key[0], 3);
});

test('cached-before-restore: a key fetched before the vault restore survives the next backup (union, never shrink)', () => {
  const keys = new ChannelKeys(() => {});
  keys.put(SH, 2, key(20), { source: 'fetch', pair: pair(2, key(20)), verified: true }); // node serves a DIFFERENT key at 2
  keys.put(SH, 9, key(90), { source: 'legacy' });
  keys.ring.importFromVault({ [`${SH}:1`]: key(1), [`${SH}:2`]: key(2), [`${SH}:3`]: key(3) });
  const out = keys.ring.exportForVault();
  assert.deepEqual(valuesOf(out), [1, 2, 3, 20, 90]);
  assert.equal(out[`${SH}:2`]![0], 2, 'the restored key keeps the primary name; the node-served one is an alias');
});

test('OLD-FORMAT vault (web/desktop <= 0.85 rewire: S:E, #alt1..#altN beyond 4, older mobile ~n, unknown names) imports losing nothing', () => {
  const S3 = `${SH}:3`;
  const fixture: Record<string, Uint8Array> = {
    [S3]: key(30), [`${S3}#alt1`]: key(31), [`${S3}#alt2`]: key(32), [`${S3}#alt3`]: key(33), [`${S3}#alt4`]: key(34),
    [`${S3}#alt5`]: key(35), [`${S3}#alt6`]: key(36), [`${SH}:4~1`]: key(41), [`${SH}:4`]: key(40),
    'zzz-unknown': key(99), [`${SH}:0`]: key(98),
  };
  const keys = new ChannelKeys(() => {});
  keys.ring.importFromVault(Object.fromEntries(Object.entries(fixture).map(([n, v]) => [n, v.slice()])));
  const out = keys.ring.exportForVault();
  assert.deepEqual(valuesOf(out).filter((v, i, a) => a.indexOf(v) === i), valuesOf(fixture), 'every value kept');
  assert.deepEqual([...out['zzz-unknown']!], [...key(99)], 'unknown names verbatim');
  assert.deepEqual(keys.ring.keysAt(SH, 3).map((x) => x[0]).sort(), [30, 31, 32, 33, 34, 35, 36], 'every alternate decrypts');
  const again = new ChannelKeys(() => {});
  again.ring.importFromVault(out);
  assert.deepEqual(again.ring.exportForVault(), out, 'stable on the second round trip');
});

test('vault round trip through the client\'s seal / open flow (runPublish + runRestore, real sealKeyVault / openKeyVault)', async () => {
  const bk = new Uint8Array(32).fill(0x42);
  let remote: KeyVaultSyncData | null = null;
  const account = { currentWallet: () => W, generation: () => 1, log: () => {}, ensureBackupKey: async () => ({ key: bk, wallet: W }) };
  const tokens = new WeakMap<VaultKeyring, ReturnType<ChannelKeys['ring']['prepareExport']>['commitToken']>();
  const a = new ChannelKeys(() => {});
  a.put(SH, 1, key(1), { source: 'establish', pair: pair(1, key(1)), verified: true, final: true });
  a.put(SH, 1, key(11), { source: 'fetch', pair: pair(1, key(11)), verified: true });
  a.put(SH, 2, key(2), { source: 'legacy' });
  const deps = (keys: ChannelKeys) => ({
    ...account,
    fetchVault: async () => remote,
    open: openKeyVault,
    importKeys: (kr: VaultKeyring) => ({ chan: keys.ring.importFromVault(kr.chan) }),
    snapshot: (): VaultKeyring => {
      const p = keys.ring.prepareExport();
      const kr = { conv: {}, chan: p.chan };
      tokens.set(kr, p.commitToken);
      return kr;
    },
    hasKeys: () => !keys.empty,
    commit: (kr: VaultKeyring) => { keys.ring.commitExport(tokens.get(kr)!); },
    classifySnapshotError: classifyVaultExportError,
    isEmpty: (kr: VaultKeyring) => Object.keys(kr.chan).length === 0,
    seal: sealKeyVault,
    publish: async (s: KeyVaultSyncData) => { remote = s; },
    canPublish: () => true,
    seenMarker: () => false,
    markSeen: () => {},
  });
  assert.equal(await runPublish({ ...deps(a), remote: deps(a) }), 'published');
  // a second device restores, adds a key, and backs up (merging the remote first)
  const b = new ChannelKeys(() => {});
  assert.equal(await runRestore(deps(b)), 'done');
  b.put(SH, 3, key(3), { source: 'establish', pair: pair(3, key(3)), verified: true, final: true });
  assert.equal(await runPublish({ ...deps(b), remote: deps(b) }), 'published');
  // the first device backs up again: it merges B's key instead of overwriting it
  a.put(SH, 4, key(4), { source: 'establish', pair: pair(4, key(4)), verified: true, final: true });
  assert.equal(await runPublish({ ...deps(a), remote: deps(a) }), 'published');
  assert.deepEqual(valuesOf(openKeyVault(bk, remote!).chan).filter((v, i, x) => x.indexOf(v) === i), [1, 2, 3, 4, 11]);
});

test('vault_too_large is surfaced as "paused": nothing sealed or published (never a silent shrink)', async () => {
  const keys = new ChannelKeys(() => {}, undefined, { maxVaultBytes: 300 });
  for (let e = 1; e <= 6; e++) keys.put(SH, e, key(e), { source: 'establish', pair: pair(e, key(e)), verified: true, final: true });
  assert.throws(() => keys.ring.exportForVault(), (e: unknown) => e instanceof ChannelKeyringError && e.code === 'vault_too_large');
  let sealed = 0;
  const out = await runPublish({
    currentWallet: () => W, generation: () => 1, log: () => {},
    ensureBackupKey: async () => ({ key: new Uint8Array(32).fill(1), wallet: W }),
    snapshot: () => ({ conv: {}, chan: keys.ring.exportForVault() }),
    classifySnapshotError: classifyVaultExportError,
    isEmpty: () => false,
    seal: () => { sealed++; return null; },
    publish: async () => { sealed++; },
    canPublish: () => true,
    markSeen: () => {},
  });
  assert.equal(out, 'paused');
  assert.equal(sealed, 0);
  assert.equal(classifyVaultExportError(new ChannelKeyringError('opaque_overflow', 'x')), 'paused');
  assert.equal(classifyVaultExportError(new ChannelKeyringError('stale', 'x')), 'stale');
  assert.equal(classifyVaultExportError(new Error('x')), null);
});

test('409 on a cover: the key is marked LOST — never sent or covered with until a fresh check says it won', async () => {
  const keys = new ChannelKeys(() => {});
  const { guard } = guardPair();
  keys.put(SH, 2, key(2), { source: 'establish', pair: pair(2, key(2)), verified: true, final: true });
  keys.checks.markLost(SH, 2, key(2));
  const plan = decideSend({
    keys, scopeHex: SH, best: { epoch: 2, legacy: false }, check: 'sendable', effFloor: 0, nodeHighest: 2,
    moveAllowed: true, busy: false, highestSeen: 0, gateOk: () => true,
  });
  assert.deepEqual(plan, { kind: 'wait' });
  // the check no longer short-cuts: the node says another key won → mismatch → adopt
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 2, io({ getCommitment: async () => winner(2, key(5), 1, true) }), guard), 'mismatch');
  // the node says ours did win → the mark is cleared
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 2, io({ getCommitment: async () => winner(2, key(2), 1, true) }), guard), 'sendable');
  assert.equal(keys.checks.isLost(SH, 2, key(2)), false);
});

test('check state: a cached result is bound to the key bytes and expires', () => {
  const st = new KeyCheckState();
  st.record(SH, 1, key(1), 1000, 'unconfirmed');
  assert.equal(st.cached(SH, 1, key(1), 2000), 'unconfirmed');
  assert.equal(st.cached(SH, 1, key(2), 2000), null, 'another key at the slot');
  assert.equal(st.cached(SH, 1, key(1), 7000), null, 'expired');
  st.markLegacy(SH, 3);
  assert.equal(st.isLegacy(SH, 3), true);
  st.clear();
  assert.equal(st.isLegacy(SH, 3), false);
});

test('UNIFIED GUARD: the legacy move never targets beyond nodeHighest + 256', () => {
  assert.equal(planLegacyMove({ legacy: true, allowed: true, busy: false, verifiedBase: 0, nodeHighest: 5, highestSeen: 100000, gateOk: () => true }), null);
  assert.equal(planLegacyMove({ legacy: true, allowed: true, busy: false, verifiedBase: 0, nodeHighest: 5, highestSeen: 9, gateOk: () => true }), 10);
  assert.equal(planLegacyMove({ legacy: true, allowed: true, busy: false, verifiedBase: 0, nodeHighest: null, highestSeen: 0, gateOk: () => true }), null);
});

test('copies: the keyring never keeps or zeroes caller buffers; clear() zeroes only its own copies', () => {
  const keys = new ChannelKeys(() => {});
  const mine = key(6);
  keys.put(SH, 1, mine, { source: 'establish', pair: pair(1, mine), verified: true, final: true });
  const out = keys.primary(SH, 1)!;
  out.key.fill(0);
  assert.equal(keys.primary(SH, 1)!.key[0], 6, 'mutating a returned copy changes nothing');
  keys.clear();
  assert.equal(mine[0], 6, 'caller buffer untouched');
  assert.equal(keys.ring.size, 0);
});

// --- sdk-js 0.68.0 FINAL API ------------------------------------------------------------

test('own-slot re-verification: a wrap AUTHORED by our wallet is re-put with ownSlot; another member\'s under the maxEpoch ceiling', async () => {
  const { guard } = guardPair();
  const puts: Array<Record<string, unknown>> = [];
  class Spy extends ChannelKeys {
    override put(...a: Parameters<ChannelKeys['put']>) { puts.push({ ...a[3] }); return super.put(...a); }
  }
  const keys = new Spy(() => {});
  keys.ring.importFromVault({ [`${SH}:3`]: key(3), [`${SH}:4`]: key(4) }); // restart
  const getCommitment = async (e: number) => winner(e, key(e), 1, true);
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 3, io({ getCommitment, verifyOwnWrap: async () => ownWrap(3, key(3), 1) }), guard), 'sendable');
  assert.equal(puts.at(-1)!.ownSlot, true);
  assert.equal(puts.at(-1)!.maxEpoch, undefined, 'own keys are never ceiling-bound');
  assert.equal(keys.primary(SH, 3)!.own, true);
  assert.equal(await checkEntryCore(keys, SH, SCOPE, 4, io({ getCommitment, maxEpoch: 300, verifyOwnWrap: async () => ownWrap(4, key(4), 1, OTHER) }), guard), 'sendable');
  assert.equal(puts.at(-1)!.ownSlot, undefined, 'another member\'s wrap is never ownSlot');
  assert.equal(puts.at(-1)!.maxEpoch, 300);
  assert.equal(keys.primary(SH, 4)!.own, false);
});

test('negative control: a non-final member wrap without ownSlot at a full member cap is refused; with ownSlot (ours) it is held', () => {
  const keys = new ChannelKeys(() => {}, undefined, { maxMemberEpochsPerScope: 2 });
  const memberPut = (e: number, own: boolean) => keys.put(SH, e, key(e), own
    ? { source: 'wrap', pair: pair(e, key(e)), verified: true, ownSlot: true }
    : { source: 'wrap', pair: pair(e, key(e)), verified: true, maxEpoch: 1000 });
  assert.equal(memberPut(1, false), 'stored');
  assert.equal(memberPut(2, false), 'stored');
  assert.equal(memberPut(3, false), 'refused', 'member cap');
  assert.equal(memberPut(3, true), 'stored', 'our own key is never member-capped');
});

test('negative control: a node-served flood above node highest + 256 is refused (fetch put and member wrap)', async () => {
  const { guard } = guardPair();
  const keys = new ChannelKeys(() => {});
  const ceiling = 10 + EPOCH_HEADROOM;
  assert.equal(keys.put(SH, ceiling + 1, key(1), { source: 'legacy', maxEpoch: ceiling }), 'refused');
  assert.equal(keys.put(SH, ceiling + 1, key(1), { source: 'fetch', pair: pair(ceiling + 1, key(1)), verified: true, maxEpoch: ceiling }), 'refused');
  assert.equal(keys.put(SH, ceiling, key(2), { source: 'legacy', maxEpoch: ceiling }), 'stored');
  // a held key above the ceiling (e.g. restored) re-verified as ANOTHER member's wrap is refused too
  const hi = ceiling + 5;
  keys.ring.importFromVault({ [`${SH}:${hi}`]: key(9) });
  const st = await checkEntryCore(keys, SH, SCOPE, hi, io({
    maxEpoch: ceiling, getCommitment: async () => winner(hi, key(9), 1, true), verifyOwnWrap: async () => ownWrap(hi, key(9), 1, OTHER),
  }), guard);
  assert.equal(st, 'unverified');
  assert.equal(keys.primary(SH, hi)!.trusted, false);
});

test('two-step export: a FAILED publish commits nothing (keys stay evictable); a successful one commits', async () => {
  const keys = new ChannelKeys(() => {});
  keys.put(SH, 1, key(1), { source: 'fetch', pair: pair(1, key(1)), verified: true });
  keys.put(SH, 2, key(2), { source: 'establish', pair: pair(2, key(2)), verified: true, final: true });
  const tokens = new WeakMap<object, ReturnType<ChannelKeys['ring']['prepareExport']>['commitToken']>();
  let fail = true;
  const deps = {
    currentWallet: () => W, generation: () => 1, log: () => {},
    ensureBackupKey: async () => ({ key: new Uint8Array(32).fill(3), wallet: W }),
    snapshot: () => { const p = keys.ring.prepareExport(); const kr = { conv: {}, chan: p.chan }; tokens.set(kr, p.commitToken); return kr; },
    hasKeys: () => !keys.empty,
    commit: (kr: object) => { keys.ring.commitExport(tokens.get(kr)!); },
    classifySnapshotError: classifyVaultExportError,
    isEmpty: () => false,
    seal: (_k: Uint8Array, kr: unknown) => kr,
    publish: async () => { if (fail) throw new Error('API error (503)'); },
    canPublish: () => true,
    markSeen: () => {},
  };
  assert.equal(await runPublish(deps), 'failed');
  assert.equal(keys.primary(SH, 2)!.persisted, false, 'nothing marked persisted after a failed publish');
  fail = false;
  assert.equal(await runPublish(deps), 'published');
  assert.equal(keys.primary(SH, 2)!.persisted, true);
  assert.equal(new ChannelKeys(() => {}).empty, true, 'cheap emptiness check');
});

test('prune defaults: node-served only; the ladder goes nodeServed → one flooded channel\'s member wraps → restored alternates → restored primaries', () => {
  const keys = new ChannelKeys(() => {});
  const S2 = 'cd'.repeat(32);
  // 20 epochs per scope so the 16 newest are kept and the 4 oldest are candidates
  for (let e = 1; e <= 20; e++) keys.put(SH, e, key(e), { source: 'establish', pair: pair(e, key(e)), verified: true, final: true });
  keys.ring.importFromVault({ [`${SH}:1#alt5`]: key(101), [`${SH}:2`]: key(102) });
  keys.put(SH, 3, key(103), { source: 'fetch', pair: pair(3, key(103)), verified: true });
  for (let e = 1; e <= 20; e++) keys.put(S2, e, key(150 + e), { source: 'legacy' });
  const first = nextPrunePlan(keys)!;
  assert.equal(first.level, 'nodeServed');
  assert.deepEqual(
    [first.result.byClass.memberWraps.count, first.result.byClass.restoredAlternates.count, first.result.byClass.restoredPrimaries.count],
    [0, 0, 0], 'the default touches node-served keys only');
  const own = keys.ring.keysAt(SH, 1).length;
  applyPrune(keys, first);
  assert.equal(nextPrunePlan(keys, undefined)?.level, 'restoredAlternates', 'no member wraps here: next is restored alternates');
  const alt = planPrune(keys, 'restoredAlternates');
  assert.ok(alt.result.byClass.ownAlternatesAtRisk.count >= 1, 'the confirm warns about own outranked keys');
  applyPrune(keys, alt);
  assert.equal(nextPrunePlan(keys)?.level, 'restoredPrimaries', 'last resort only at the end');
  assert.ok(keys.ring.keysAt(SH, 1).length < own);
  assert.equal(keys.primary(SH, 1)!.key[0], 1, 'own keys are never pruned');
  // pruned keys are not re-imported this session
  keys.ring.importFromVault({ [`${SH}:1#alt5`]: key(101) });
  assert.ok(!keys.ring.keysAt(SH, 1).some((x) => x[0] === 101));
});

test('prune memberWraps: only the most flooded channel is offered', () => {
  const keys = new ChannelKeys(() => {}, undefined, { maxMemberEpochsPerScope: 4096 });
  const S2 = 'cd'.repeat(32);
  const wrapAt = (scope: string, scopeBytes: Uint8Array, e: number, b: number) => keys.put(scope, e, key(b), {
    source: 'wrap', pair: { keyTs: 1, commitment: computeKeyCommitment(scopeBytes, e, 1, key(b)) }, verified: true, maxEpoch: 1000,
  });
  const S2B = Uint8Array.from(Buffer.from(S2, 'hex'));
  for (let e = 1; e <= 20; e++) wrapAt(SH, SCOPE, e, e);
  for (let e = 1; e <= 40; e++) wrapAt(S2, S2B, e, 100 + e);
  const plan = planPrune(keys, 'memberWraps');
  assert.deepEqual(plan.scopes, [S2]);
  assert.equal(plan.result.byClass.memberWraps.count, 24);
  applyPrune(keys, plan);
  assert.equal(keys.ring.epochs(SH).length, 20, 'the other channel is untouched');
});

// --- audit r100 -----------------------------------------------------------------------

test('W3: early use only with a COMPLETE, non-empty member set of just us', () => {
  assert.equal(earlyUseAlone([{ target: W }], false, W), true);
  assert.equal(earlyUseAlone([{ target: W }], true, W), false, 'incomplete proofs never prove "alone"');
  assert.equal(earlyUseAlone([], false, W), false, 'an empty set proves nothing');
  assert.equal(earlyUseAlone([{ target: W }, { target: OTHER }], false, W), false);
});

test('M22: rotationBase honours confirmedOnly (FINAL) — a trusted non-final key never counts as final', () => {
  const keys = new ChannelKeys(() => {});
  keys.put(SH, 3, key(3), { source: 'establish', pair: pair(3, key(3)), verified: true, final: true });
  keys.put(SH, 5, key(5), { source: 'establish', pair: pair(5, key(5)), verified: true });
  assert.equal(rotationBase(keys, SH, true, 1000), 3);
  assert.equal(rotationBase(keys, SH, false, 1000), 5);
});

test('M25: an export prepared for one generation cannot be committed after a switch (nothing marked persisted)', () => {
  let gen = 1;
  const keys = new ChannelKeys(() => {}, () => gen);
  keys.put(SH, 2, key(2), { source: 'establish', pair: pair(2, key(2)), verified: true, final: true, generation: 1 });
  const p = keys.ring.prepareExport(1);
  gen = 2;
  assert.throws(() => keys.ring.commitExport(p.commitToken, 1), (e: unknown) => e instanceof ChannelKeyringError && e.code === 'stale');
  // the switch reset wipes the keyring (channelCrypto `clearKeysOnSwitch`): the token is void then
  keys.clear();
  assert.throws(() => keys.ring.commitExport(p.commitToken, 2), ChannelKeyringError, 'nor after the switch reset with the CURRENT generation');
});

test('a channel that does not rotate keeps an arbitrated key, whatever this device holds', () => {
  assert.equal(keepsLatestKey({ rotateAllowed: false, latestState: 'arbitrated' }), true);
  for (const latestState of ['legacy', 'none', null] as const) {
    assert.equal(keepsLatestKey({ rotateAllowed: false, latestState }), false, String(latestState));
  }
  assert.equal(keepsLatestKey({ rotateAllowed: true, latestState: 'arbitrated' }), false, 'private channels rotate');

  // Legacy key held at 5, the channel moved on to an arbitrated 6 that did not reach us.
  const keys = new ChannelKeys(() => {}, () => 1);
  let gateAsked = 0;
  const plan = (moveAllowed: boolean) => decideSend({
    keys, scopeHex: SH, best: { epoch: 5, legacy: true }, check: 'legacy', effFloor: 0, nodeHighest: 6,
    moveAllowed, busy: false, highestSeen: 0, gateOk: () => { gateAsked++; return true; },
  });
  assert.deepEqual(plan(false), { kind: 'wait' });
  assert.equal(gateAsked, 0);
  assert.deepEqual(plan(true), { kind: 'move', target: 7 }, 'what must not happen there');
});

test('waitReason: re-keying while this device works on it, elsewhere only for a kept key that is missing here', () => {
  const i = { keepsKey: true, canEstablish: true, busy: false, legacy: false, check: null };
  assert.equal(waitReason(i), 'elsewhere', 'no key at all');
  assert.equal(waitReason({ ...i, check: 'unverified' }), 'elsewhere', 'only a backup copy');
  assert.equal(waitReason({ ...i, check: 'legacy', legacy: true }), 'elsewhere', 'only an older legacy key');
  assert.equal(waitReason({ ...i, busy: true }), 'rekeying');
  assert.equal(waitReason({ ...i, check: 'unavailable' }), 'waiting', 'our own key, node cannot confirm it now');
  assert.equal(waitReason({ ...i, keepsKey: false }), 'waiting');
  assert.equal(waitReason({ ...i, canEstablish: false }), 'waiting');
});

test('useOlder: a newer epoch that is not final yet does not stop sending in a channel that does not rotate', () => {
  const keys = new ChannelKeys(() => {}, () => 1);
  const k5 = key(5);
  assert.equal(keys.put(SH, 5, k5, { source: 'establish', verified: true, final: true, pair: pair(5, k5), generation: 1 }), 'stored');
  const plan = (useOlder: boolean, check: KeyCheck = 'unconfirmed') => decideSend({
    keys, scopeHex: SH, best: { epoch: 6, legacy: false }, check, effFloor: 0, nodeHighest: 6,
    moveAllowed: false, busy: false, highestSeen: 0, useOlder, gateOk: () => true,
  });
  const p = plan(true);
  assert.equal(p.kind, 'send');
  if (p.kind === 'send') assert.equal(p.epoch, 5);
  assert.equal(plan(true, 'mismatch').kind, 'send');
  assert.equal(plan(false).kind, 'adopt', 'a channel that rotates waits for the new key');
  // Nothing older to use, or the node refused it: adopt.
  keys.checks.markLost(SH, 5, k5);
  assert.deepEqual(plan(true), { kind: 'adopt', epoch: 6, drop: false });
});
