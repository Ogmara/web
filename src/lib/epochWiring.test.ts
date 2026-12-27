/**
 * Wiring of the SDK's `establishEpochKey` (web 0.85.0 rewire): the REAL SDK
 * protocol runs against a local fake node that arbitrates one key per epoch
 * (lowest `(key_ts, key_commitment)` within a 120 s finality horizon), with a
 * fake clock. Covers concurrent establishment, account switch mid-establish,
 * restart-resume from the persisted epoch number, the escalation gate /
 * heal trigger, split + peer checks, node_lagging from authenticated epochs,
 * early use, and the rotation rule for public channels.
 * Run: node --conditions=browser --test src/lib/epochWiring.test.ts
 */
class MemStorage {
  private m = new Map<string, string>();
  getItem(k: string): string | null { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string): void { this.m.set(k, v); }
  removeItem(k: string): void { this.m.delete(k); }
  get length(): number { return this.m.size; }
  key(i: number): string | null { return [...this.m.keys()][i] ?? null; }
}
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeChannelScope,
  computeKeyCommitment,
  keyCommitmentToHex,
  keyCommitmentsEqual,
  KeyCommitmentConflictError,
  type KeyCommitmentInfo,
  type EpochKeyTarget,
  type VerifiedChannelKeyWrap,
  type PublishChannelKeyResult,
} from '@ogmara/sdk';
import { setWalletScope } from './walletScope.ts';
import { AccountChangedError, captureAccount, makeGuard, type AccountNow } from './privateCover.ts';
import { PRIVATE_CHANNEL_ID_FLOOR } from './privateInvite.ts';
import {
  EpochSession, runEstablish, establishWithFollowUps, collectPeerCommitments, rotationAllowed, shouldHeal,
  notePeerEvidence, CoalescingThrottle, FLOOR_ROTATION_GAP_MS,
  AccountScopedThrottle, readBodyCapped, parsePeerCommitment, PEER_BODY_MAX_BYTES,
  planRotation, withinNodeBound, peerHostAllowed,
  readEstablishing, writeEstablishing, clearEstablishing,
  type EpochIO, type EstablishParams,
} from './epochWiring.ts';

const NET = 'testnet';
const CH = PRIVATE_CHANNEL_ID_FLOOR + 7; // private-range id
const SCOPE = computeChannelScope(CH);
const A = 'klv1' + 'q'.repeat(58);
const B = 'klv1' + 'p'.repeat(58);
const DEV_A = 'aa'.repeat(32);
const DEV_B = 'bb'.repeat(32);
const FINALITY = 120_000;

// --- Fake clock -----------------------------------------------------------------------
let t = 0;
const now = () => t;
const sleep = async (ms: number) => {
  t += Math.max(1, ms);
  await new Promise((r) => setImmediate(r));
};

// --- Fake arbitrating node --------------------------------------------------------------
interface Winner { keyTs: number; c: Uint8Array; author: string; recordedAt: number }
interface Wrap { key: Uint8Array; keyTs: number; c: Uint8Array; author: string }
class FakeNode {
  epochs = new Map<number, { legacy?: boolean; winner?: Winner; wraps: Map<string, Wrap> }>();
  publishes: { author: string; target: string; epoch: number }[] = [];
  private slot(epoch: number) {
    let e = this.epochs.get(epoch);
    if (!e) { e = { wraps: new Map() }; this.epochs.set(epoch, e); }
    return e;
  }
  publish(author: string, tg: EpochKeyTarget, key: Uint8Array, keyTs: number, epoch: number): PublishChannelKeyResult {
    this.publishes.push({ author, target: tg.target, epoch });
    const c = computeKeyCommitment(SCOPE, epoch, keyTs, key);
    const e = this.slot(epoch);
    const w = e.winner;
    const better = !w || keyTs < w.keyTs || (keyTs === w.keyTs && Buffer.compare(Buffer.from(c), Buffer.from(w.c)) < 0);
    const same = !!w && w.keyTs === keyTs && keyCommitmentsEqual(w.c, c);
    if (!same) {
      if (w && (!better || t - w.recordedAt >= FINALITY)) {
        throw new KeyCommitmentConflictError(
          { key_commitment: keyCommitmentToHex(w.c), key_ts: w.keyTs, author: w.author, msg_id: '', final: t - w.recordedAt >= FINALITY },
          'arbitrated', epoch,
        );
      }
      e.winner = { keyTs, c, author, recordedAt: t };
      e.wraps.clear(); // the superseded loser's wraps are deleted
    }
    const k = `${tg.target}:${tg.deviceId}`;
    if (e.wraps.has(k)) return { status: 'already_present' };
    e.wraps.set(k, { key: key.slice(), keyTs, c, author });
    return { status: 'stored' };
  }
  info(epoch?: number): KeyCommitmentInfo {
    const ep = epoch ?? Math.max(0, ...this.epochs.keys());
    const e = this.epochs.get(ep);
    const base = { channel_id: CH, epoch: ep, finality_ms: FINALITY };
    if (!e || (!e.winner && !e.legacy)) return { ...base, state: 'none', final: false };
    if (e.legacy) return { ...base, state: 'legacy', final: true };
    const w = e.winner!;
    return {
      ...base, state: 'arbitrated', key_commitment: keyCommitmentToHex(w.c), key_ts: w.keyTs,
      author: w.author, recorded_at: w.recordedAt, final: t - w.recordedAt >= FINALITY,
    };
  }
  ownWrap(epoch: number, target: string, deviceId: string): VerifiedChannelKeyWrap | null {
    const w = this.epochs.get(epoch)?.wraps.get(`${target}:${deviceId}`);
    if (!w) return null;
    return { key: w.key.slice(), keyCommitment: w.c.slice(), keyTs: w.keyTs, epoch, wallet: w.author, signer: w.author, msgId: 'm' };
  }
}

