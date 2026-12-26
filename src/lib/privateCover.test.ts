/**
 * Verify-before-cover (web 0.85.0): private channels cover only self + verified
 * members, fail closed, persist creator pin / seen removals per wallet scope,
 * and an account switch at any await publishes and persists nothing.
 * Run: node --conditions=browser --test src/lib/privateCover.test.ts
 */
class MemStorage {
  private m = new Map<string, string>();
  getItem(k: string): string | null { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string): void { this.m.set(k, v); }
  removeItem(k: string): void { this.m.delete(k); }
  get length(): number { return this.m.size; }
  key(i: number): string | null { return [...this.m.keys()][i] ?? null; }
  keys(): string[] { return [...this.m.keys()]; }
}
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceEncKeyRecord, FilterVerifiedMembersOptions, FilterVerifiedMembersResult } from '@ogmara/sdk';
import { setWalletScope, wipeWalletScope } from './walletScope.ts';
import {
  AccountChangedError, CoverDeferredError, captureAccount, isSameAccount, makeGuard, publishEach,
  resolveCoverTargets as resolveFull, makeMemberVerifier,
  getCreatorPin, loadSeenRemovals, pinCreatorIfAbsent, mergeSeenRemovals,
  isPrivateRangeId, privateHintFor, establishHint, coverAllowed, createSerialQueue,
  PRIVATE_COVER_THROTTLE_MS, PUBLIC_COVER_THROTTLE_MS, URGENT_COVER_MIN_GAP_MS,
  MAX_REMOVALS_PER_CHANNEL, MAX_REMOVAL_CHANNELS,
  type AccountNow, type CoverDeps, type CoverTarget,
} from './privateCover.ts';
import { PRIVATE_CHANNEL_ID_FLOOR } from './privateInvite.ts';

/** Most tests only look at the targets. */
const resolveCoverTargets = async (id: number, hint: boolean | undefined, d: CoverDeps) =>
  (await resolveFull(id, hint, d)).targets;

// Valid bech32 data chars only (no 1/b/i/o).
const SELF = 'klv1' + 'q'.repeat(58);
const OTHER = 'klv1' + 'p'.repeat(58);
const ALICE = 'klv1' + 'z'.repeat(58);
const MALLORY = 'klv1' + 'r'.repeat(58);
// The creator is NOT one of the verified members (M12: a pin must come from
// `res.creator`, never be confused with a verified wallet).
const CREATOR = 'klv1' + 'x'.repeat(58);
const NET = 'testnet';
const CH = 4242;

let ls: MemStorage;
let now: AccountNow;
const signerA = { id: 'signerA' };

beforeEach(() => {
  ls = new MemStorage();
  (globalThis as unknown as { localStorage: Storage }).localStorage = ls as unknown as Storage;
  setWalletScope(SELF);
  now = { wallet: SELF, scope: SELF, signer: signerA, generation: 1 };
});

/** Simulate a disconnect + connect of another wallet (what auth.ts does). */
function switchAccount(): void {
  setWalletScope(OTHER);
  now = { wallet: OTHER, scope: OTHER, signer: { id: 'signerB' }, generation: now.generation + 1 };
}

const key = (dev: string, extra: Partial<DeviceEncKeyRecord> = {}): DeviceEncKeyRecord => ({
  device_id: dev.padEnd(64, '0'),
  enc_pub: dev.padEnd(64, '1'),
  created_at: 1,
  ...extra,
});

interface Calls {
  filter: { wallets: string[]; opts: FilterVerifiedMembersOptions; seenAtCall: Map<string, number> }[];
  encKeys: string[];
}

function deps(over: Partial<CoverDeps> = {}, calls: Calls = { filter: [], encKeys: [] }): CoverDeps {
  const cap = captureAccount(now)!;
  return {
    self: SELF,
    guard: makeGuard(cap, () => now),
    log: () => {},
    listMembers: async () => [SELF, ALICE, MALLORY],
    resolveIsPrivate: async () => true,
    getNetwork: async () => NET,
    clientNetwork: () => NET,
    getEncKeys: async (a) => {
      calls.encKeys.push(a);
      return [key(a.slice(-4))];
    },
    filterVerified: async (_id, wallets, opts): Promise<FilterVerifiedMembersResult> => {
      calls.filter.push({ wallets, opts, seenAtCall: new Map(opts.seenRemovals ?? []) });
      // Even a verifier that wrote a LOWER value must not lower the stored cutoff.
      opts.seenRemovals?.set(MALLORY, 777);
      return {
        verified: wallets.filter((w) => w === ALICE),
        rejected: wallets.filter((w) => w !== ALICE).map((w) => ({ wallet: w, reason: 'removed' })),
        creator: CREATOR,
        creatorSource: opts.pinnedCreator ? 'pinned' : 'derived',
        incomplete: false,
      };
    },
    verifyBinding: async () => ({ status: 'bound' }),
    ...over,
  };
}

