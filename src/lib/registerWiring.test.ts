/**
 * Wiring guards for registering a wallet on chain: the pages are Solid
 * components and cannot run under `node --test`.
 * Run: node --conditions=browser --test src/lib/registerWiring.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const pages = { wallet: src('../pages/WalletView.tsx'), profile: src('../pages/UserProfileView.tsx') };

test('registering stores the key of the wallet, never the key the app signs with', () => {
  // With an external wallet the signer is only this device's key.
  assert.match(src('./klever.ts'), /function registerUser\(\s*wallet: string,[\s\S]{0,600}?if \(builtinWalletActive && activeWalletAddress\(\) !== wallet\) throw new Error\([\s\S]{0,200}?stringToHex\(addressToPubkeyHex\(wallet\)\)/);
  assert.match(pages.wallet, /const registering = walletAddress\(\);[\s\S]*?registerUser\(registering, \{/);
  assert.match(pages.profile, /const wallet = walletAddress\(\);[\s\S]*?registerUser\(wallet, \{/);
  for (const page of Object.values(pages)) assert.doesNotMatch(page, /registerUser\([^,]*publicKeyHex/);
});

test('linking by transaction is offered to registered wallets only, revoking to all', () => {
  const form = pages.wallet.slice(pages.wallet.indexOf('<div class="delegation-form">'));
  const gate = form.indexOf('when={isRegistered()}');
  const end = form.indexOf('\n              </Show>', gate);
  assert.ok(gate > 0 && end > gate);
  assert.ok(form.slice(gate, end).includes("t('wallet_link_register_first')"));
  for (const m of form.matchAll(/handleDelegate\(/g)) assert.ok(m.index > gate && m.index < end);
  assert.ok(form.indexOf('onClick={handleRevoke}') > end);
});

test('the extension must have the wallet selected that the call is made for', () => {
  const klever = src('./klever.ts');
  const send = klever.slice(klever.indexOf('async function invokeContractViaExtension'));
  const check = send.indexOf('getWalletAddress()) !== params.wallet');
  assert.ok(check > 0 && check < send.indexOf('buildTransaction('), 'checked before anything is built');
  for (const name of ['register', 'delegateDevice']) {
    const call = klever.slice(klever.indexOf(`functionName: '${name}'`));
    assert.match(call.slice(0, call.indexOf('});')), /\n    wallet,\n/);
  }
});

test('a registration check that another one replaced writes nothing', () => {
  const auth = src('./auth.ts');
  const check = auth.slice(auth.indexOf('export async function checkRegistrationStatus'));
  assert.match(check, /getUserProfile\(addr\);[\s\S]{0,120}?if \(outdated\(\)\) return;\s*setIsRegistered\(/);
  assert.match(auth, /function setRegistrationStatus\(registered: boolean\): void \{\s*registrationRun\+\+;/);
});

test('a refused device key is replaced, also when the wallet has too many devices', () => {
  // The node checks the limit first, so that answer can hide "linked to another wallet":
  // keeping the key would leave this browser acting as the wallet connected before.
  const auth = src('./auth.ts');
  assert.equal(auth.match(/const conflict =\s*errMsg\.includes\('409'\) \|\| errMsg\.includes\('already linked'\);/g)?.length, 2);
});

test('opening the link form asks again whether the wallet is registered', () => {
  assert.match(pages.wallet, /toggleDelegation = \(\) => \{[\s\S]{0,250}?!isRegistered\(\)\) void checkRegistrationStatus\(\);/);
  assert.match(pages.wallet, /onClick=\{toggleDelegation\}/);
});