// --- Members ----------------------------------------------------------------------------
const targets: EpochKeyTarget[] = [
  { target: A, deviceId: DEV_A, encPub: new Uint8Array(32).fill(1) },
  { target: B, deviceId: DEV_B, encPub: new Uint8Array(32).fill(2) },
];
let keySeq = 0;
const newKey = () => {
  const k = new Uint8Array(32);
  k[0] = ++keySeq;
  k[31] = 7;
  return k;
};

interface Member { wallet: string; device: string; session: EpochSession; io: EpochIO; acct: AccountNow }
function member(wallet: string, device: string, node: FakeNode, over: Partial<EpochIO> = {}): Member {
  const acct: AccountNow = { wallet, scope: wallet, signer: { id: wallet }, generation: 1 };
  return {
    wallet, device, acct,
    session: new EpochSession(now, sleep),
    io: {
      getCommitment: async (e) => node.info(e),
      fetchOwnWrap: async (e) => node.ownWrap(e, wallet, device),
      isSelfBound: async () => true,
      listTargets: async () => targets,
      publish: async (tg, key, keyTs, e) => node.publish(wallet, tg, key, keyTs, e),
      peerCommitments: async () => [],
      newKey,
      log: () => {},
      ...over,
    },
  };
}
function params(m: Member, epoch: number, over: Partial<EstablishParams> = {}): EstablishParams {
  setWalletScope(m.wallet);
  const cap = captureAccount(m.acct)!;
  return {
    session: m.session, io: m.io, guard: makeGuard(cap, () => m.acct), channelId: CH, epoch,
    self: { wallet: m.wallet, deviceId: m.device, signingAddress: m.wallet, encPub: new Uint8Array(32) },
    network: NET, epochKnownToExist: false,
    ...over,
  };
}

let ls: MemStorage;
beforeEach(() => {
  ls = new MemStorage();
  (globalThis as unknown as { localStorage: Storage }).localStorage = ls as unknown as Storage;
  t = 10_000_000;
});

// --- Tests --------------------------------------------------------------------------------

test('two members establish the same epoch concurrently → ONE key, same pair, both confirmed', async () => {
  const node = new FakeNode();
  const a = member(A, DEV_A, node);
  const b = member(B, DEV_B, node);
  const [ra, rb] = await Promise.all([runEstablish(params(a, 2)), runEstablish(params(b, 2))]);
  assert.equal(ra.kind, 'key');
  assert.equal(rb.kind, 'key');
  if (ra.kind !== 'key' || rb.kind !== 'key') return;
  assert.ok(ra.confirmed && rb.confirmed, 'both wait for FINAL');
  assert.deepEqual([...ra.key.key], [...rb.key.key]);
  assert.equal(ra.key.keyTs, rb.key.keyTs);
  assert.ok(keyCommitmentsEqual(ra.key.keyCommitment, rb.key.keyCommitment));
  assert.equal([ra.adopted, rb.adopted].filter(Boolean).length, 1, 'exactly one established, the other adopted');
  const w = node.info(2);
  assert.equal(w.state, 'arbitrated');
  assert.equal(w.key_commitment, keyCommitmentToHex(ra.key.keyCommitment));
  // Both devices hold the winner.
  assert.deepEqual([...node.ownWrap(2, A, DEV_A)!.key], [...ra.key.key]);
  assert.deepEqual([...node.ownWrap(2, B, DEV_B)!.key], [...ra.key.key]);
});