const wallets = (ts: CoverTarget[]) => [...new Set(ts.map((t) => t.target))].sort();

test('public channel: every listed member, no verification', async () => {
  const calls: Calls = { filter: [], encKeys: [] };
  const ts = await resolveCoverTargets(CH, false, deps({}, calls));
  assert.deepEqual(wallets(ts), [SELF, ALICE, MALLORY].sort());
  assert.equal(calls.filter.length, 0);
});

test('public channel: a leftover device address in the member list is no target (web 0.91.3)', async () => {
  const calls: Calls = { filter: [], encKeys: [] };
  const LEFTOVER = 'ogd1' + 'q'.repeat(58);
  const ts = await resolveCoverTargets(CH, false, deps({ listMembers: async () => [SELF, LEFTOVER, ALICE] }, calls));
  assert.deepEqual(wallets(ts), [SELF, ALICE].sort());
  assert.ok(!calls.encKeys.includes(LEFTOVER), 'its keys are not even asked for');
});

test('private channel: only self + verified members are covered (fail closed)', async () => {
  const calls: Calls = { filter: [], encKeys: [] };
  const ts = await resolveCoverTargets(CH, true, deps({}, calls));
  assert.deepEqual(wallets(ts), [SELF, ALICE].sort());
  // Self is never sent for verification; it is always included explicitly.
  assert.deepEqual(calls.filter[0]!.wallets, [ALICE, MALLORY]);
  assert.equal(calls.filter[0]!.opts.allowUnderivedCreator, false);
  assert.ok(!ts.some((t) => t.target === MALLORY), 'a rejected member is never a target');
});

test('self is covered even when the node omits it from the member list', async () => {
  const ts = await resolveCoverTargets(CH, true, deps({ listMembers: async () => [ALICE] }));
  assert.deepEqual(wallets(ts), [SELF, ALICE].sort());
});

test('a failed proof fetch covers nobody else', async () => {
  const ts = await resolveCoverTargets(CH, true, deps({
    filterVerified: async (_id, ws) => ({
      verified: [], rejected: ws.map((w) => ({ wallet: w, reason: 'fetch_failed:404' })), incomplete: true,
    }),
  }));
  assert.deepEqual(wallets(ts), [SELF]);
});

test('unknown channel type is looked up; still unknown defers instead of guessing', async () => {
  const calls: Calls = { filter: [], encKeys: [] };
  const ts = await resolveCoverTargets(CH, undefined, deps({ resolveIsPrivate: async () => true }, calls));
  assert.equal(calls.filter.length, 1);
  assert.deepEqual(wallets(ts), [SELF, ALICE].sort());
  // (CH is now pinned → sticky private; use a fresh channel for the unknown case.)
  await assert.rejects(resolveCoverTargets(CH + 1, undefined, deps({ resolveIsPrivate: async () => undefined })));
  const c2: Calls = { filter: [], encKeys: [] };
  await resolveCoverTargets(CH + 2, undefined, deps({ resolveIsPrivate: async () => false }, c2));
  assert.equal(c2.filter.length, 0, 'a resolved public channel is not verified');
});

test('a pinned channel is treated as private even when the caller says public', async () => {
  pinCreatorIfAbsent(NET, CH, CREATOR, () => {});
  const calls: Calls = { filter: [], encKeys: [] };
  await resolveCoverTargets(CH, false, deps({}, calls));
  assert.equal(calls.filter.length, 1);
});

