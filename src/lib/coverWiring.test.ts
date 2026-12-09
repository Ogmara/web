/**
 * Wiring guards for verify-before-cover and the SDK epoch protocol (web 0.85.0
 * audit + rewire): the pure rules are tested in privateCover / epochWiring /
 * encBindingPolicy tests; these assert the call sites
 * that cannot run under `node --test` (Solid components, SDK-bound modules)
 * still route through them. A mutant that drops one of these wires fails here.
 * Run: node --conditions=browser --test src/lib/coverWiring.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const crypto = src('./channelCrypto.ts');
const chat = src('../pages/ChatView.tsx');
const sidebar = src('../components/Sidebar.tsx');
const auth = src('./auth.ts');
const deviceEnc = src('./deviceEnc.ts');
const create = src('../pages/ChannelCreateView.tsx');

/** The body of `name` in `text` (from its declaration to the next top-level declaration). */
function fnBody(text: string, decl: string): string {
  const start = text.indexOf(decl);
  assert.ok(start >= 0, `missing ${decl}`);
  const rest = text.slice(start + decl.length);
  const next = rest.search(/\n(?:export )?(?:async )?(?:function|const|let|class|type|interface) /);
  return decl + (next >= 0 ? rest.slice(0, next) : rest);
}


test('every establishment goes through the SDK protocol (no client-side epoch protocol left)', () => {
  assert.match(crypto, /await establishWithFollowUps\(\{/);
  assert.doesNotMatch(crypto, /establishEpoch\(|epochEstablish|ROTATE_STAGGER/);
});

test('strict policy: every channel-scope wrap is built by buildChannelEpochKeyEnvelope and published typed', () => {
  assert.doesNotMatch(crypto, /buildChannelKeyEnvelope\(/);
  assert.doesNotMatch(crypto, /publishKeyEnvelope\(/);
  assert.equal((crypto.match(/buildChannelEpochKeyEnvelope\(ctx\.signer!/g) ?? []).length, 2);
  // the cover at an EXISTING epoch reuses the stored pair
  assert.match(fnBody(crypto, 'async function wrapKeyToMembers'), /keyTs: meta\.keyTs/);
  assert.match(fnBody(crypto, 'async function wrapKeyToMembers'), /if \(!meta\) return;/);
});

test('M13: the coverage record in the finally block is written only after the account guard', () => {
  const wrap = fnBody(crypto, 'async function wrapKeyToMembers');
  const fin = wrap.slice(wrap.indexOf('} finally {'));
  const g = fin.indexOf("guard('record coverage')");
  const w = fin.indexOf('wrappedToDevices.set(');
  assert.ok(g > 0 && w > g, 'guard precedes the write');
  assert.match(fin, /if \(same\) wrappedToDevices\.set\(/);
});

test('M17: fetchChannelKey checks the account after the fetch and BEFORE caching', () => {
  const f = fnBody(crypto, 'async function fetchChannelKey');
  // the success-path guard sits between the fetch's catch block and the first use of the response
  const m = /\n  guard\('fetch channel key'\);\n  if \(!resp\.envelope\) return 'missing';/.exec(f);
  assert.ok(m, 'success path re-checks the account right after the fetch');
  const cache = f.indexOf('cacheChannelKey(');
  assert.ok(cache > m!.index, 'guard precedes the cache write');
  assert.match(f, /catch \(e\) \{\s*guard\('fetch channel key'\);/, 'the error path is guarded too');
});

test('M18: ChannelCreateView pins under the CLIENT network, behind the account guard, private range only', () => {
  assert.match(create, /pinCreatorIfAbsent\(clientNetwork\(\), resp\.channel_id, me, \(step\) => \{\s*if \(!sameAccount\(\)\) throw/);
  assert.doesNotMatch(create, /getNetwork\(\)\.then\(\(network\) => \{\s*pinCreatorIfAbsent/);
  assert.match(create, /resp\.channel_id >= PRIVATE_CHANNEL_ID_FLOOR\)/);
});

test('pins / removals / persisted epochs are keyed by the client network; the node network must match', () => {
  assert.match(crypto, /clientNetwork,\n/);
  assert.match(fnBody(crypto, 'async function checkedNodeNetwork'), /network !== clientNetwork\(\)/);
  assert.match(fnBody(crypto, 'function rotationAllowed'), /getCreatorPin\(clientNetwork\(\), channelId\)/);
});

test('item C: send floor is 0 for a channel that may not rotate', () => {
  assert.match(fnBody(crypto, 'async function ensureKeyInternal'), /const effFloor = rotationAllowed\(channelId\) \? floor : 0;/);
});

test('early use only for the very first key of a channel whose only member is us', () => {
  const ens = fnBody(crypto, 'async function ensureKeyInternal');
  assert.equal((crypto.match(/onEarlyKey: \(k\) => resolveEarly\(k\)/g) ?? []).length, 1);
  assert.match(ens, /if \(!alone\) \{[\s\S]{0,300}return 'rekeying';/);
  assert.match(ens, /const \{ targets, incomplete \} = await getChannelTargets\(channelId, hint, ctx\.wallet, guard\);\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*alone = earlyUseAlone\(targets, incomplete, ctx\.wallet\);/);
  assert.match(ens, /if \(targetEpoch === 1\)/);
});


test('establish deps: guard after every publish step; own wraps author-verified; peers from known nodes', () => {
  const io = fnBody(crypto, 'function makeIO');
  assert.match(io, /guard\('publish channel key'\);\s*const r = await getClient\(\)\.publishChannelKeyEnvelope\(bytes\);\s*guard\('publish channel key'\);/);
  assert.match(io, /fetchOwnWrap: ownWrapFetcher\(/);
  // Own wraps: fetched with ?proof=1 and author-verified (with the retired-key
  // fallback, web 0.88.1) before anything is returned.
  const own = fnBody(crypto, 'function ownWrapFetcher');
  assert.match(own, /\{ proof: true \}/);
  assert.match(own, /verifyChannelKeyWrapAnyKey\(/);
  assert.match(own, /if \(!v\.ok\)[\s\S]*?return null;/);
  // The fallback is tried ONLY when the unwrap failed — never for another reason.
  assert.match(fnBody(crypto, 'async function verifyChannelKeyWrapAnyKey'), /v\.reason !== 'unwrap_failed'/);
  assert.match(io, /collectPeerCommitments\(e, peerReaders\(ctx, channelId\)/);
  assert.match(fnBody(crypto, 'function peerReaders'), /getKnownNodes\(\)/);
  assert.match(io, /verifyEncKeyBinding\(row, ctx\.wallet, network\)\)\.status === 'bound'/);
});

test('per-account epoch session: replaced (pending keys zeroed) on every switch / disconnect', () => {
  const reset = fnBody(crypto, 'function resetCoverState');
  assert.match(reset, /session\.clear\(\);\s*session = new EpochSession\(/);
  assert.match(crypto, /registerWalletSwitchReset\(resetCoverState\)/);
  assert.match(fnBody(crypto, 'export function clearChannelKeyCache'), /resetCoverState\(\)/);
});


test('member-proofs: serialized, account re-checked when the queued call starts, cache captured per pass', () => {
  assert.match(crypto, /proofQueue\(\(\) => \{\s*guard\('member-proofs \(queued\)'\);/);
  assert.match(crypto, /const cache = proofCache;/);
  assert.match(crypto, /filterVerifiedMembers\(getClient\(\), id, wallets, cache, options\)/);
  assert.match(crypto, /proofCache = new MemberProofCache\(\);/);
});

test('encrypted message is signed with the captured signer after a final guard', () => {
  const build = crypto.slice(crypto.indexOf('export async function buildEncryptedChannelMsg'));
  assert.match(build, /established\.guard\('build channel message'\)/);
  assert.match(build, /const signer = established\.ctx\.signer;/);
  assert.doesNotMatch(build.slice(0, build.indexOf('interface RawChannelPayload')), /getSigner\(\)/);
});

test('cover keeps its throttle on deferral and schedules one bounded retry when incomplete', () => {
  assert.match(crypto, /e instanceof CoverDeferredError[\s\S]{0,200}return;/);
  assert.match(crypto, /if \(incomplete\) scheduleIncompleteRetry/);
  assert.match(crypto, /retriedOnce\.has\(channelId\)/);
});

test('ChatView: re-keying state + key issues shown; rekeying handled like waiting', () => {
  assert.match(chat, /channelRekeying\(props\.channelId\)/);
  assert.match(chat, /channelKeyIssue\(props\.channelId\)/);
  assert.equal((chat.match(/built === 'waiting' \|\| built === 'rekeying'/g) ?? []).length, 2);
});

test('ChatView: hint from privateHintFor, plaintext floor, send re-checks the account', () => {
  assert.match(chat, /privateHintFor\(\s*props\.channelId,/);
  assert.match(chat, /resolveIsEncrypted\(channelInfo\.state, channelInfo\(\)\?\.channel, CHANNEL_TYPE_PRIVATE, props\.channelId/);
  assert.match(chat, /await sendClient\(\)\.sendMessageEnvelope\(built\)/);
  assert.doesNotMatch(chat, /await client\.sendMessageEnvelope\(built\)/);
  assert.match(chat, /rotateChannelKey\(props\.channelId, floor, true\)/);
});

test('Sidebar: join cover is urgent and uses privateHintFor', () => {
  assert.match(sidebar, /privateHintFor\(ev\.channel_id,/);
  assert.match(sidebar, /coverChannelMembers\(ev\.channel_id, isPrivate, \{ urgent: true \}\)/);
});

test('device registration never falls back to a device-signed claim and never re-prompts', () => {
  assert.doesNotMatch(auth, /signer\.signKleverMessage\(new TextEncoder\(\)\.encode\(claimString\)\)/);
  assert.match(auth, /throw new Error\(DEVICE_LINK_SIG_REQUIRED\)/);
  assert.match(auth, /must not ask again\)\.\s*break;/);
});

test('own enc key is re-bound when not wallet-bound (policy wired)', () => {
  assert.match(deviceEnc, /bindingAction\(\{ registryHasCurrentKey, registryBound, markerSet, external: isExternalWallet\(\), needsKem \}\)/);
  assert.match(deviceEnc, /verifyEncKeyBinding\(mine, walletAddress, network\)/);
  // web 0.88.0: the KEM key is checked against our OWN seed; a different bound
  // KEM key for our enc_pub is never re-published over (clients §8.2).
  const ens = fnBody(deviceEnc, 'export async function ensureDeviceEncBinding');
  assert.match(ens, /verifyEncKeyKem\(mine, walletAddress, network\)/);
  // Our enc_pub carrying ANOTHER wallet-signed KEM key = a lost seed: full device-key rotation (audit C2).
  assert.match(ens, /if \(kemConflict\) \{[\s\S]{0,500}rotateDeviceKeys\(walletAddress, stillOurs, 'kem_conflict', kp\.privateKey\)/);
  // A node's enc_key_revoked alone never rotates: a second node must confirm it (audit C1).
  assert.match(ens, /if \(await revokeConfirmedByPeer\(walletAddress, envelope, stillOurs\)\) \{\s*if \(\(await rotateDeviceKeys\(walletAddress, stillOurs, 'enc_key_revoked', kp\.privateKey\)\) !== 'skipped'\)/);
  const rot = fnBody(deviceEnc, 'async function rotateDeviceKeys');
  assert.ok(rot.indexOf('await retireDeviceKeysAt(') < rot.indexOf('scopedSet(ROTATED_KEY'), 'the latch is set only after the retire succeeded');
  // audit C-R3-1: compare-and-swap on the judged key; another rotation won → nothing touched, no latch.
  assert.match(rot, /retireDeviceKeysAt\(encSlot, kemSlot, now, bytesToHex\(judgedEnc\)\)/);
  assert.ok(rot.indexOf("if (r === 'changed')") < rot.indexOf('scopedSet(ROTATED_KEY'));
  assert.match(ens, /const needsRebind = registryHasCurrentKey && \(!registryBound \|\| needsKem\);/);
  assert.match(ens, /kemPubHex: kem\?\.kemPubHex/);
});

test('rotation: no-op for a channel that may not rotate (before any await), floor-throttled, verified base, always verifies', () => {
  const rotate = fnBody(crypto, 'export async function rotateChannelKey');
  const noop = rotate.indexOf('if (!rotationAllowed(channelId))');
  assert.ok(noop > 0 && !rotate.slice(0, noop).includes('await'), 'item C check before anything else');
  assert.match(rotate, /floorThrottle\.request\(channelId, floor, \(f\) => \{ void rotateNow\(channelId, f, _isPrivate\); \}\);/);
  const now = fnBody(crypto, 'async function rotateNow');
  assert.match(now, /const cached = rotationBase\(channelKeys, scopeHex, false, info\.epoch \+ EPOCH_HEADROOM\);/, 'only trusted keys up to node highest + 256 set the base');
  assert.ok(now.indexOf('await nodeHighest(channelId, guard)') < now.indexOf('const cached = rotationBase('), 'bound read first');
  assert.doesNotMatch(now, /latestCandidate\(|ring\.latest\(/);
  assert.match(now, /establishHint\('rotate'/);
  assert.match(fnBody(crypto, 'function resetCoverState'), /floorThrottle\.reset\(\);/);
  assert.match(crypto, /const floorThrottle = new AccountScopedThrottle\(/);
});

test('decrypt: evidence via decryptAndNote only for verified pairs; heal only from the failure path, gated', () => {
  const dec = fnBody(crypto, 'export async function decryptChannelMessage');
  assert.equal((dec.match(/noteAuthEpoch/g) ?? []).length, 1, 'exactly one evidence site');
  assert.match(dec, /decryptAndNote\(\s*\(\) => decryptDmContent\(used\.key, scope, epoch, enc, nonce\),\s*\(\) => \{ if \(s === session && used\.trusted\) s\.noteAuthEpoch\(channelId, epoch\); \},/);
  assert.match(dec, /const used = held\[0\]!;/, 'evidence only from the PRIMARY');
  assert.ok(dec.indexOf('noteAuthEpoch') > dec.indexOf('decryptAndNote('), 'never before the decrypt (M4)');
  assert.match(dec, /if \(res\.ok\) return[\s\S]{0,500}if \(fromCache\) \{[\s\S]{0,120}maybeHeal\(/);
  assert.match(dec, /for \(const alt of held\.slice\(1\)\)/, 'alternates decrypt too');
  assert.ok(dec.indexOf('held.slice(1)') < dec.indexOf('maybeHeal('), 'heal only after every held key failed');
  assert.match(dec, /\} finally \{\s*wipeInfos\(held\);/, 'key copies wiped');
  const heal = fnBody(crypto, 'function maybeHeal');
  assert.match(heal, /if \(!shouldHeal\(s, channelId, \{/);
  assert.match(heal, /keyConfirmed: entry\.trusted && entry\.final,/);
  assert.match(heal, /isLatestEpoch: nodeHighestSeen\.has\(channelId\)\s*&& rotationBase\(channelKeys, scopeHex, true, evidenceBound\(channelId\)\) === epoch/);
});

test('send / cover policy goes through channelKeyCore (W2, M19) and establishment through EpochSession.run (N3)', () => {
  const ens = fnBody(crypto, 'async function ensureKeyInternal');
  assert.match(ens, /const plan = decideSend\(\{/);
  assert.match(ens, /switch \(plan\.kind\)/);
  assert.doesNotMatch(ens, /case 'unconfirmed':|best\.epoch \+ 1|bestEpoch \+ 1/, 'no own send policy, never best.epoch + 1 (W1)');
  assert.match(ens, /if \(nodeHi === null\) return 'waiting';/, 'no send without a node bound');
  assert.match(ens, /sendCandidate\(ctx, channelId, scope, scopeHex, guard, nodeHi \+ EPOCH_HEADROOM\)/);
  assert.match(ens, /if \(best\.provisional && earlyLive\.has\(ckey\(scopeHex, bestEpoch\)\)\) return/, 'early use only while its establishment runs');
  assert.doesNotMatch(crypto, /allowUnverified/, 'never the pre-arbitration fallback');
  assert.match(crypto, /else if \(coverAllowedFor\(st, entry\) && !channelKeys\.checks\.isLost\(scopeHex, epoch, entry\.key\)\) \{/);
  const cover = fnBody(crypto, 'export async function coverChannelMembers');
  assert.match(cover, /await legacyMoveTarget\(channelId, scopeHex, guard, true\)/);
  assert.doesNotMatch(cover, /epoch \+ 1/, 'cover legacy move: planner target only');
  assert.match(fnBody(crypto, 'function resumePersisted'), /if \(rotationBase\(channelKeys, scopeHex, false, evidenceBound\(channelId, persisted\)\) >= persisted\) return false;/);
  assert.match(fnBody(crypto, 'function peerReaders'), /readBodyCapped\(resp\.body, PEER_BODY_MAX_BYTES\)/);
  const once = fnBody(crypto, 'function establishOnce');
  assert.match(once, /return s\.run\(channelId, epoch, async \(ep\) => \{/);
  assert.match(once, /cacheEstablishedKey\(channelKeys, scopeHex, r\.key, r\.confirmed, guard, genOf\(guard\)\)/);
  assert.match(once, /cacheEarlyKey\(channelKeys, scopeHex, k, guard, genOf\(guard\)\)/);
  assert.match(once, /if \(stored === 'conflict'\) \{/);
  assert.match(once, /epochKnownToExist: opts\.knownToExist \|\| channelKeys\.ring\.holds\(scopeHex, ep\)/);
  assert.doesNotMatch(once, /cacheChannelKey\(/, 'no unguarded cache write');
  // the early-use window ends with the run; a still-provisional key is kept as our own
  assert.match(once, /for \(const slot of myEarly\) \{[\s\S]{0,600}provisional: false,[\s\S]{0,200}generation: genOf\(guard\)/);
});

test('peers: user known nodes only, no private hosts, no redirects', () => {
  const pr = fnBody(crypto, 'function peerReaders');
  assert.match(pr, /for \(const raw of getKnownNodes\(\)\)/);
  assert.match(pr, /validateNodeUrl\(raw\)/);
  assert.match(pr, /if \(!u \|\| !peerHostAllowed\(u\) \|\| norm\(u\) === current/);
  assert.doesNotMatch(pr, /allowPrivateHosts/);
  assert.match(pr, /redirect: 'error'/);
});

test('W1: needs_binding → single-flight, gated re-bind request; revoke only verified rows of our device', () => {
  assert.match(crypto, /if \(r\.issue === 'binding'\) requestOwnRebind\(ctx\.wallet\)/);
  const req = fnBody(deviceEnc, 'export function requestOwnRebind');
  assert.match(req, /rebindFlight\(walletAddress, \(\) => ensureDeviceEncBinding\(walletAddress, \{ fromRebindRequest: true \}\)/);
  const ens = fnBody(deviceEnc, 'export async function ensureDeviceEncBinding');
  assert.match(ens, /if \(fromRequest && isExternalWallet\(\)\) \{[\s\S]{0,160}return;/);
  assert.match(ens, /const gated = needsRebind \|\| fromRequest;/);
  assert.match(ens, /const gate = rebindGate\(\{/);
  assert.match(ens, /if \(gate !== 'proceed'\)/);
  assert.match(ens, /if \(gated && stillOurs\(\)\) writeRebindState/);
  const revoke = fnBody(deviceEnc, 'async function revokeStaleEncKeys');
  assert.match(revoke, /staleRevocationCandidates\(keys, deviceId, currentEncPub\)/);
  assert.match(revoke, /verifyEncKeyBinding\(k, wallet, network\)\)\.status === 'bound'\) stale\.push\(k\)/);
});

test('keyring adoption: generation-bound puts, node-served keys epoch-bound and never author-verified, cleared on disconnect', () => {
  // every flow's guard registers the generation it was captured under
  assert.match(fnBody(crypto, 'function captureGuard'), /guardGeneration\.set\(guard, captured\.generation\);/);
  assert.match(crypto, /const channelKeys = new ChannelKeys\(notifyKeyringChanged, getSwitchGeneration\);/);
  const f = fnBody(crypto, 'async function fetchChannelKey');
  const accept = f.indexOf('acceptFetchedEnvelope(requested ?? -1, env.epoch)');
  assert.ok(accept > 0 && accept < f.indexOf('unwrapForThisDevice('), 'an envelope for another epoch is refused before unwrapping');
  // web 0.88.0: hybrid wraps open with the KEM seed (retired keys as fallback),
  // bound to OUR device id and the envelope's epoch
  assert.match(f, /\{ keyScope: scope, scopeKind: KeyScopeKind\.Channel, epoch: ep, deviceId: ctx\.deviceId \}/);
  assert.match(f, /\{ source: 'fetch', pair, verified: true, maxEpoch, generation: genOf\(guard\) \}/);
  assert.match(f, /\{ source: 'legacy', maxEpoch, generation: genOf\(guard\) \}/);
  // every fetch caller passes the node-highest + 256 ceiling
  for (const m of crypto.matchAll(/await fetchChannelKey\(([^)]*)\)/g)) assert.match(m[1]!, /guard, (bound|maxEpoch|ceiling \+ EPOCH_HEADROOM)$/);
  assert.doesNotMatch(crypto, /bestForSendLegacy|allowUnverified/, 'no node-claimed legacy send path (no unforgeable legacy signal on web)');
  // two-step export: prepared here, committed by keyVault.ts only after a successful publish
  assert.doesNotMatch(crypto, /exportForVault\(/);
  assert.match(fnBody(crypto, 'export function prepareChannelExport'), /channelKeys\.ring\.prepareExport\(generation\)/);
  assert.doesNotMatch(crypto, /source: 'wrap'/, 'only channelKeyCore re-puts a key as wrap (after verifyChannelKeyWrap)');
  assert.doesNotMatch(crypto, /markVerified\(/, 'author proofs only through checkEntryCore');
  assert.match(fnBody(crypto, 'export function clearChannelKeyCache'), /channelKeys\.clear\(\);/);
  const reset = fnBody(crypto, 'function resetCoverState');
  assert.match(reset, /nodeHighestSeen\.clear\(\);/);
  assert.match(reset, /for \(const k of earlyLive\.values\(\)\) k\.key\.fill\(0\);\s*earlyLive\.clear\(\);/);
  // the 409 conflict marks the key lost (client state), after the account guard
  assert.match(fnBody(crypto, 'async function wrapKeyToMembers'), /if \(same\) channelKeys\.checks\.markLost\(scopeHex, epoch, entry\.key\);/);
  // sent keys are copies: wiped after sealing the message
  assert.match(crypto, /\} finally \{\s*\/\/ The keyring hands out COPIES: wipe ours once the message is sealed\.\s*established\.convKey\.fill\(0\);/);
});

test('audit r100: switch reset wipes the keyring; flow puts carry the CAPTURED generation; commit uses the PREPARED one; refused fetch is missing', () => {
  // N1: defense in depth on every wallet-scope change
  assert.match(crypto, /registerWalletSwitchReset\(clearKeysOnSwitch\);/);
  assert.match(fnBody(crypto, 'function clearKeysOnSwitch'), /channelKeys\.clear\(\);/);
  // M18: the generation captured with the guard, never the current one (unknown guard → -1 → stale)
  assert.match(crypto, /const genOf = \(guard: Guard\): number => guardGeneration\.get\(guard\) \?\? -1;/);
  assert.doesNotMatch(crypto, /generation: getSwitchGeneration\(\) \}/, 'no keyring put / mark with the CURRENT generation');
  // M25: commit with the generation the export was PREPARED under
  assert.match(fnBody(crypto, 'export function commitChannelExport'), /channelKeys\.ring\.commitExport\(token, generation\);/);
  const kv = src('./keyVault.ts');
  assert.match(kv, /commitChannelExport\(t\.token, t\.generation\);/);
  assert.match(fnBody(crypto, 'export function prepareChannelExport'), /const generation = getSwitchGeneration\(\);\s*const p = channelKeys\.ring\.prepareExport\(generation\);/);
  // M26: a key the keyring refused (and holds nothing for) is 'missing', never a phantom success
  assert.match(fnBody(crypto, 'async function fetchChannelKey'), /if \(r === 'refused' && !channelKeys\.ring\.holds\(scopeHex, ep\)\) return 'missing';/);
  // M22: the "still needed?" check and the heal trigger use FINAL keys only
  assert.match(fnBody(crypto, 'function establishOnce'), /rotationBase\(channelKeys, scopeHex, true, evidenceBound\(channelId, ep\)\) >= ep/);
});
