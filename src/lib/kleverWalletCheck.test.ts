/**
 * Every transaction is signed and paid by the wallet connected in the app, never by
 * another account that happens to be selected in the Klever Extension.
 * Run: node --conditions=browser --test src/lib/kleverWalletCheck.test.ts
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// The app's imports have no file ending and import JSON; the bundler handles both.
registerHooks({
  resolve: (specifier, context, next) => {
    try { return next(specifier, context); } catch (e) {
      if (!specifier.startsWith('.')) throw e;
      return next(`${specifier}.ts`, context);
    }
  },
  load: (url, context, next) =>
    next(url, url.endsWith('.json') ? { ...context, importAttributes: { type: 'json' } } : context),
});

const CONNECTED = 'klv1505dheexg7wrfhqezuwupnjgdhd2rmr7ajvk5ew6m3shjgacglsqsnnjlz';
const OTHER = 'klv166d0hmfqna636n6tdnw82wqn799mxfwfq3jvcv7gvwau4zzfqlpsknjuxl';
const DEVICE = '7393bfb6908e32ca0e27d6029e7b9da9a4c08fa868e0eb4c1c35ccf4b7427114';

const store = new Map<string, string>();
const g = globalThis as any;
g.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() { return store.size; },
};
// Request timeouts must not keep the finished test running.
const realTimeout = g.setTimeout;
g.setTimeout = (...a: any[]) => { const t = realTimeout(...a); t.unref(); return t; };
let selected = CONNECTED;
/** What happens in the extension while it builds, and while its window is open. */
let duringBuild = () => {};
let duringSign = () => {};
let withSender = (tx: any) => tx;
/** A transaction as the Klever node builds it for the account selected right now. */
const txOfSelected = () => withSender({
  RawData: { Sender: Buffer.from(klever.addressToPubkeyHex(selected), 'hex').toString('base64') },
});
let calls: string[] = [];
let built: any = null;
g.window = globalThis;
g.location = { hostname: 'localhost', origin: 'http://localhost', protocol: 'http:' };
g.kleverWeb = {
  initialize: async () => void calls.push('initialize'),
  getWalletAddress: async () => selected,
  buildTransaction: async (contracts: any, data: any) => { calls.push('build'); built = { contracts, data }; duringBuild(); return txOfSelected(); },
  signTransaction: async () => { calls.push('sign'); duringSign(); return { ...txOfSelected(), Signature: ['x'] }; },
  broadcastTransactions: async () => { calls.push('broadcast'); return { data: { txsHashes: ['aa'.repeat(32)] } }; },
};
/** Who the built-in wallet asked the Klever node to build a transaction for. */
let senders: string[] = [];
/** HTTP status of the Klever node's answer that holds an error and a transaction. */
let buildStatus = 400;
let decoded = 0;
g.fetch = async (url: string, init?: any) => {
  if (String(url).includes('/transaction/send')) {
    senders.push(JSON.parse(init.body).sender);
    // As the Klever node refuses a call: the reason together with an unusable transaction.
    return new Response(JSON.stringify({ data: { result: { RawData: { Nonce: 1 } }, txHash: '' }, error: 'stop here' }), { status: buildStatus });
  }
  if (String(url).includes('/transaction/decode')) { decoded++; return new Response('{}'); }
  // The contract knows the channel once it was paid for.
  if (String(url).includes('/vm/hex')) {
    const ask = JSON.parse(init.body).funcName;
    if (!calls.includes('broadcast')) return new Response(JSON.stringify({ data: { data: null }, error: 'VMUserError:Channel not found' }));
    return new Response(JSON.stringify({ data: { data: ask === 'getChannelBySlug' ? '07' : klever.addressToPubkeyHex(CONNECTED) }, error: '' }));
  }
  if (String(url).includes('/v1.0/transaction/')) return new Response(JSON.stringify({ data: { transaction: { status: 'success' } } }));
  if (String(url).includes('/address/')) return new Response(JSON.stringify({ data: { account: { nonce: 1 } } }));
  // The delegation lookup before a revoke: "not found" under every spelling.
  return new Response(JSON.stringify({ data: { data: { returnData: [] } } }));
};
// As much of IndexedDB as the vault uses.
const slots = new Map<string, unknown>();
const answer = (result: unknown) => {
  const req: any = { result };
  queueMicrotask(() => req.onsuccess?.());
  return req;
};
g.indexedDB = {
  open: () => answer({
    close() {},
    transaction: () => {
      const tx: any = { objectStore: () => ({
        get: (k: string) => answer(slots.get(k)),
        put: (v: unknown, k: string) => { slots.set(k, v); return answer(k); },
      }) };
      realTimeout(() => tx.oncomplete?.(), 0);
      return tx;
    },
  }),
};