test('creator is pinned when no pin was passed, then passed as pinnedCreator', async () => {
  const calls: Calls = { filter: [], encKeys: [] };
  await resolveCoverTargets(CH, true, deps({}, calls));
  assert.equal(calls.filter[0]!.opts.pinnedCreator, undefined);
  assert.equal(getCreatorPin(NET, CH), CREATOR);
  assert.notEqual(getCreatorPin(NET, CH), ALICE);
  await resolveCoverTargets(CH, true, deps({}, calls));
  assert.equal(calls.filter[1]!.opts.pinnedCreator, CREATOR);
  // Network-scoped: the same id on another network has no pin.
  assert.equal(getCreatorPin('mainnet', CH), undefined);
});

test('an existing pin is never overwritten', () => {
  assert.equal(pinCreatorIfAbsent(NET, CH, CREATOR, () => {}), true);
  assert.equal(pinCreatorIfAbsent(NET, CH, MALLORY, () => {}), false);
  assert.equal(getCreatorPin(NET, CH), CREATOR);
});

test('seen removals persist (merged, max ts) and are fed back to the verifier', async () => {
  mergeSeenRemovals(NET, CH, new Map([[MALLORY, 900], [ALICE, 5]]), () => {});
  const calls: Calls = { filter: [], encKeys: [] };
  await resolveCoverTargets(CH, true, deps({}, calls)); // fake sets MALLORY=777 (older)
  assert.equal(calls.filter[0]!.seenAtCall.get(MALLORY), 900);
  const after = loadSeenRemovals(NET, CH);
  assert.equal(after.get(MALLORY), 900, 'an older verdict never lowers the stored cutoff');
  assert.equal(after.get(ALICE), 5, 'entries absent from the new view are kept (merge, not replace)');
});

test('pin and removals are per wallet scope and wiped with it', async () => {
  await resolveCoverTargets(CH, true, deps());
  assert.equal(getCreatorPin(NET, CH), CREATOR);
  setWalletScope(OTHER);
  assert.equal(getCreatorPin(NET, CH), undefined, 'another account never sees the pin');
  assert.equal(loadSeenRemovals(NET, CH).size, 0);
  setWalletScope(SELF);
  wipeWalletScope(SELF);
  assert.equal(getCreatorPin(NET, CH), undefined, 'disconnect wipe clears the pin');
});

test('B2: invalid AND unbound enc keys are never wrapped to on a private channel', async () => {
  const logs: { step: string; data?: Record<string, unknown> }[] = [];
  const ts = await resolveCoverTargets(CH, true, deps({
    log: (step, data) => logs.push({ step, data }),
    getEncKeys: async (a) => (a === ALICE
      ? [key('aaa1', { bound: true }), key('aaa2', { bound: false }), key('aaa3', { bound: true, ts: 9 })]
      : [key('5e1f', { bound: true, ts: 1 })]),
    verifyBinding: async (r) => (r.device_id.startsWith('aaa1')
      ? { status: 'invalid', reason: 'bad_signature' }
      : r.bound === false ? { status: 'unbound' } : { status: 'bound' }),
  }));
  const alice = ts.filter((t) => t.target === ALICE).map((t) => t.deviceId.slice(0, 4));
  assert.deepEqual(alice, ['aaa3']);
  const l = logs.find((x) => x.step.includes('NOT wrapped'));
  assert.deepEqual([l?.data?.unbound, l?.data?.invalid], [1, 1]);
});

test('B2: an unbound row never shadows a bound row of the same device (public dedupe too)', async () => {
  const dev = 'dddd';
  const rows = [
    key(dev, { bound: true, ts: 5, created_at: 1, enc_pub: 'b'.repeat(64) }),
    key(dev, { bound: false, created_at: 999, enc_pub: 'c'.repeat(64) }), // node-supplied newer created_at
  ];
  const pub = await resolveCoverTargets(CH, false, deps({ listMembers: async () => [ALICE], getEncKeys: async () => rows }));
  assert.equal(pub.find((t) => t.target === ALICE)!.encPub, 'b'.repeat(64));
  const priv = await resolveCoverTargets(CH, true, deps({
    listMembers: async () => [ALICE], getEncKeys: async (a) => (a === ALICE ? rows : []),
    verifyBinding: async (r) => (r.bound ? { status: 'bound' } : { status: 'unbound' }),
  }));
  assert.equal(priv.find((t) => t.target === ALICE)!.encPub, 'b'.repeat(64));
});