test('account switch mid-establish: AccountChangedError, nothing published after the switch, pending zeroed on clear', async () => {
  const node = new FakeNode();
  let m!: Member;
  m = member(A, DEV_A, node, {
    listTargets: async () => {
      // the user switches to another account while targets are being resolved
      m.acct = { wallet: B, scope: B, signer: { id: 'other' }, generation: 2 };
      return targets;
    },
  });
  const p = params(m, 3);
  const before = node.publishes.length;
  await assert.rejects(runEstablish(p), AccountChangedError);
  const ownOnly = node.publishes.slice(before).filter((x) => x.target !== A);
  assert.equal(ownOnly.length, 0, 'no member was covered for the departed account');
  m.session.clear();
  assert.equal(m.session.pending.size, 0);
  await assert.rejects(runEstablish(params(m, 3)), AccountChangedError, 'a cleared session never runs again');
});

test('restart-resume: the persisted EPOCH NUMBER is resumed with the SAME pair after a crash after own publish', async () => {
  const node = new FakeNode();
  let crash = true;
  let m!: Member;
  m = member(A, DEV_A, node, {
    publish: async (tg, key, keyTs, e) => {
      if (crash && tg.target !== A) {
        // the app is killed right after our own-device publish
        m.acct = { ...m.acct, generation: m.acct.generation + 1 };
        throw new AccountChangedError('app killed');
      }
      return node.publish(A, tg, key, keyTs, e);
    },
  });
  await assert.rejects(runEstablish(params(m, 4)), AccountChangedError);
  const recorded = node.info(4);
  assert.equal(recorded.state, 'arbitrated');
  assert.equal(readEstablishing(NET, CH), 4, 'epoch number persisted (never the key)');
  assert.ok(!ls.getItem(`ogmara.chanEpochEstablishing::${A}`)!.includes('key'), 'no key material persisted');
  // "Restart": fresh memory (new session, new account capture), same storage.
  crash = false;
  m.session = new EpochSession(now, sleep);
  m.acct = { wallet: A, scope: A, signer: { id: A }, generation: 9 };
  const r = await runEstablish(params(m, readEstablishing(NET, CH)!));
  assert.equal(r.kind, 'key');
  if (r.kind !== 'key') return;
  assert.equal(r.adopted, false, 'our own key resumed, not a new one');
  assert.equal(keyCommitmentToHex(r.key.keyCommitment), recorded.key_commitment);
  assert.equal(r.key.keyTs, recorded.key_ts);
  assert.ok(node.ownWrap(4, B, DEV_B), 'the member not yet covered received it');
  assert.equal(readEstablishing(NET, CH), undefined, 'cleared after the terminal outcome');
});

test('escalation is gated: an undeliverable final winner rotates once, the next time is pending (escalation_gated)', async () => {
  const node = new FakeNode();
  // Someone else's FINAL winner at epoch 5 whose wrap never reaches us.
  const other = new Uint8Array(32).fill(9);
  node.publish(B, targets[1]!, other, t - 1, 5);
  t += FINALITY + 1;
  const m = member(A, DEV_A, node);
  const r = await establishWithFollowUps(params(m, 5, { options: { waitTimeoutMs: 5_000 } }), true);
  assert.equal(r.kind, 'key', 'escalated once into epoch 6 and established it');
  if (r.kind === 'key') assert.equal(r.key.epoch, 6);
  // Same situation again within 10 min: no second rotation.
  node.publish(B, targets[1]!, other, t - 1, 7);
  t += FINALITY + 1;
  const r2 = await establishWithFollowUps(params(m, 7, { options: { waitTimeoutMs: 5_000 } }), true);
  assert.equal(r2.kind, 'pending');
  assert.ok(node.info(8).state === 'none', 'no epoch 8 opened');
});

/** Someone else's FINAL winner at `epoch` whose wrap never reaches member A. */
function undeliverable(node: FakeNode, epoch: number): void {
  node.publish(B, targets[1]!, new Uint8Array(32).fill(9), t - 1, epoch);
  t += FINALITY + 1;
}
const quick = { options: { waitTimeoutMs: 5_000 } };

test('keepKey: an undeliverable winner is kept (elsewhere), nothing published, the gate not spent', async () => {
  const node = new FakeNode();
  undeliverable(node, 5);
  const m = member(A, DEV_A, node);
  const before = node.publishes.length;
  const r = await establishWithFollowUps(params(m, 5, { ...quick, keepKey: true }), true);
  assert.deepEqual(r, { kind: 'issue', issue: 'elsewhere', reason: 'escalate', epoch: 5 });
  assert.equal(node.publishes.length, before);
  assert.equal(node.info(6).state, 'none');
  assert.equal(readEstablishing(NET, CH), undefined, 'not resumed later');
  assert.equal(m.session.gate.tryEscalate(CH), true, 'a confirmed move still has the slot');
});

