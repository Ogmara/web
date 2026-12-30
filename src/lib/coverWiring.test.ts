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
  assert.match(fin, /if \(same && nodeGeneration === nodeGen\) wrappedToDevices\.set\(/);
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
  assert.match(ens, /const \{ targets, incomplete, skipped \} = await getChannelTargets\(channelId, hint, ctx\.wallet, guard\);\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*alone = earlyUseAlone\(targets, incomplete \|\| \(skipped \?\? 0\) > 0, ctx\.wallet\);/);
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
  assert.equal((chat.match(/typeof built === 'string'/g) ?? []).length, 2);
  assert.equal((chat.match(/t\(channelKeyWaitMessage\(built\)\)/g) ?? []).length, 2);
});

test('a channel that does not rotate keeps its key; only a confirmed request may replace it', () => {
  assert.match(crypto, /keepKey: !rotates,\s+replaceEpoch: opts\.replaceEpoch,/);
  // One place passes a confirmation on, for the epoch it was given for.
  assert.equal((crypto.match(/replaceEpoch: (?!opts)/g) ?? []).length, 1);
  assert.match(crypto, /const confirmed = elsewhereEpoch\.get\(channelId\);\s+if \(confirmed === undefined/);
  const create = crypto.slice(crypto.indexOf('export async function createNewChannelKey'));
  assert.ok(create.indexOf('await s.idle(channelId)') < create.indexOf('replaceEpoch: confirmed'), 'never joins a running one');
  assert.match(create, /if \(ctx\.wallet !== wallet\) return true;/);
  // An older (legacy) key held here never moves a channel on that keeps its key.
  assert.match(crypto, /const moveAllowed = rotates \|\| \(canEstablish && hint === false && !!hi && !keeps\);/);
  // Sending under an older key still fetches the winner of the newer epoch, at most once a minute.
  assert.match(crypto, /if \(st === 'mismatch' && plan\.epoch < bestEpoch && !s\.busy\(channelId\)\s+&& Date\.now\(\) - \(lastWinnerAdopt\.get\(channelId\) \?\? 0\) >= WINNER_ADOPT_GAP_MS\)/);
  // A key the node refused must not stop a confirmed new one.
  assert.match(crypto, /if \(opts\.purpose !== 'adopt' && opts\.replaceEpoch === undefined && rotationBase\(/);
  // The only caller asks first.
  assert.equal((chat.match(/createNewChannelKey\(/g) ?? []).length, 1);
  assert.match(chat, /if \(!window\.confirm\(t\('channel_key_create_new_confirm'\)\)\) return;\s+const started = await createNewChannelKey\(/);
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

test('no join before the device is linked to the wallet (web 0.91.3)', () => {
  // Auto-join: never while unlinked, never with a wallet prompt, and tracked so it runs once linked.
  assert.match(chat, /if \(deviceMappingFailed\(\)\) return;\s*void ensureEncryptedChannelMembership\(/);
  assert.match(chat, /await ensureDeviceLinked\(false\);\s*if \(link !== 'linked' \|\| walletAddress\(\) !== me\) throw/);
  // Every explicit join asks first: before the first request of each handler.
  const join = readFileSync(new URL('../pages/ChannelJoinView.tsx', import.meta.url), 'utf8');
  for (const h of ['handleCreatorHost', 'handlePrivateJoin', 'handleFederateAndJoin', 'handlePublicJoin']) {
    const at = join.indexOf(`const ${h} = async`);
    const gate = join.indexOf('await deviceReadyToJoin(changed)', at);
    const first = join.slice(at).search(/\.(federateChannel|joinChannel)\(/) + at;
    assert.ok(at > 0 && gate > at && gate < first, h);
  }
  // A switch while the wallet popup is open: nothing is sent, stored or attached for the new account.
  const relink = fnBody(auth, 'export async function relinkDevice');
  assert.match(relink, /await registerDeviceOnNode\(signer, wallet, current\);\s*if \(!current\(\)\) return false;/);
  assert.match(relink, /catch \(e: any\) \{\s*if \(!current\(\)\) return false;\s*const errMsg/);
  const link = fnBody(auth, 'export async function ensureDeviceLinked');
  assert.match(link, /if \(state !== 'unlinked' \|\| !prompt \|\| walletAddress\(\) !== wallet\) return state;/);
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
  assert.match(ens, /const bound = nodeHi \+ EPOCH_HEADROOM;\s+let best = await sendCandidate\(ctx, channelId, scope, scopeHex, guard, bound\);/);
  assert.match(ens, /if \(best\.provisional && earlyLive\.has\(ckey\(scopeHex, bestEpoch\)\)\) return/, 'early use only while its establishment runs');
  assert.doesNotMatch(crypto, /allowUnverified/, 'never the pre-arbitration fallback');
  assert.match(crypto, /else if \(coverAllowedFor\(st, entry\) && !channelKeys\.needsCheck\(scopeHex, epoch, entry\.key\)\) \{/);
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
  assert.match(crypto, /if \(r\.issue === 'binding' \|\| r\.issue === 'elsewhere'\) requestOwnRebind\(ctx\.wallet\)/);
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

test('post-quantum activation rotation (web 0.89.0): send rotates at once, cover staggers, DM never sends a pre-activation key', () => {
  const ensure = fnBody(crypto, 'async function ensureKeyInternal');
  // The send case checks the key against the activation BEFORE returning it.
  assert.match(ensure, /case 'send':[\s\S]*?predatesPqActivation\(channelId, sendKeyTs\(scopeHex, plan\.epoch, plan\.key\)\)[\s\S]*?rotateChannelKey\(channelId, plan\.epoch \+ 1[\s\S]*?return 'rekeying';[\s\S]*?return \{ convKey: plan\.key/);
  // Cover / timer judge ONLY the trusted final key (an unverified node-served key never triggers or steers a rotation).
  assert.match(fnBody(crypto, 'function trustedFinalKey'), /channelKeys\.bestForSend\(scopeHex, maxEpoch\)/);
  // Only rotating channels, only after the activation, judged by key_ts.
  const pred = fnBody(crypto, 'function predatesPqActivation');
  assert.match(pred, /if \(!rotationAllowed\(channelId\)\) return false;/);
  assert.match(pred, /pqRequiredAt\(network, Date\.now\(\)\)/);
  assert.match(pred, /keyPredatesPqActivation\(network, keyTs\)/);
  // Cover pass: staggered rotation instead of covering a pre-activation key.
  const cover = fnBody(crypto, 'export async function coverChannelMembers');
  assert.match(cover, /trustedFinalKey\(scopeHex, bound\)[\s\S]*?predatesPqActivation\(channelId, tf\.keyTs\)[\s\S]*?schedulePqRotation\([\s\S]*?return;[\s\S]*?getChannelTargets/);
  // …and a paired, not-yet-trusted-final pre-activation entry is never wrapped
  // to new devices (checked before coverAllowedFor → wrapKeyToMembers).
  assert.match(cover, /entry\.pair && predatesPqActivation\(channelId, entry\.pair\.keyTs\)[\s\S]*?\} else if \(coverAllowedFor\(st, entry\)[\s\S]*?wrapKeyToMembers/);
  const sched = fnBody(crypto, 'function schedulePqRotation');
  assert.match(sched, /pqRotationStaggerMs\(scope, wallet\)/);
  assert.match(sched, /if \(tf && predatesPqActivation\(channelId, tf\.keyTs\)\) void rotateChannelKey\(channelId, tf\.epoch \+ 1/);
  assert.match(fnBody(crypto, 'function clearKeysOnSwitch'), /pqRotationTimers\.clear\(\)/);
  // Timers die with the account's channel state.
  assert.match(fnBody(crypto, 'export function clearChannelKeyCache'), /pqRotationTimers\.clear\(\)/);
  // DM: a pre-activation own key is not used for sending (fresh epoch instead).
  const dm = readFileSync(new URL('./dmCrypto.ts', import.meta.url), 'utf8');
  const send = fnBody(dm, 'export async function ensureConvKeyForSend');
  assert.match(send, /pqRequiredAt\(network, Date\.now\(\)\) && keyPredatesPqActivation\(network, keyTs\)[\s\S]*?return false;/);
});

test('DM: a fresh own epoch is never picked from a partial view (fail closed)', () => {
  const dmSrc = readFileSync(new URL('./dmCrypto.ts', import.meta.url), 'utf8');
  const own = fnBody(dmSrc, 'async function latestOwnEpoch');
  // Device list failure and any slot read failure abort the mint.
  assert.match(own, /catch \(e\) \{[\s\S]*?throw new Error\(/);
  assert.doesNotMatch(own, /catch \{\s*return/);
  // THIS device's slot is read raw (epoch counts even if it does not unwrap here).
  assert.match(own, /\[ctx\.deviceId\.toLowerCase\(\), \.\.\.devices\]/);
  assert.match(own, /withRetry\(\(\) => getClient\(\)\.getKeyEnvelope\(/);
  // The new epoch is above locally known own epochs too.
  const send = fnBody(dmSrc, 'export async function ensureConvKeyForSend');
  assert.match(fnBody(dmSrc, 'async function establishFresh'), /Math\.max\(mine, theirs, local, floor\) \+ 1/);
  assert.match(send, /typeof fetched === 'string' \? 0 : fetched\.epoch/);
  // The node's max over ALL own devices joins the max; only an old node (404) is skipped.
  assert.match(own, /\.concat\(ownMaxOnNode\(convIdHex\)\)/);
  const nodeMax = fnBody(dmSrc, 'async function ownMaxOnNode');
  assert.match(nodeMax, /if \(e instanceof KeyMaxEpochUnsupportedError\) return 0;\s*throw e;/);
  // A device that already holds a key never adopts a node-served newer one.
  assert.match(send, /if \(!cached && typeof fetched !== 'string' && \(await usableForSend\(fetched\)\)\)/);
  // Send-key provenance (round-5 W1): only sendable keys are sent under or covered.
  assert.match(fnBody(dmSrc, 'function cachedLatest'), /if \(sendOnly && !sendable\.has\(k\)\) continue;/);
  assert.match(send, /const cached = cachedLatest\(convIdHex, ctx\.wallet, true\);/);
  assert.match(send, /const fetched: FetchResult = cached \? 'missing' : await fetchConvKey\(/);
  assert.match(send, /usableForSend\(fetched\)\)\) \{\s*if \(ctxCurrent\(ctx\)\) sendable\.add\(/);
  assert.match(fnBody(dmSrc, 'export async function coverPeerDevices'), /cachedLatest\(convIdHex, ctx\.wallet, true\)/);
  // A fetch never replaces a sendable key's bytes; a minted key becomes sendable only after the read-back.
  const fetchFn = fnBody(dmSrc, 'async function fetchConvKey');
  assert.match(fetchFn, /heldSend && !bytesEq\(heldSend, key\)[\s\S]*?return \{ key: heldSend, epoch: ep \};[\s\S]*?cacheConvKey\(/);
  assert.match(fnBody(dmSrc, 'async function establishMyKey'), /const confirmed = await fetchConvKey(Uncached)?\([^\n]*\n[^\n]*\n\s*if \(ctxCurrent\(ctx\)\) sendable\.add\(/);
  // Round 6: a held send key at the minted epoch wins over ours (FWW winner adopted
  // concurrently); the read-back only adopts the epoch it asked for; fetches refuse
  // another or an unsafe epoch; the incoming-DM cover never fetches a key to wrap.
  const est = fnBody(dmSrc, 'async function establishMyKey');
  assert.match(est, /if \(heldSend\) \{\s*convKey\.fill\(0\);[\s\S]*?return \{ key: heldSend, epoch \};\s*\}\s*if \(convKeys\.has\(/);
  assert.match(est, /confirmed\.epoch === epoch && !bytesEq\(confirmed\.key, convKey\)/);
  assert.match(fnBody(dmSrc, 'async function fetchConvKey'), /!Number\.isSafeInteger\(ep\) \|\| ep <= 0 \|\| ep > MAX_DM_EPOCH \|\| env\.epoch !== ep \|\| \(epoch !== undefined && ep !== epoch\)\) \{\s*[^\n]*\n\s*return 'corrupt';/);
  assert.doesNotMatch(fnBody(dmSrc, 'export async function coverPeerDevices'), /fetchConvKey/);
  // Round 7: pin the exact guards (neutered conditions must fail).
  assert.match(est, /const heldSend = sendable\.has\(cacheKey\(convIdHex, epoch, ctx\.wallet\)\) \? convKeys\.get\(cacheKey\(convIdHex, epoch, ctx\.wallet\)\)/);
  assert.doesNotMatch(fnBody(dmSrc, 'export async function coverPeerDevices'), /cachedLatest\(convIdHex, ctx\.wallet\)/);
  // Round 8: a fresh epoch is above EVERY own key held (decrypt-only too), in send and re-key.
  assert.match(fnBody(dmSrc, 'async function establishFresh'), /const local = cachedLatest\(convIdHex, ctx\.wallet\)\?\.epoch \?\? 0;/);
  assert.match(fnBody(dmSrc, 'export async function reKeyConversation'), /const run = establishFresh\(ctx, conversationId, convIdHex, recipient\);/);
  // Re-key waits for, and registers in, the same establish dedupe as sends.
  const rekey = fnBody(dmSrc, 'export async function reKeyConversation');
  assert.match(rekey, /for \(let p = establishing\.get\(convIdHex\); p; p = establishing\.get\(convIdHex\)\) await p\.catch\(\(\) => undefined\);\s*const run = /);
  assert.match(rekey, /establishing\.set\(convIdHex, run\);[\s\S]*?finally \{\s*if \(establishing\.get\(convIdHex\) === run\) establishing\.delete\(convIdHex\);/);
  // Round 10: exact ceiling, exact start guard, cachedLatest bound.
  assert.match(dmSrc, /const MAX_DM_EPOCH = 2 \*\* 32;/);
  assert.match(est, /const heldAtStart = convKeys\.get\(cacheKey\(convIdHex, epoch, ctx\.wallet\)\);\s*if \(heldAtStart\) \{\s*if \(sendable\.has\(cacheKey\(convIdHex, epoch, ctx\.wallet\)\)\) return \{ key: heldAtStart, epoch \};\s*throw new Error\('DM epoch already held locally — retry'\);/);
  assert.match(fnBody(dmSrc, 'function cachedLatest'), /epoch <= 0 \|\| epoch > MAX_DM_EPOCH\) continue;/);
  // Round 9: epoch ceiling and never minting over a key held at that epoch.
  assert.match(est, /epoch > MAX_DM_EPOCH\) \{\s*throw new Error\('DM epoch space exhausted'\);[\s\S]*?const heldAtStart = convKeys\.get\([\s\S]*?throw new Error\('DM epoch already held locally — retry'\);[\s\S]*?const targets = await getConvTargets/);
  assert.match(est, /return \{ key: heldSend, epoch \};\s*\}\s*if \(convKeys\.has\(cacheKey\(convIdHex, epoch, ctx\.wallet\)\)\) \{\s*[^\n]*\n\s*convKey\.fill\(0\);\s*throw new Error\('DM epoch already held locally — retry'\);\s*\}\s*cacheConvKey\(/);
  assert.match(fetchFn, /ep <= 0 \|\| ep > MAX_DM_EPOCH \|\| env\.epoch !== ep/);
  assert.match(fnBody(dmSrc, 'function cachedLatest'), /if \(!Number\.isSafeInteger\(epoch\) \|\| epoch <= 0 \|\| epoch > MAX_DM_EPOCH\) continue;/);
  // Round 11: the send's establish clears only its own dedupe entry.
  assert.match(send, /if \(establishing\.get\(convIdHex\) === started\) establishing\.delete\(convIdHex\);/);
  assert.doesNotMatch(dmSrc, /\.finally\(\(\) => establishing\.delete\(convIdHex\)\)/);
  // Vault-restored keys stay decrypt-only.
  assert.doesNotMatch(fnBody(dmSrc, 'export function importConvKeysFromVault'), /sendable/);
});