test('B2: among bound rows the newest SIGNED ts wins, deterministically', async () => {
  const rows = [
    key('eeee', { bound: true, ts: 7, created_at: 100, enc_pub: 'a'.repeat(64) }),
    key('eeee', { bound: true, ts: 8, created_at: 1, enc_pub: 'f'.repeat(64) }),
  ];
  for (const order of [rows, [...rows].reverse()]) {
    const ts = await resolveCoverTargets(CH, true, deps({
      listMembers: async () => [ALICE], getEncKeys: async (a) => (a === ALICE ? order : []),
    }));
    assert.equal(ts.find((t) => t.target === ALICE)!.encPub, 'f'.repeat(64));
  }
});

test('B1: a private-range id ALWAYS verifies, even when the caller/node says public', async () => {
  const PCH = PRIVATE_CHANNEL_ID_FLOOR + 77;
  for (const hint of [false, undefined]) {
    const calls: Calls = { filter: [], encKeys: [] };
    await resolveCoverTargets(PCH, hint, deps({ resolveIsPrivate: async () => false }, calls));
    assert.equal(calls.filter.length, 1, `hint=${hint}`);
  }
  // Not a clean public id (NaN / unsafe / negative) counts as private too.
  assert.equal(isPrivateRangeId(Number.NaN), true);
  assert.equal(isPrivateRangeId(-1), true);
  assert.equal(isPrivateRangeId(2 ** 60), true);
  assert.equal(isPrivateRangeId(PRIVATE_CHANNEL_ID_FLOOR), true);
  assert.equal(isPrivateRangeId(PRIVATE_CHANNEL_ID_FLOOR - 1), false);
});

test('B1/M14: privateHintFor — private-range forced true; else only a usable record decides', () => {
  const P = 2;
  assert.equal(privateHintFor(PRIVATE_CHANNEL_ID_FLOOR, true, 0, P), true);
  assert.equal(privateHintFor(PRIVATE_CHANNEL_ID_FLOOR, false, undefined, P), true);
  assert.equal(privateHintFor(5, false, 0, P), undefined, 'stale/loading record');
  assert.equal(privateHintFor(5, true, undefined, P), undefined, 'no type');
  assert.equal(privateHintFor(5, true, 0, P), false);
  assert.equal(privateHintFor(5, true, 2, P), true);
});

test('M15/M16: establishHint — rotation ALWAYS verifies; seed follows the floor rule', () => {
  for (const h of [false, undefined, true]) assert.equal(establishHint('rotate', 5, h), true);
  assert.equal(establishHint('seed', 5, false), false);
  assert.equal(establishHint('seed', 5, undefined), undefined);
  assert.equal(establishHint('seed', PRIVATE_CHANNEL_ID_FLOOR, false), true);
});

test('W2/W3: throttle — 60 s private/unknown, 10 s public, urgent bounded to 5 s', () => {
  const t0 = 1_000_000;
  const last = { pass: t0, urgent: t0 };
  assert.equal(coverAllowed(t0 + PUBLIC_COVER_THROTTLE_MS, last, false, false), true);
  assert.equal(coverAllowed(t0 + PUBLIC_COVER_THROTTLE_MS, last, true, false), false);
  assert.equal(coverAllowed(t0 + PUBLIC_COVER_THROTTLE_MS, last, undefined, false), false);
  assert.equal(coverAllowed(t0 + PRIVATE_COVER_THROTTLE_MS, last, true, false), true);
  assert.equal(coverAllowed(t0 + URGENT_COVER_MIN_GAP_MS - 1, last, true, true), false);
  assert.equal(coverAllowed(t0 + URGENT_COVER_MIN_GAP_MS, last, true, true), true);
});

test('W2: already-covered devices are skipped and their wallets are NOT re-verified', async () => {
  const calls: Calls = { filter: [], encKeys: [] };
  const ts = await resolveCoverTargets(CH, true, deps({
    isDone: (t) => t.target === MALLORY || t.target === SELF,
  }, calls));
  assert.deepEqual(calls.filter[0]!.wallets, [ALICE]);
  assert.deepEqual(wallets(ts), [ALICE]);
  const none: Calls = { filter: [], encKeys: [] };
  const empty = await resolveCoverTargets(CH, true, deps({ isDone: () => true }, none));
  assert.equal(none.filter.length, 0, 'nothing uncovered → no member-proofs call at all');
  assert.equal(empty.length, 0);
});