test('keepKey + replaceEpoch: the confirmed epoch is replaced, a later one is not', async () => {
  const node = new FakeNode();
  undeliverable(node, 5);
  const m = member(A, DEV_A, node);
  const r = await establishWithFollowUps(params(m, 5, { ...quick, keepKey: true, replaceEpoch: 5 }), true);
  assert.equal(r.kind, 'key');
  if (r.kind === 'key') assert.equal(r.key.epoch, 6);
  // Someone else wins the race for epoch 6: that key stays.
  const node2 = new FakeNode();
  undeliverable(node2, 5);
  undeliverable(node2, 6);
  const m2 = member(A, DEV_A, node2);
  const before = node2.publishes.length;
  const r2 = await establishWithFollowUps(params(m2, 5, { ...quick, keepKey: true, replaceEpoch: 5 }), true);
  assert.deepEqual(r2, { kind: 'issue', issue: 'elsewhere', reason: 'escalate', epoch: 6 });
  assert.equal(node2.publishes.length, before);
});

test('keepKey: a legacy epoch is still left', async () => {
  const node = new FakeNode();
  node.epochs.set(5, { legacy: true, wraps: new Map() });
  const m = member(A, DEV_A, node);
  const r = await establishWithFollowUps(params(m, 5, { keepKey: true }), true);
  assert.equal(r.kind, 'key');
  if (r.kind === 'key') assert.equal(r.key.epoch, 6);
});

test('EpochSession.idle waits for the running establishment and its queued follow-up', async () => {
  const s = new EpochSession(now, sleep);
  await s.idle(CH); // nothing runs
  const done: number[] = [];
  const releases: (() => void)[] = [];
  const work = async (e: number) => { await new Promise<void>((r) => { releases.push(r); }); done.push(e); };
  void s.run(CH, 1, work);
  void s.run(CH, 2, work);
  let idle = false;
  const p = s.idle(CH).then(() => { idle = true; });
  releases[0]!();
  await new Promise((r) => setImmediate(r));
  assert.equal(idle, false, 'the follow-up runs');
  releases[1]!();
  await p;
  assert.deepEqual(done, [1, 2]);
  assert.equal(s.busy(CH), false);
});

test('item C: a channel that may not rotate never follows up into a rotation', async () => {
  const node = new FakeNode();
  node.epochs.set(5, { legacy: true, wraps: new Map() });
  const m = member(A, DEV_A, node);
  const r = await establishWithFollowUps(params(m, 5), false);
  assert.equal(r.kind, 'issue');
  assert.equal(node.publishes.length, 0);
  assert.equal(rotationAllowed(1234, false), false, 'public id, no pin');
  assert.equal(rotationAllowed(1234, true), true, 'public-range id with a creator pin');
  assert.equal(rotationAllowed(CH, false), true, 'private-range id');
  assert.equal(rotationAllowed(Number.NaN, false), true, 'unclean id fails closed (private)');
});

test('legacy epoch with rotation allowed → gated follow-up into the next (arbitrated) epoch', async () => {
  const node = new FakeNode();
  node.epochs.set(5, { legacy: true, wraps: new Map() });
  const m = member(A, DEV_A, node);
  const r = await establishWithFollowUps(params(m, 5), true);
  assert.equal(r.kind, 'key');
  if (r.kind === 'key') assert.equal(r.key.epoch, 6);
  assert.equal(m.session.gate.tryEscalate(CH), false, 'the gate slot was consumed');
});

test('heal trigger: only a confirmed latest key on a channel that may rotate, once per 10 min, never while busy', async () => {
  const s = new EpochSession(now, sleep);
  const ok = { rotationAllowed: true, keyConfirmed: true, isLatestEpoch: true };
  assert.equal(shouldHeal(s, CH, { ...ok, rotationAllowed: false }), false);
  assert.equal(shouldHeal(s, CH, { ...ok, keyConfirmed: false }), false);
  assert.equal(shouldHeal(s, CH, { ...ok, isLatestEpoch: false }), false);
  assert.equal(shouldHeal(s, CH, ok), true);
  assert.equal(shouldHeal(s, CH, ok), false, 'garbage flood: gated');
  t += 10 * 60_000;
  assert.equal(shouldHeal(s, CH, ok), true, 'allowed again after 10 min');
  t += 10 * 60_000;
  let release!: () => void;
  const running = s.run(CH, 1, () => new Promise<void>((r) => { release = r; }));
  assert.equal(shouldHeal(s, CH, ok), false, 'never while an establishment runs');
  release();
  await running;
  s.clear();
  assert.equal(shouldHeal(s, CH, ok), false, 'cleared session');
});