const klever = await import('./klever.ts');
const { vaultStore } = await import('./vault.ts');
const { WalletSigner, signDeviceDelegation } = await import('@ogmara/sdk');
const proof = await signDeviceDelegation(await WalletSigner.fromHex('33'.repeat(32)), {
  contract: klever.contractAddress(), wallet: CONNECTED,
});

const createChannel = (wallet: string) => klever.registerChannelOnChain('test', 0, wallet, () => true, () => {});
const payments: Record<string, () => Promise<string>> = {
  register: () => klever.registerUser(CONNECTED),
  createChannel: async () => {
    assert.deepEqual(await createChannel(CONNECTED), { id: 7, paid: true });
    return 'aa'.repeat(32);
  },
  delegateDevice: () => klever.delegateDevice(proof, CONNECTED),
  revokeDevice: () => klever.revokeDevice(DEVICE, CONNECTED),
  updatePublicKey: () => klever.updatePublicKey(DEVICE, CONNECTED),
  tip: () => klever.sendTip(OTHER, '', 0, '', 1, CONNECTED),
};

beforeEach(() => { duringBuild = duringSign = () => {}; withSender = (tx) => tx; selected = CONNECTED; calls = []; built = null; senders = []; klever.setBuiltinWalletActive(false); });

for (const [name, pay] of Object.entries(payments)) {
  test(`${name}: refused before anything is built when another account is selected`, async () => {
    selected = OTHER;
    await assert.rejects(pay(), /Another account is selected/);
    assert.deepEqual(calls, ['initialize']);
  });

  test(`${name}: signed when the connected wallet is selected`, async () => {
    assert.equal(await pay(), 'aa'.repeat(32));
    assert.deepEqual(calls, ['initialize', 'build', 'sign', 'broadcast']);
    if (name !== 'tip') assert.ok(atob(built.data[0]).startsWith(`${name}@`));
  });

  test(`${name}: refused when the account changes after the first check`, async () => {
    duringBuild = () => { selected = OTHER; };
    await assert.rejects(pay(), /Another account is selected/);
    assert.deepEqual(calls, ['initialize', 'build']);
  });

  test(`${name}: never sent when the account changes while the extension's window is open`, async () => {
    duringSign = () => { selected = OTHER; };
    await assert.rejects(pay(), /Another account is selected/);
    assert.deepEqual(calls, ['initialize', 'build', 'sign']);
  });

  test(`${name}: refused when the transaction names no readable sender`, async () => {
    for (const RawData of [undefined, {}, { Sender: '' }, { Sender: '%%' }, { Sender: 5 }]) {
      calls = [];
      withSender = () => ({ RawData });
      await assert.rejects(pay(), /Another account is selected/);
      assert.deepEqual(calls, ['initialize', 'build']);
    }
  });

  test(`${name}: a built-in wallet that is not there never falls back to the extension`, async () => {
    klever.setBuiltinWalletActive(true);
    await assert.rejects(pay());
    assert.deepEqual(calls, []);
  });
}

test('built-in wallet: it pays for itself, and nothing is sent for one it replaced', async () => {
  const first = await vaultStore('11'.repeat(32));
  klever.setBuiltinWalletActive(true);
  await assert.rejects(createChannel(first), /stop here/);
  assert.deepEqual(senders, [first]);

  await vaultStore('22'.repeat(32));
  await assert.rejects(createChannel(first), /active wallet changed/);
  await assert.rejects(klever.sendTip(OTHER, '', 0, '', 1, first), /active wallet changed/);
  assert.deepEqual(senders, [first]);
  assert.deepEqual(calls, []);
});

test('built-in wallet: a refused call is never signed, a built one is, also when the answer has an error text', async () => {
  const wallet = await vaultStore('44'.repeat(32));
  klever.setBuiltinWalletActive(true);
  const now = Date.now;
  try {
    // Past the pause between two transactions.
    Date.now = () => now() + 60_000;
    decoded = 0;
    await assert.rejects(createChannel(wallet), /stop here/);
    assert.equal(decoded, 0);
    Date.now = () => now() + 120_000;
    buildStatus = 200;
    await assert.rejects(createChannel(wallet), /TX hash/);
    assert.equal(decoded, 1);
  } finally {
    Date.now = now;
    buildStatus = 400;
  }
});