test('W3: an unknown type throws CoverDeferredError (caller keeps its throttle)', async () => {
  await assert.rejects(resolveCoverTargets(CH + 5, undefined, deps({ resolveIsPrivate: async () => undefined })),
    CoverDeferredError);
});

test('N3: an unusable network name fails closed (deferred), never silently unpinned', async () => {
  const calls: Calls = { filter: [], encKeys: [] };
  await assert.rejects(resolveCoverTargets(CH, true, deps({ getNetwork: async () => 'Bad Net!' }, calls)),
    CoverDeferredError);
  assert.equal(calls.filter.length, 0);
});

test('incomplete proofs are surfaced so the caller can schedule one retry', async () => {
  const r = await resolveFull(CH, true, deps({
    filterVerified: async (_id, ws) => ({
      verified: [], rejected: ws.map((w) => ({ wallet: w, reason: 'fetch_failed:429' })), incomplete: true,
    }),
  }));
  assert.equal(r.incomplete, true);
});

test('N4: the trace never carries member addresses (counts only)', async () => {
  const dump: string[] = [];
  await resolveCoverTargets(CH, true, deps({
    log: (step, data) => dump.push(step + JSON.stringify(data ?? {})),
    verifyBinding: async () => ({ status: 'unbound' }),
  }));
  const all = dump.join('\n');
  for (const w of [ALICE, MALLORY, CREATOR, SELF]) assert.ok(!all.includes(w), 'address leaked into trace');
});

test('W4: seen removals are capped per channel and LRU across channels', () => {
  const big = new Map<string, number>();
  const chars = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  for (let i = 0; i < MAX_REMOVALS_PER_CHANNEL + 40; i++) {
    const w = 'klv1' + chars[i % 32]!.repeat(56) + chars[Math.floor(i / 32) % 32]! + chars[(i * 7) % 32]!;
    big.set(w, 1000 + i);
  }
  const r = mergeSeenRemovals(NET, CH, big, () => {});
  assert.ok(r.droppedEntries >= 40);
  const kept = loadSeenRemovals(NET, CH);
  assert.ok(kept.size <= MAX_REMOVALS_PER_CHANNEL);
  assert.ok([...kept.values()].every((ts) => ts >= 1040), 'newest cutoffs kept');
  let evicted = 0;
  for (let c = 1; c <= MAX_REMOVAL_CHANNELS + 3; c++) {
    evicted += mergeSeenRemovals(NET, 10_000 + c, new Map([[MALLORY, c]]), () => {}).droppedChannels;
  }
  assert.ok(evicted >= 3);
  assert.equal(loadSeenRemovals(NET, 10_001).size, 0, 'least recently written channel evicted');
  assert.equal(loadSeenRemovals(NET, 10_000 + MAX_REMOVAL_CHANNELS + 3).get(MALLORY), MAX_REMOVAL_CHANNELS + 3);
});

test('member-proofs serial queue: one call at a time, a failure does not block the next', async () => {
  const q = createSerialQueue();
  let inFlight = 0;
  let maxInFlight = 0;
  const job = (fail = false) => q(async () => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    if (fail) throw new Error('429');
    return 1;
  });
  const results = await Promise.allSettled([job(), job(true), job(), job()]);
  assert.equal(maxInFlight, 1);
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
});

// --- Account switch ------------------------------------------------------------

test('guard: wallet, scope, signer or generation change is detected (A -> B -> A too)', () => {
  const cap = captureAccount(now)!;
  assert.equal(isSameAccount(cap, now), true);
  assert.equal(isSameAccount(cap, { ...now, signer: { id: 'other' } }), false);
  assert.equal(isSameAccount(cap, { ...now, scope: OTHER }), false);
  assert.equal(isSameAccount(cap, { ...now, generation: now.generation + 2 }), false, 'round trip');
  assert.equal(captureAccount({ ...now, scope: null }), null, 'mid-connect: nothing captured');
});