test('split: another node holding a different FINAL winner → gated rotation (never confirmed)', async () => {
  const home = new FakeNode();
  const peer = new FakeNode();
  peer.publish(B, targets[1]!, new Uint8Array(32).fill(5), t - 10, 2);
  t += FINALITY + 1;
  const m = member(A, DEV_A, home, {
    peerCommitments: (e) => collectPeerCommitments(e, [async (ep) => peer.info(ep)]),
  });
  const r = await runEstablish(params(m, 2));
  assert.equal(r.kind, 'rotate');
  if (r.kind === 'rotate') {
    assert.equal(r.reason, 'split');
    assert.equal(r.gated, true);
  }
});

test('split in a channel that keeps its key: the user is offered a new one, and it reaches both nodes', async () => {
  const setup = () => {
    const [home, peer] = [new FakeNode(), new FakeNode()];
    peer.publish(B, targets[1]!, new Uint8Array(32).fill(5), t - 10, 2);
    t += FINALITY + 1;
    return member(A, DEV_A, home, { peerCommitments: (e) => collectPeerCommitments(e, [async (ep) => peer.info(ep)]) });
  };
  const kept = await establishWithFollowUps(params(setup(), 2, { keepKey: true }), true);
  assert.equal(kept.kind, 'issue');
  if (kept.kind === 'issue') {
    assert.equal(kept.issue, 'elsewhere', 'the notice with "Create a new key", not a dead end');
    assert.equal(kept.epoch, 2, 'what the user confirms replacing');
  }
  const replaced = await establishWithFollowUps(params(setup(), 2, { keepKey: true, replaceEpoch: 2 }), true);
  assert.equal(replaced.kind, 'key');
  if (replaced.kind === 'key') assert.equal(replaced.key.epoch, 3);
});

test('PEER RULE: 403/404 skip, 401/network/5xx fail; [] when none or all 403/404; answers win; throw only with no answer + a failure', async () => {
  const ans: KeyCommitmentInfo = { channel_id: CH, epoch: 2, state: 'none', final: false, finality_ms: FINALITY };
  const e404 = async () => { throw new Error('API error (404): not a member'); };
  const e403 = async () => { throw new Error('API error (403): x'); };
  const e401 = async () => { throw new Error('API error (401): bad auth'); };
  const e503 = async () => { throw new Error('API error (503): busy'); };
  const down = async () => { throw new Error('fetch failed'); };
  assert.deepEqual(await collectPeerCommitments(2, []), [], 'no peers');
  assert.deepEqual(await collectPeerCommitments(2, [e404, e403]), [], 'all-404 → [] (confirms)');
  await assert.rejects(collectPeerCommitments(2, [e404, down]), 'one 404 + one down → unconfirmed');
  assert.deepEqual(await collectPeerCommitments(2, [async () => ans, down]), [ans], 'one answer + one down → confirms');
  await assert.rejects(collectPeerCommitments(2, [e401]), '401 is a FAILURE, not "not here"');
  await assert.rejects(collectPeerCommitments(2, [e503]));
});

test('PEER RULE end-to-end: all-404 peers confirm; 404 + one down stays unconfirmed', async () => {
  const node1 = new FakeNode();
  const m1 = member(A, DEV_A, node1, {
    listTargets: async () => [targets[0]!],
    peerCommitments: (e) => collectPeerCommitments(e, [
      async () => { throw new Error('API error (404): x'); },
      async () => { throw new Error('API error (404): y'); },
    ]),
  });
  const r1 = await runEstablish(params(m1, 1));
  assert.equal(r1.kind, 'key');
  if (r1.kind === 'key') assert.equal(r1.confirmed, true);
  const node2 = new FakeNode();
  const m2 = member(A, DEV_A, node2, {
    listTargets: async () => [targets[0]!],
    peerCommitments: (e) => collectPeerCommitments(e, [
      async () => { throw new Error('API error (404): x'); },
      async () => { throw new Error('fetch failed'); },
    ]),
  });
  const r2 = await runEstablish(params(m2, 1, { options: { maxTotalMs: 200_000 } }));
  assert.notEqual(r2.kind, 'key', 'never confirmed while the only real peer is unreachable');
});

test('M8: a peer saying "none" (or answering another epoch) is NOT evidence; a commitment for the asked epoch is', () => {
  const s = new EpochSession(now, sleep);
  const base = { channel_id: CH, final: false, finality_ms: FINALITY };
  notePeerEvidence(s, CH, 9, [{ ...base, epoch: 9, state: 'none' }]);
  assert.equal(s.highestSeen(CH), 0);
  notePeerEvidence(s, CH, 3, [{ ...base, epoch: 50, state: 'arbitrated', key_commitment: '11'.repeat(32), key_ts: 1 }]);
  assert.equal(s.highestSeen(CH), 0, 'answer for a different epoch ignored');
  notePeerEvidence(s, CH, 4, [{ ...base, epoch: 4, state: 'arbitrated', key_commitment: '11'.repeat(32), key_ts: 1 }]);
  assert.equal(s.highestSeen(CH), 4);
});

test('M17: follow-up rotations are capped (even with a gate that always allows)', async () => {
  const node = new FakeNode();
  for (let e = 5; e <= 20; e++) node.epochs.set(e, { legacy: true, wraps: new Map() });
  const m = member(A, DEV_A, node);
  (m.session as unknown as { gate: { tryEscalate: () => boolean } }).gate = { tryEscalate: () => true };
  const asked: number[] = [];
  const io = m.io;
  m.io = { ...io, getCommitment: async (e) => { if (e !== undefined) asked.push(e); return node.info(e); } };
  const r = await establishWithFollowUps(params(m, 5), true);
  assert.equal(r.kind, 'pending');
  if (r.kind === 'pending') assert.match(r.reason, /^follow_up_cap/);
  assert.ok(Math.max(...asked) <= 7, `at most 2 follow-ups (asked ${[...new Set(asked)].join(',')})`);
  assert.equal(node.publishes.length, 0);
});

test('N3: a higher epoch requested while one runs is queued as ONE follow-up (highest wins), lower ones join', async () => {
  const s = new EpochSession(now, sleep);
  const ran: number[] = [];
  let release!: () => void;
  const first = s.run(CH, 2, async (e) => { ran.push(e); await new Promise<void>((r) => { release = r; }); return e; });
  const joined = s.run(CH, 2, async (e) => { ran.push(-e); return e; });
  void s.run(CH, 3, async (e) => { ran.push(e); return e; });
  void s.run(CH, 5, async (e) => { ran.push(e); return e; });
  void s.run(CH, 4, async (e) => { ran.push(e); return e; });
  assert.equal(joined, first, 'same or lower epoch joins the running one');
  assert.equal(s.busy(CH), true);
  release();
  await first;
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(ran, [2, 5], 'exactly one follow-up, at the highest requested epoch');
  assert.equal(s.busy(CH), false);
  // a cleared session never starts the queued follow-up
  const s2 = new EpochSession(now, sleep);
  let rel2!: () => void;
  const p2 = s2.run(CH, 1, () => new Promise<void>((r) => { rel2 = r; }));
  let started = false;
  void s2.run(CH, 9, async () => { started = true; });
  s2.clear();
  rel2();
  await p2;
  await new Promise((r) => setImmediate(r));
  assert.equal(started, false);
});