test('switch DURING verification: throws, persists nothing, publishes nothing', async () => {
  const published: unknown[] = [];
  const d = deps({
    filterVerified: async (_id, ws, opts) => {
      opts.seenRemovals?.set(MALLORY, 999);
      switchAccount(); // user switches wallets while member-proofs is in flight
      return { verified: ws, rejected: [], creator: CREATOR, creatorSource: 'derived', incomplete: false };
    },
  });
  // The same sequence channelCrypto runs: resolve targets, then publish each.
  await assert.rejects(
    (async () => {
      const ts = await resolveCoverTargets(CH, true, d);
      await publishEach(ts, d.guard, async (t) => t, async (e) => { published.push(e); }, () => {});
    })(),
    AccountChangedError,
  );
  assert.equal(published.length, 0);
  // Nothing written under either account.
  assert.equal(getCreatorPin(NET, CH), undefined); // scope is OTHER now
  setWalletScope(SELF);
  assert.equal(getCreatorPin(NET, CH), undefined);
  assert.equal(loadSeenRemovals(NET, CH).size, 0);
  assert.equal(ls.length, 0, 'no storage writes at all');
});

test('switch DURING an enc-key fetch: throws before any publish', async () => {
  const published: unknown[] = [];
  const d = deps({
    getEncKeys: async (a) => {
      if (a === ALICE) switchAccount();
      return [key(a.slice(-4))];
    },
  });
  await assert.rejects(
    (async () => {
      const ts = await resolveCoverTargets(CH, true, d);
      await publishEach(ts, d.guard, async (t) => t, async (e) => { published.push(e); }, () => {});
    })(),
    AccountChangedError,
  );
  assert.equal(published.length, 0);
});

test('switch between building and sending an envelope: that envelope is not sent, loop stops', async () => {
  const cap = captureAccount(now)!;
  const guard = makeGuard(cap, () => now);
  const sent: string[] = [];
  const done: string[] = [];
  await assert.rejects(
    publishEach(
      ['t1', 't2', 't3'],
      guard,
      async (t) => {
        if (t === 't2') switchAccount(); // signer changes while the envelope is being signed
        return `env-${t}`;
      },
      async (e) => { sent.push(e); },
      (t) => done.push(t),
    ),
    AccountChangedError,
  );
  assert.deepEqual(sent, ['env-t1']);
  assert.deepEqual(done, ['t1']);
});

test('scoped writes refuse after a switch (guard runs before the write)', () => {
  const cap = captureAccount(now)!;
  const guard = makeGuard(cap, () => now);
  switchAccount();
  assert.throws(() => pinCreatorIfAbsent(NET, CH, CREATOR, guard), AccountChangedError);
  assert.throws(() => mergeSeenRemovals(NET, CH, new Map([[MALLORY, 1]]), guard), AccountChangedError);
  assert.equal(ls.length, 0);
});

test('web: a node reporting another network than the client defers the cover (pins keyed by the client network)', async () => {
  const calls: Calls = { filter: [], encKeys: [] };
  pinCreatorIfAbsent(NET, CH, CREATOR, makeGuard(captureAccount(now)!, () => now));
  await assert.rejects(
    resolveCoverTargets(CH, true, deps({ getNetwork: async () => 'othernet' }, calls)),
    (e: unknown) => e instanceof CoverDeferredError && /network mismatch/.test((e as Error).message),
  );
  assert.equal(calls.filter.length, 0, 'nothing verified against a pin-less foreign network');
  assert.equal(calls.encKeys.length, 0);
});

test('member verifier: self always, public = listed members, private = filterVerified (memoized, fail closed)', async () => {
  const calls: Calls = { filter: [], encKeys: [] };
  const pub = makeMemberVerifier(CH, false, deps({}, calls));
  assert.equal(await pub(SELF), true);
  assert.equal(await pub(ALICE), true);
  assert.equal(await pub(CREATOR), false, 'not in the node list');
  assert.equal(calls.filter.length, 0, 'public: no member-proofs');

  const priv = makeMemberVerifier(CH, true, deps({}, calls));
  assert.equal(await priv(ALICE), true);
  assert.equal(await priv(ALICE), true);
  assert.equal(await priv(MALLORY), false, 'rejected by the verifier');
  assert.equal(calls.filter.length, 2, 'one verification per wallet, memoized');

  const failing = makeMemberVerifier(CH, true, deps({ filterVerified: async () => { throw new Error('503'); } }));
  assert.equal(await failing(ALICE), false, 'errors fail closed');
});

test('member verifier: an account switch mid-verification propagates (no verdict for the new account)', async () => {
  const v = makeMemberVerifier(CH, true, deps({
    listMembers: async () => { switchAccount(); return [SELF, ALICE]; },
  }));
  await assert.rejects(v(ALICE), AccountChangedError);
});