test('floor throttle: one rotation per 60 s per channel; requests inside the gap collapse to one deferred run at the highest floor', () => {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const th = new CoalescingThrottle(now, FLOOR_ROTATION_GAP_MS, (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, () => {});
  const runs: number[] = [];
  assert.equal(th.request(CH, 2, (v) => runs.push(v)), 'run');
  assert.equal(th.request(CH, 3, (v) => runs.push(v)), 'deferred');
  assert.equal(th.request(CH, 7, (v) => runs.push(v)), 'deferred');
  assert.equal(th.request(CH, 4, (v) => runs.push(v)), 'deferred');
  assert.equal(timers.length, 1, 'one timer');
  assert.deepEqual(runs, [2]);
  t += FLOOR_ROTATION_GAP_MS;
  timers[0]!.fn();
  assert.deepEqual(runs, [2, 7]);
  assert.equal(th.request(CH, 8, (v) => runs.push(v)), 'deferred', 'spacing counts from the deferred run');
  th.clear();
  t += FLOOR_ROTATION_GAP_MS;
  assert.equal(th.request(CH, 9, (v) => runs.push(v)), 'run');
});

test('node_lagging: a node with no state for an epoch we DECRYPTED creates no key there', async () => {
  const node = new FakeNode();
  node.publish(B, targets[1]!, new Uint8Array(32).fill(3), t, 1); // node knows epoch 1 only
  t += FINALITY + 1;
  const m = member(A, DEV_A, node);
  m.session.noteAuthEpoch(CH, 4); // we decrypted messages at epoch 4 elsewhere
  const before = node.publishes.length;
  const r = await runEstablish(params(m, 3));
  assert.equal(r.kind, 'rotate');
  if (r.kind === 'rotate') {
    assert.equal(r.reason, 'node_lagging');
    assert.equal(r.nextEpoch, 5);
  }
  assert.equal(node.publishes.length, before, 'no key created at the lagging epoch');
});

test('early use: only our OWN first key, before finality; rotations never get it', async () => {
  const node = new FakeNode();
  const m = member(A, DEV_A, node, { listTargets: async () => [targets[0]!] });
  let early: { epoch: number; keyTs: number } | null = null;
  let earlyAt = 0;
  const r = await runEstablish(params(m, 1, {
    onEarlyKey: (k) => { early = { epoch: k.epoch, keyTs: k.keyTs }; earlyAt = t; },
  }));
  assert.equal(r.kind, 'key');
  assert.ok(early, 'the early key was handed out');
  assert.ok(earlyAt - early!.keyTs < FINALITY, 'before the key was final');
  // A follow-up rotation drops the early hook.
  const node2 = new FakeNode();
  node2.epochs.set(1, { legacy: true, wraps: new Map() });
  const m2 = member(A, DEV_A, node2, { listTargets: async () => [targets[0]!] });
  let fired = false;
  const r2 = await establishWithFollowUps(params(m2, 1, { onEarlyKey: () => { fired = true; } }), true);
  assert.equal(r2.kind, 'key');
  assert.equal(fired, false);
});

test('persisted establishing epoch: per wallet scope, guard before write, clear only the same epoch', () => {
  setWalletScope(A);
  const acct: AccountNow = { wallet: A, scope: A, signer: { id: A }, generation: 1 };
  const guard = makeGuard(captureAccount(acct)!, () => acct);
  writeEstablishing(NET, CH, 3, guard);
  assert.equal(readEstablishing(NET, CH), 3);
  clearEstablishing(NET, CH, 2, guard);
  assert.equal(readEstablishing(NET, CH), 3, 'an older epoch does not clear a newer one');
  clearEstablishing(NET, CH, 3, guard);
  assert.equal(readEstablishing(NET, CH), undefined);
  setWalletScope(B);
  assert.equal(readEstablishing(NET, CH), undefined, 'another account never sees it');
  const moved = makeGuard(captureAccount(acct)!, () => ({ ...acct, generation: 2 }));
  assert.throws(() => writeEstablishing(NET, CH, 5, moved), AccountChangedError);
  writeEstablishing('Bad Net!', CH, 5, guard);
  assert.equal(readEstablishing('Bad Net!', CH), undefined, 'unusable network name: nothing stored');
});

test('strict policy at the node: a rival pair at a FINAL epoch is refused (409), never covered over', async () => {
  const node = new FakeNode();
  const m = member(A, DEV_A, node);
  const r = await runEstablish(params(m, 2));
  assert.equal(r.kind, 'key');
  assert.throws(() => node.publish(B, targets[0]!, new Uint8Array(32).fill(8), 1, 2), KeyCommitmentConflictError);
});

test('early use is never handed an ADOPTED key (someone else\'s, not yet final)', async () => {
  const node = new FakeNode();
  // B's key is the node's (not yet final) winner and A's slot already holds it.
  const bk = new Uint8Array(32).fill(6);
  node.publish(B, targets[0]!, bk, t - 5, 1);
  const m = member(A, DEV_A, node);
  let fired = false;
  const r = await runEstablish(params(m, 1, { onEarlyKey: () => { fired = true; } }));
  assert.equal(r.kind, 'key');
  if (r.kind === 'key') assert.equal(r.adopted, true);
  assert.equal(fired, false);
});

test('E3/E4: an account switch cancels deferred floor rotations, and a stale one that still fires never runs', () => {
  const timers: Array<{ fn: () => void; cleared: boolean }> = [];
  const make = () => new CoalescingThrottle(now, FLOOR_ROTATION_GAP_MS,
    (fn) => { const h = { fn, cleared: false }; timers.push(h); return h; },
    (h) => { (h as { cleared: boolean }).cleared = true; });
  const th = new AccountScopedThrottle(make);
  const runs: string[] = [];
  assert.equal(th.request(CH, 2, () => runs.push('A:2')), 'run');
  assert.equal(th.request(CH, 5, () => runs.push('A:5')), 'deferred');
  th.reset(); // switch to account B
  assert.equal(timers[0]!.cleared, true, 'E3: deferred timer cancelled');
  timers[0]!.fn(); // a timer that fired anyway
  assert.deepEqual(runs, ['A:2'], 'E4: the old account\'s floor never rotates under the new account');
  assert.equal(th.request(CH, 3, () => runs.push('B:3')), 'run', 'fresh history for the new account');
  assert.deepEqual(runs, ['A:2', 'B:3']);
});

test('peer body: the byte cap is enforced WHILE streaming; F5: only the asked channel + epoch is an answer', async () => {
  const big = new ReadableStream<Uint8Array>({
    pull(c) { c.enqueue(new Uint8Array(4096)); }, // endless
  });
  await assert.rejects(readBodyCapped(big, PEER_BODY_MAX_BYTES), /exceeds/);
  assert.equal(await readBodyCapped(new Response('{"a":1}').body, PEER_BODY_MAX_BYTES), '{"a":1}');
  assert.equal(await readBodyCapped(null, 10), '');
  const ok = { channel_id: CH, epoch: 4, state: 'arbitrated', key_commitment: '11'.repeat(32), key_ts: 5, final: true, finality_ms: FINALITY };
  assert.equal(parsePeerCommitment(JSON.stringify(ok), CH, 4).epoch, 4);
  assert.throws(() => parsePeerCommitment(JSON.stringify({ ...ok, epoch: 5 }), CH, 4), /malformed/, 'F5: other epoch');
  assert.throws(() => parsePeerCommitment(JSON.stringify({ ...ok, channel_id: CH + 1 }), CH, 4), /malformed/, 'other channel');
  assert.throws(() => parsePeerCommitment('not json', CH, 4), /malformed/);
  // a malformed peer answer is a FAILURE under the peer rule
  await assert.rejects(collectPeerCommitments(4, [async () => parsePeerCommitment(JSON.stringify({ ...ok, epoch: 9 }), CH, 4)]));
});

test('UNIFIED GUARD: an establish plan beyond nodeHighest + 256 is refused locally — nothing persisted or published', async () => {
  const node = new FakeNode();
  node.publish(B, targets[1]!, new Uint8Array(32).fill(3), t, 5); // node highest = 5
  const before = node.publishes.length;
  const m = member(A, DEV_A, node);
  const r = await runEstablish(params(m, 5 + 257));
  assert.deepEqual(r, { kind: 'issue', issue: 'node', reason: 'epoch_beyond_node_bound' });
  assert.equal(node.publishes.length, before);
  assert.equal(readEstablishing(NET, CH), undefined);
  assert.equal(withinNodeBound(261, 5), true);
  assert.equal(withinNodeBound(262, 5), false);
});

test('UNIFIED GUARD: a hostile node-supplied floor (100000 on a private channel) is never trusted', () => {
  assert.deepEqual(planRotation({ floor: 100000, verifiedBase: 3, nodeHighest: 5, nodeState: 'arbitrated' }), { kind: 'blocked' });
  assert.deepEqual(planRotation({ floor: 6, verifiedBase: 3, nodeHighest: 5, nodeState: 'arbitrated' }), { kind: 'establish', target: 6 });
  assert.deepEqual(planRotation({ floor: 5, verifiedBase: 3, nodeHighest: 5, nodeState: 'arbitrated' }), { kind: 'establish', target: 5 }, 'adopt an epoch someone opened');
  assert.deepEqual(planRotation({ floor: 3, verifiedBase: 3, nodeHighest: 5, nodeState: 'arbitrated' }), { kind: 'done' });
  assert.deepEqual(planRotation({ floor: 6, verifiedBase: 3, nodeHighest: 5, nodeState: 'arbitrated', persisted: 7 }), { kind: 'establish', target: 7 }, 'resume');
  assert.deepEqual(planRotation({ floor: 6, verifiedBase: 3, nodeHighest: 5, nodeState: 'arbitrated', persisted: 100000 }), { kind: 'blocked' }, 'a persisted epoch beyond the bound is not resumed');
  // a raw cached key never counts: only the verified base is an input
  assert.deepEqual(planRotation({ floor: 4, verifiedBase: 0, nodeHighest: 2, nodeState: 'arbitrated' }), { kind: 'establish', target: 4 });
});

test('PEER URL RULE: ::/96, 64:ff9b::/96, fec0::/10, other non-global v6, multicast v4 and trailing-dot hosts are rejected', () => {
  for (const bad of [
    'https://[::1.2.3.4]/', 'https://[::]/', 'https://[::1]/', 'https://[64:ff9b::a00:1]/', 'https://[fec0::1]/',
    'https://[fe80::1]/', 'https://[fd00::1]/', 'https://[ff02::1]/', 'https://[::ffff:10.0.0.1]/',
    'https://224.0.0.1/', 'https://239.255.255.250/', 'https://255.255.255.255/', 'https://node.example./',
    'ftp://node.example/', 'https://user:pw@node.example/', 'not a url',
  ]) assert.equal(peerHostAllowed(bad), false, bad);
  for (const good of ['https://node.example', 'https://203.0.113.7:8443', 'https://[2001:db8::1]/']) {
    assert.equal(peerHostAllowed(good), true, good);
  }
});
