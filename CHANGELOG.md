# Changelog

All notable changes to the Ogmara web application will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.95.0] - 2027-01-01

### Added

- **Creating a channel suggests a slug.** It is made from the display name while you type, also for Cyrillic and Japanese
  kana. For Chinese characters there is a neutral suggestion that you can change. What you type yourself is never replaced.
- **The app shows at once whether a slug is free.** It asks the smart contract. If a suggestion is taken, you get a free
  one. If the slug you typed is taken, one is offered. A slug you registered
  before is shown as yours, so you can finish a channel that was interrupted without paying again.

### Changed

- The form asks for the channel type and the name first. Once "Private" is selected, nothing is looked up.
- **Private channels have no slug field any more.** Their slug was never registered and never unique, so a public channel
  could always have the same one. The app now makes an internal slug. Existing private channels do not change.
- Search asks the node and no longer looks only at the first 50 channels (l2-node 0.169.0). It shows up to 50 matches.

### Fixed

- A private channel with the slug `ogmara` can no longer take the place of the official channel in the list.
- Channel settings: names and descriptions that are too long for the node are refused with a clear message.
- All texts of the form are translated.

## [0.94.2] - 2027-01-01

### Fixed

- **Creating a public channel no longer mixes it up with another channel of the same name.** The app asked the node for the
  new channel by its name and could get a private channel you are in, or one that someone else registered at the same
  moment. Creation then failed after the payment, or opened the other channel. The app now asks the contract, before and
  after the payment, and checks that the new channel belongs to your wallet.
- **Names and descriptions that are too long are refused before the payment.** The node counts bytes, so 33 Cyrillic or 22
  Chinese characters were already too long, and the channel was paid for but stayed without a name.
- A name that is taken, or that starts or ends with a hyphen, is reported as such. With the built-in wallet the app showed
  a message about wrong transaction fees instead. The same applies to every other contract call that is refused.
- **Creating a channel whose name you already registered** completes it if it was paid for but never published. A finished
  channel is left alone, and the app says that you already have it.
- Changing the channel type while the payment is being confirmed no longer leaves the paid channel unpublished.
- An error during the creation stays visible when the account changes meanwhile.

## [0.94.1] - 2026-12-30

### Fixed

- **A device that lost its encryption keys can read new direct messages again.** This happened when the keys were gone but
  the device was still registered. It then could not read anything until the sender's key changed for another reason. Now
  the sender's app makes a new key with the next message, or up to ten seconds later if it has just looked for new devices.
  This needs a node with l2-node 0.167.0. Messages sent in the meantime stay unreadable on that device.
- **Direct messages stay readable when the connection breaks while a new key is sent.** The app remembers which key
  numbers it has used and takes a new one for the next attempt, also on older nodes and after changing the node.
- Direct messages can be read with all keys in the key backup, including those that a program with the Rust SDK added.
- A new device of the other person gets the key before your next message is sent, not after it. If the node is slow,
  the app waits two seconds, or up to ten if a new key is needed and the current one still works for others.
- **Two of your own devices that write to the same person at the same moment** no longer make two different keys with the
  same number, if both use the same node. That could make messages unreadable for good. This needs a node with
  l2-node 0.167.0.
- If nobody on the other side could read a message with the current key and no new one can be made, the app now reports an
  error and keeps your text, instead of sending something unreadable.
- If you open another conversation while a message is being sent, the message no longer appears there.
- **Changing the account while a direct message is being sent:** the message is not sent, and no key of the old account gets
  into the session and key backup of the new one.

## [0.94.0] - 2026-12-29

### Security

- **Photos and videos lose their private data before the upload** (`@ogmara/sdk` 0.79.0): place, time and camera.
  This applies to chats, direct messages, news, avatars and channel logos, encrypted or not. The
  picture is not recompressed.
  - Subtitles, chapters, 360° photos and videos, and HDR photos keep working. A subtitle track is removed only when it
    holds camera data such as GPS coordinates. iPhone photos in Apple's own HDR format may lose
    the HDR effect.
  - Files that can't be cleaned (TIFF, camera raw, PSD, damaged photos or videos) are not sent, and the app says why.
  - WebM, AVI, MP3, PDF and SVG files are not cleaned.
  - Files uploaded earlier keep their data.

### Fixed

- A failed upload from the paste or attach button in chats and direct messages now shows a message. Before, nothing
  happened.

## [0.93.5] - 2026-12-29

### Security

- **A node can no longer obtain a login for another node** (`@ogmara/sdk` 0.78.0). The app signs its logins for one node
  and took that node's ID from the node itself. A hostile node could name another one and use the login there. The ID is
  now checked in the on-chain registry before anything is signed. The app does not choose a node that names another
  node's ID, leaves one in use for the fastest other node, and says why it can't be used when you pick or add it in the node list.

## [0.93.4] - 2026-12-28

### Changed

- The title of a news post keeps its normal color when the mouse is over it. A click still opens the post.
- The "Commented on …" line above a comment in the news feed keeps its normal color as well.

## [0.93.3] - 2026-12-27

### Security

- **Payments through the Klever Extension are checked in the transaction itself.** The app now also reads the sender
  in it, before it is signed and again before it is sent. A payment from another account is refused, whatever account
  the extension reports.

## [0.93.2] - 2026-12-27

### Fixed

- **With another account selected in the Klever Extension, creating a public channel, unlinking a device or sending a
  tip ran for that one.** It paid, owned the new channel, and the device stayed linked. As for registering since 0.93.1,
  the app now stops before anything is signed and says that another account is selected.
- With the Klever Extension, linking this browser by transaction failed after reloading the page, until the wallet was
  connected again.

## [0.93.1] - 2026-12-27

### Fixed

- **Registering on the Wallet page with the Klever Extension stored the device's key as the wallet's public key.** The wallet's own
  key is stored now, as on the profile page. Existing entries are harmless: only the "verified" badge reads them.
- **Linking a device by transaction ended in "Not registered"** for a wallet that is not registered on chain. The Wallet
  page now says that it has to be registered first, instead of offering the link. Opening that form asks the
  node again, for a wallet registered a moment ago.
- **With another account selected in the Klever Extension, registering or linking a device ran for that one.** It
  paid, and got the key of the wallet connected here. The app now stops before anything is paid.
- After a quick change of the account, the registration status of the previous one could be shown.

## [0.93.0] - 2026-12-27

Needs contract 0.13.0 for linking a device by transaction: the older contract refuses it, and the network fee is lost.

### Security

- **Linking a device by transaction needs the device's own signature** (contract 0.13.0). Before, any
  registered wallet could claim a device of somebody else that was not linked yet. On the Wallet page, "Link this browser"
  does it for the browser in use; for a bot, paste a link code made with sdk-js 0.77.0. It works
  for one hour and only for that wallet, and is checked before anything is paid.

### Fixed

- **"Re-keying" without an end when two nodes had settled on different keys** for the same public channel.
  If this device holds the key of the node in use, it now writes with that one. Otherwise the chat offers "Create a new
  key", which reaches the members on both nodes, as desktop and mobile already do. When the app
  moves to another node, it asks that node which key counts before it writes.

### Removed

- The unused starter of a K5 link, which could not work with the new contract.

## [0.92.0] - 2026-12-26

### Fixed

- **A valid channel key could be replaced.** When two devices created the first key of a public
  channel at the same time, the one that did not receive the other's key went on to create a second
  one, and all members had to wait for that. The same happened when a device held only the channel's
  old key from before keys were agreed through the node. Public channels now keep their key, as on
  desktop and mobile.
- **A single member could keep others from writing in a public channel** by starting new keys again
  and again. The app now goes on with the current key until a new one is final.
- **"Waiting for the channel key" did not say what to do.** In a public channel the app now says that
  this device has not received the key yet, and that your other device or a member who has it can
  pass it on.

### Added

- **"Create a new key"** for the case that nobody who has the key of a public channel comes back.
  It asks first, because all members then need the new key.

## [0.91.3] - 2026-12-26

### Fixed

- **Joining an encrypted channel with an unlinked device led to waiting forever for the key.** The
  join was stored for the device instead of the wallet. The app now makes sure that the device is
  linked first and asks the wallet to sign when it is not. A channel that is only opened is joined
  as soon as the device is linked.
- **"A member's device needs an app update" was shown without a reason.** The member list of a
  channel can hold a leftover entry of a device that joined before it was linked to its wallet.
  Such entries are now ignored.

## [0.91.2] - 2026-12-26

### Fixed

- **A trending topic tapped in the menu of a phone browser seemed to do nothing.** Its page opened
  behind the menu. The same went for the top bar of the classic design and for the buttons in the
  notices about device links and the key backup.
- **The back arrow could leave the app** after the browser's own back button had been used. It now
  also finds its way after the page was reloaded, and stops where the account or the node was changed.

## [0.91.1] - 2026-12-26

### Fixed

- **A link pasted into the open tab of a phone browser stayed hidden behind the menu.** Its page
  is shown now, also when the browser's back button leads to a page while the menu is open.
- "Channel settings" in the menu of a channel opened behind the channel list on a phone.

## [0.91.0] - 2026-12-26

### Changed

- **The app starts with the news.** Before, it started with the chat. On a small screen the
  news are shown right away, and the menu is one tap away. A start page chosen in the
  settings stays as it is.

### Fixed

- **A link opened in a phone browser showed the menu instead of the linked page**, for example
  a shared post, a channel or an invitation. The same happened after reloading the page.
- After opening a shared post, "back" went from the news to the post again, in a circle.
- After choosing the current page again in the menu, "back" could leave the app.
- The remembered place in the news could jump to the newest post while the menu was open.

## [0.90.4] - 2026-12-26

### Fixed

- **A payment could be made twice after a lost answer.** When the connection broke off right
  after sending, the app said "failed" although the transaction may have gone through. It now
  looks the transaction up first, and a new try cannot be executed in addition to it, also
  after a restart (built-in wallet; the extension sends on its own). The message names the transaction with its explorer page.
- **A tip note with an emoji or letters such as Cyrillic or Japanese made the tip fail**
  before anything was sent. Such notes now go through.
- A tip could be 0.000001 KLV less than typed because of rounding.

## [0.90.3] - 2026-12-26

### Fixed

- The poll of the unread counts was started six times at every start.
- A node that is busy (429) is asked again after a short wait. Before, views showed "API error
  (429)" and the node counted as unreachable (sdk-js 0.76.0).

### Security

- **After an account switch, a request of the new account could get the answer meant for the
  previous one.** Equal requests running at the same moment share one answer, and they were
  matched by address (URL) alone. They are now matched by account too.

## [0.90.2] - 2026-12-25

### Changed

- **The start chooses the node by latency first.** The app now remembers the nodes that
  answered before, asks all of them at once and takes the fastest, usually within a tenth
  of a second. Before, it waited for the full search (registry, node lists), which takes
  seconds and meanwhile loaded everything from the node used last. The full search now runs
  after the start.

### Fixed

- **The app could stay on a slow node.** When a fast node did not answer in the busy first
  seconds of a start, the app kept the slow one for the whole session. It now looks again
  after every start, and once more when the node is still slow.
- **A favourite node (★) that misses the start is asked again** about 5 and 35 seconds later, and
  the app goes back to it. A favourite is never left for a faster node.
- Clicking into the node address in Settings and leaving it unchanged no longer switches back
  to the node shown there.
- A node removed from the list is no longer asked at the next start.

## [0.90.1] - 2026-12-25

### Fixed

- **A first start could be slow and end up on a far-away node.** The app no longer waits
  longer than 3 s for a node that does not answer (before: 5 s), and it searches once
  instead of twice. After a first start it looks once more and moves to another node
  when that one is clearly faster.
- **A saved node that is gone no longer delays the start by 10 s or more.**
- A node that starts to answer and then stalls no longer blocks the search until the app
  is restarted.
- **The fastest node is measured more reliably.** Each node was timed once, including the
  connection setup, so one lost packet could make the nearest node look like the slowest.
  Each node that answers is now timed twice and the better time counts. The times in the
  node list are therefore often lower than before.
- **The node used last is kept at the next start** unless another one is at least 50 ms
  faster. Before, two almost equally fast nodes could take turns at every start.

## [0.90.0] - 2026-12-25

### Added

- The node list shows for each node whether it is on mainnet or testnet. Picking a node
  can switch the network, and on mainnet transactions cost real KLV. A node that cannot
  be reached is labelled by its last recorded report, or not at all.

## [0.89.4] - 2026-12-25

### Fixed

- **After moving from testnet to mainnet (or back), "Message-key backup paused"
  stayed on screen and Retry did not help.** The app remembered per wallet that a
  key backup exists, but not on which network, so it took a new network's empty
  answer for a lost backup. It now remembers this per wallet and network, for both
  backup formats, for the recovery code and for the reminder to create one.
  Existing records stay valid for testnet, and for mainnet if the app was used
  there before the update.
  **If you already moved to mainnet with an older version,** the message can stay after
  the update: the app cannot tell whether a mainnet backup once existed. If you
  never had a backup on mainnet, choose "Replace" once to end it.
- The check on other nodes before a first v2 backup is created also counted known
  nodes of the other network. They could never confirm, so the backup was not
  created automatically.
- That check now goes through the list of known nodes until it has found enough on
  the right network, instead of only looking at the first few. A node it did not
  get to counts as "may have a backup", so no new one is created over it.
- A node known under two addresses could confirm twice that no backup exists, even
  the connected node itself. Each node now counts once, and one that refuses to
  answer counts as "may have a backup".
- "Restore with recovery code" said that no backup exists when other nodes
  that may have one could not be asked. It now reports a failure.
- If the first request to the node failed, the network stayed unknown for the whole
  session. It is now asked again until it answers.
- With the app open twice (two browser tabs), choosing a node on another network in
  one no longer changes the network the other one works with.

## [0.89.3] - 2026-12-25

### Fixed

- On a first visit the news feed could show an error right after the first node
  was found, because the first requests still went out without a node address.
- On a first visit the status bar stayed on "Loading" until a reload.
- After connecting a wallet or relinking a device, live direct messages only
  arrived after a reload.
- After disconnecting a wallet, the live connection stayed signed in as that
  wallet until a reload. It is now replaced by an anonymous one.
- A browser that saved testnet before 0.88.0 could be put on a mainnet node for
  one session.
- When a node was only found by a retry, the app opened without live updates
  and without fixing its network. It now reloads once with the node it found.

### Changed

- The build now fails if its output files import each other in a circle.

## [0.89.2] - 2026-12-24

### Fixed

- The verification cost panel showed about 4.4 KLV network fee; it is about
  11 KLV. The verification fee itself was already read live and correct.

## [0.89.1] - 2026-12-24

### Fixed

- **On-chain device linking and revoking in the wallet page never worked.** The
  device key was sent as 32 raw bytes, but the contract stores keys as their
  64-character hex text and refused the call ("Invalid key length"). Keys are
  now sent as hex text: lowercase when linking; when revoking, in the spelling
  the key is linked under on-chain.
  `updatePublicKey` (not used by any screen) had the same mistake.
- The wallet page said "Transaction confirmed" as soon as a transaction was
  sent, even if the contract then refused it. It now waits for the on-chain
  result and shows the reason if the transaction failed.

### Changed

- The Messages / Channels / Profile checkboxes are gone. Nodes never enforced
  them: a linked device always had full access. The page now says so in all
  seven languages, and always requests a full link. l2-node 0.158.0 stops
  linking devices with limited on-chain delegations.

### Security

- Pinned `parse5` to 8.1.1 through `overrides` (GHSA-wp8c-jm64-5g84, high:
  denial of service). Build tooling only; the built app is byte-identical.
  Remove the pin once `babel-plugin-jsx-dom-expressions` requires a patched
  version.

## [0.89.0] - 2026-12-16

### Added

- **Post-quantum activation rotation** (protocol §8.1.6, clients §8.4 5b; plan
  Phase 6). Only where the configured network's activation is set and has
  passed — testnet from 2027-01-08T00:00:00Z; never on mainnet (active from 0):
  - **Private channels** (private-range id or a pinned creator): a channel whose
    trusted key was established before the activation (or has no `key_ts`)
    moves to `epoch + 1` before the next send or cover. A send rotates at once
    (the user sees "re-keying…"); opening the channel or a background cover
    pass waits the spec's per-(channel, wallet) stagger (up to 10 min), then
    re-checks whether another member already rotated. A pre-activation key is
    never sent under and never covered (the post-quantum floor, re-checked on
    every send and pass). Public / ReadPublic channels are not forced.
  - **DMs**: your own sending key is not used once its `key_ts` predates the
    activation; the next send opens a fresh epoch above everything either side
    has. Several of your devices may each open one fresh epoch, all readable.
    Never staggered.

### Changed

- Requires sdk-js 0.75.0 (testnet activation value). **A testnet node must run
  l2-node 0.157.0+**: an older node does not report the value and is refused
  for key wrapping ("node/client mismatch").

### Fixed

- **A DM could be sent under a key the node supplied.** Own DM keys served by
  the node are not signature-checked yet, so a malicious node could plant one —
  via a key fetched to show your own messages, or by replacing a restored key's
  bytes — and the next send used it. Now only a key this device created, or the
  first key it picked up while it had none, is used for sending; keys fetched to
  decrypt and keys restored from the backup are used to decrypt only, and a
  fetch never replaces a sending key. A node answer for another epoch than the
  one asked for is refused. (The first pick-up, also after a restart, and the
  check right after creating a key still trust the node until own keys are
  signature-checked.)
- After an app restart, a contact's newly added device receives your current
  DM key with your next message (before, an incoming message could wrap a key
  fetched from the node to it).
- A DM epoch is never created over a key this device already holds (e.g. one a
  backup restore brought in meanwhile), and DM epochs above 2^32 are refused, so
  a hostile node can no longer make a conversation silently undecryptable.
- A DM key creation still running from before a sign-out and back no longer
  clears the in-progress marker of a newer one (which could start a second key
  at the same epoch and leave some of the contact's devices unable to read).
- **A DM re-key could reuse an epoch one of your devices already holds**, which
  could make your messages unreadable for the other side, or send under an old
  key again. When your device list or any of your own devices' key slots could
  not be read, that read counted as "no key" (and this device's own slot counted
  as empty when its key did not unwrap). Now every own slot is read (with
  retries) and its epoch counts whether or not it unwraps here; a failed read
  makes the send fail instead (retry it). The new epoch is also above the
  epochs this device knows locally and, on l2-node 0.157.0+, above the highest
  epoch any of your devices ever used (also revoked or replaced ones the device
  list no longer shows). Matters more from the activation, when every
  pre-activation DM key re-keys.
- A pre-activation channel key that is not yet trusted-final is no longer
  wrapped to newly added devices by the cover pass.

### Security

- Dependencies (build/dev tooling only, nothing shipped): vite 7.3.8
  (GHSA-p4f5-76q4-ffq7, dev server RCE when exposed to the network) and semver
  6.3.2 (GHSA-rfgr-cjwv-66j6, ReDoS), via `npm audit fix` (no major bumps).

## [0.88.1] - 2026-12-09

Follow-up to 0.88.0 from the mobile 0.62.0 audits (cross-client patch).

### Fixed

- **Messages could become unreadable after a device-key rotation.** A channel
  key wrapped to this device before its key was rotated failed author
  verification with the current keys only; it is now verified again with each
  retired key (only when the unwrap itself failed, retired keys wiped after
  use), also for this device's own wraps in the epoch flow.
- **Key backup v2 "Replace" minted even when the check of the other nodes
  itself failed** (it read as "no other copy"); it now fails instead and
  replaces nothing. (Peers that answer nothing or time out still count as having
  no copy, as before — Replace is the user's explicit, twice-confirmed choice.)
  The shared vault engine is identical in web, desktop, mobile and the bot.
- "N devices need an update" notices use the singular for one device.

### Security

- **A node listing thousands of device rows could freeze a DM send.** Each row's
  post-quantum key was verified in one unbounded batch; now only the newest row
  per device, at most 32 per wallet, verified one at a time with yields (nodes
  keep at most 10 active keys per wallet, so honest nodes are unaffected).

### Added

- E2E self-check (`__ogmaraE2E`) lists the wrap algorithm of recently unwrapped
  channel keys (0 classic, 1 hybrid; key prefixes only).

## [0.88.0] - 2026-12-08

Post-quantum hybrid key wrapping and key vault v2 (protocol §2.4, §2.5.1,
§8.1; clients §8.2, §8.4 5b, §8.5.1; post-quantum plan Phase 5). Requires
`@ogmara/sdk` 0.74.0 and works against l2-node 0.156.0+ (`/health` features
`pq_kem_v1`, `key_vault_v2`). On a node without `pq_kem_v1` it wraps classic
only while the post-quantum gate is off (testnet today); with the gate on
(mainnet) such a node gets no wraps ("node needs update"). A node without
`key_vault_v2` gets the v1 backup only.

### Added

- **Device KEM key.** Every account gets a random X-Wing seed in its own
  IndexedDB slot (`device_kem_seed::<address>`, `VAULT_VERSION` 2; written in
  one transaction so two tabs never mint two seeds, read back before first
  use, never device-global). On a node with `pq_kem_v1` the device publishes
  a v2 binding of its current `enc_pub` (one wallet prompt for an Extension /
  K5 account, through the existing re-bind backoff; postponed while the
  node's `/health` can't be read). A different `kem_pub` is never published
  for one `enc_pub`: our own row carrying another wallet-signed KEM key (a
  lost seed) rotates the whole device key.
- **Hybrid wrapping.** DM and channel keys are wrapped with X-Wing to every
  device whose KEM key verifies (`verifyEncKeyKem`); this device's own wrap
  uses its local KEM key. Unwrapping dispatches on `wrap_alg`, and a failed
  unwrap also tries the archived keys of an earlier rotation. Devices that
  can't take a hybrid wrap once the gate is on are skipped and shown ("this
  person's devices / N member devices / N of your devices need an app
  update"); a node without `pq_kem_v1`, a node whose activation value differs
  ("node and app disagree"), and a node refusing a wrap as classic
  (`key_wrap_pq_required`) each get their own message.
- **Key vault v2.** The same verified wallet signature now also opens a v2
  vault (random root key in slots). It is restored before v1, published
  (then read back and opened) before v1, and published on its own while v1
  is blocked; v1 keeps being written. The first v2 vault is created only as
  decision D34 allows (a new wallet, or the 404 confirmed on other
  `key_vault_v2` nodes). Before a vault this node lacks is called "missing"
  (or replaced) the other nodes are asked for it; copies they serve under the
  same root key are merged (keys and recovery slots) and copied to the
  current node (copies under different root keys: one root key is kept, the
  keys of all are merged); a copy in a newer format blocks as "needs an app
  update" and is never overwritten, and a copy this wallet can't open blocks
  as "unreadable" — the recovery code then also opens a copy only another
  node holds. Banner states: v2 unreadable (recovery code, or Replace behind
  two confirmations), v2 missing, v2 needs an app update, and "your recovery
  code no longer works"; a one-time nudge suggests a recovery code after the
  automatic v1 → v2 migration.
- **Recovery code** (Settings → Recovery code): shown once as 9 groups,
  confirmed by retyping 2 groups, saved only after the node serves it back.
  "Use recovery code" opens a v2 backup the wallet can't open and re-seals
  this wallet's slot.
- `__ogmaraE2E` shows the local KEM key prefix, each directory row's claim
  version and KEM key prefix, the node's PQ state and each DM key's
  `wrap_alg`.

### Changed

- **The configured network is pinned** (user decision 2026-12-08). It is no
  longer overwritten from a node's stats: a network already saved is pinned
  on the first 0.88 boot as it is, a fresh install adopts its first node's,
  and only an explicit node choice (node picker, Settings node URL) moves it.
  The API client, peer clients and the WebSocket set `expectedNetwork`, so a
  node reporting another network is refused before anything is signed for
  it; boot node selection skips such nodes.
- Every DM key wrap carries its key's constant `key_ts`. A key restored from
  the vault without one is read from this device's own wrap; a key no own
  wrap has it for (pre-0.88) is not re-wrapped — the next send starts a fresh
  epoch above the highest epoch held in ANY of my devices' slots.

### Security

- **The post-quantum gate never takes its network from a node.** Hybrid-only
  wrapping is decided from the configured network; a node whose
  `pq_kem_activation_ms` differs from this app's value gets no wraps.
- **`enc_key_revoked` is not acted on from one node's answer.** The device
  keys are rotated only when another known node on the configured network
  that lists `pq_kem_v1` also refuses the same signed binding as revoked, at
  most once per account per day. (Known nodes include ones the connected
  node advertised, so this raises the bar rather than proving the revoke;
  verifying the wallet-signed revoke itself comes later.) The old secret and
  seed are archived first in one compare-and-swap transaction — a rotation
  another tab already did is never repeated over a fresh key — never deleted,
  and still tried on unwrap. Without a confirmation the device keeps its
  keys (trace only).
  `enc_key_revocations_full` and `key_wrap_pq_required` are never retried in
  a loop.
- **Old clients against `key_wrap_pq_required`** (derived from reading the
  0.87.0 code, not observed at runtime; the node answers
  `400 {"error":"key_wrap_pq_required"}`): a DM send
  fails with that raw error in the send bar and nothing is sent; a channel
  cover logs the target as rejected and skips it. No crash, no retry loop.
- `npm audit`: 0 vulnerabilities.

### Known limitations

- A recovery code can be created and used, not yet replaced or removed (the
  new-root-key rotation for that, with its pending-key storage, comes later).
- Signed `key_ts` of DM keys (`?proof=1`) and the activation rotation are
  Phase 6; today the node-served `key_ts` only feeds re-wraps, which the node
  bounds.
- "Needs update" is shown as counts, not per device.
- If other nodes serve key-backup copies under DIFFERENT root keys (two
  devices created the first one at once, or a Replace elsewhere), one root is
  kept — nodes don't say which copy is newest — and the keys of all are
  merged; recovery codes of the dropped root stop working (the device that
  made one is told).
- One node serving a backup record that CLAIMS a newer format version (an
  older app can't verify that claim) holds the new backup in "needs an app
  update", even when another copy opens; an unparseable record does so only
  when no other copy opens. Nothing is overwritten either way, the v1 backup
  keeps being written, and Retry or another node gets out of it.

## [0.87.0] - 2026-12-03

### Changed

- **`@noble/hashes` 1.8.0 → 2.4.0 and `@noble/ciphers` → 2.4.0**, pinned exactly
  (runtime crypto dependencies; no advisory — alignment with `@noble/post-quantum`
  for the planned hybrid key wrapping). Published tarballs verified: SLSA
  provenance, no install scripts, lockfile integrity matches the registry.
  Known-answer checks show PBKDF2, HKDF, AES-GCM, SHA-512 and Keccak-256 outputs
  byte-identical to 1.8.0; 2.x throws on string input instead of hashing it.
  Imports use the `.js` subpaths. Requires `@ogmara/sdk` 0.73.0.

## [0.86.1] - 2026-12-03

### Security

- **`i18next` 25.10.10 → 26.7.2** (GHSA-6jcc-5g8w-32mx: `deepExtend` recursed
  into inherited built-ins, allowing corruption of shared built-in objects,
  DoS). Runtime dependency, shipped in the app bundle. Every 25.x release is
  affected, so this is the 26.x major; web uses none of the options 26.0.0
  removed, and the version now matches desktop (`^26.7.2`). `npm audit`: 0.

## [0.86.0] - 2026-11-20

Message permalinks (spec 06 §6.5, `docs/planning/message-permalinks-plan.md`
web phase). Requires `@ogmara/sdk` 0.71.0. Jumping to a message needs l2-node
0.150.0+ (`around=` cursor); older nodes fall back to the newest page.

### Added

- **One-request jump to a shared message.** Opening `#/chat/<id>?msg=<hex>`
  issues a single `getChannelMessages(id, { around, limit: 50 })`, centres the
  target and highlights it (flash plus an accent bar that stays until the
  user scrolls or taps in the message list or presses a key there, or 10 s). The view then becomes a detached
  "jump window": scrolling up pages `before` (gated on `has_more_before`,
  else `has_more`), scrolling down pages `after` (gated on `has_more_after`)
  until it meets the live tail and merges back into the normal flow. While
  detached, a "Viewing older messages · Jump to present ↓" banner is shown,
  live messages are held back (counted on the banner, merged on return) and
  the poll, read marker, auto-scroll and message-cache write are paused. The
  rows the view held before the jump (live messages, unconfirmed sends,
  loaded history) are held back too and restored on return, never dropped;
  if the live buffer overflows its cap (1000) the newest page is refetched on
  return. The channel is marked read only once the view rejoins the live end
  (attach to the tail, jump to present, or a jump that fell back to the
  newest page). An account change re-arms the jump — including the session
  being restored after first render, so a permalink opened in a new tab jumps
  as the signed-in user — and every jump response is re-checked against the
  account that requested it. The banner's "N new" counts only messages that
  arrived live while detached.
  Sending from a jump window returns to the present first. Encrypted
  channels decrypt the replaced window through the existing decrypt path.
- **Distinct outcomes instead of one "Message not found" toast:**
  `target_found: false` shows "This message isn't on your current node." with
  the node picker inline (a switch reloads and retries the link); a node
  without `around` support lands on the target only if it is in the newest
  page, else says the node can't jump. A failed request is classified via
  the channel record (plan §9): "You don't have access to this channel." (with
  a Join button when the channel is public) vs "This channel no longer
  exists."; anything else says the link couldn't be opened.
- **News comment links** (`#/news/<post>?c=<comment>`): a Share button on
  every comment, and opening such a link scrolls to and flashes the comment.
- **Copy-link toast for private / encrypted channels:** "Link copied — only
  members can open it" (plan §8.6).
- `<meta name="referrer" content="no-referrer">` in `index.html` (plan §8.4).
- New i18n keys in all 7 locales: `share_link_copied_members`,
  `share_comment_link`, `permalink_jumping`, `permalink_viewing_older`,
  `permalink_jump_present`, `permalink_jump_present_new`,
  `permalink_not_on_node`, `permalink_try_other_node`,
  `permalink_node_outdated`, `permalink_load_failed`, `permalink_no_access`,
  `permalink_channel_gone`, `permalink_join_channel`.
- Tests: `lib/share.test.ts`, `lib/permalinkRoute.test.ts`,
  `lib/jumpWindow.test.ts`.

### Changed

- The 15 s poll drops its result when a jump started or the account changed
  while it was in flight, so it can no longer append the newest rows into a
  detached jump window (a silent gap that could reach the channel cache) or
  land one account's page in another's view.
- `lib/share.ts`: `buildChatShareUrl` / `buildNewsShareUrl` (now with an
  optional comment id) / `buildChannelInviteUrl` are thin wrappers over the
  SDK's `buildPermalink`; `SHARE_BASE` stays the one constant self-hosters
  patch, and is accepted on the parse side too (`SHARE_PARSE_OPTIONS`). An
  invite host hint the shared parser would reject is now dropped instead of
  emitted; channel ids must be canonical positive integers.
- Every inbound link goes through the SDK's `parsePermalink`
  (`lib/permalinkRoute.ts`): the router exposes the parsed target as
  `Route.permalink` and the chat `?msg=`, news `?c=` and join `?node=` /
  `inv=` are read only from it, so a malformed or hostile link is ignored
  silently. Ogmara links inside messages are parsed the same way and opened
  in-app via the canonical route rebuilt from the parsed ids. The join page
  keeps its `validateNodeUrl` gate and shows only the hint's host; legacy
  double-encoded `?node=` hints still resolve.

### Known limitations

- On a node that omits `has_more_after`, forward paging from a jump window
  infers the tail from a short `after` page. A short page that is not really
  the tail makes the window re-attach early, and the newest page fills in
  above a gap until the channel is reopened. Nodes 0.150.0+ send the exact
  flag, so this only affects jumps that land via older nodes' fallback.

### Removed

- The deep-link pagination loop (`MAX_DEEPLINK_PAGINATES`) and the
  `share_link_unavailable` ("Message not found") string.

## [0.85.0] - 2026-11-03

Private-channel "verify before cover" (protocol §3.9.2, spec 05 §8.4 item 5)
and node-arbitrated key epochs (protocol §8.1.5; requires l2-node 0.143.0+
`key_commitment_v1` and `@ogmara/sdk` 0.68.0). Before wrapping a private
channel's epoch key to another member, the client now re-verifies that
member's signed membership evidence itself instead of trusting its node's
member list. Every new channel key epoch is established or adopted through
the SDK's shared `establishEpochKey` protocol (the client's own
stagger/tie-break protocol is gone — it could fork an epoch for good). Public
(encrypted) channels keep their cover rules but never rotate. Includes the
fixes from both audit rounds of the verify-before-cover work (noted inline).

**Behaviour change users will see:** after a removal (kick/ban/leave) from a
private channel, members re-key and can send again only once the new key is
FINAL on the node — about 2 minutes. The chat shows "Re-keying the channel…"
meanwhile; sending reports the same and keeps the text. Only the very first
key of a brand-new channel whose only member is its creator is used
immediately.

**Behaviour change — hard requirement l2-node ≥ 0.143.0** (deploy order:
node fleet first; the testnet fleet runs 0.143.0). Encrypted-channel keys
received from a node are used to SEND only after they verify against the
node's key commitment and an author-verified wrap. On a node without the
commitment endpoint (pre-0.143.0) members that did not establish the key
themselves cannot send in encrypted channels (decryption keeps working).

### Added

- **Verify before cover for private channels** (new `lib/privateCover.ts`,
  wired into `lib/channelCrypto.ts`). Every cover path — cover-on-join (chat
  view + the sidebar's `channel_members_changed` handler), first-epoch
  establish and removal rotation — passes the member list through the SDK's
  `filterVerifiedMembers` (`POST /channels/{id}/member-proofs`) and wraps the
  key only to our own wallet (always included explicitly) plus the members
  that verify. Positive verdicts use a per-account `MemberProofCache`
  (replaced, not cleared, on every account change and captured per pass).
- **Only wallet-bound enc keys on private channels.** Each target device row
  goes through `verifyEncKeyBinding`; `invalid` AND `unbound` rows are never
  wrapped to (pre-mainnet decision, no legacy exception — a node could mint
  an unbound row for any wallet). Per device, a bound row always beats an
  unbound one and the newest signed `ts` wins deterministically, so a
  node-supplied `created_at` can no longer shadow a bound row.
- **Own enc-key re-bind** (`lib/encBindingPolicy.ts`, `deviceEnc.ts`). The
  binding check now verifies our own row's wallet signature. A built-in
  wallet whose own row is not wallet-bound re-publishes its
  `DeviceEncBinding` (same enc key, fresh timestamp — re-binds it) on the
  next restore/connect, silently and guarded by scope + switch generation.
  For Klever Extension / K5 accounts that would be a NEW wallet prompt on a
  path that shows none today, so it is skipped and logged; their marker is
  cleared on disconnect, so the next connect re-publishes through the
  existing (already prompting) binding path.
- **Node-arbitrated key epochs via the SDK** (new `lib/epochWiring.ts`,
  wired in `lib/channelCrypto.ts`). Seed, removal rotation, adoption, heal
  and resume all call `establishEpochKey` (`confirmMode: 'final'`) with every
  dependency supplied: an author-verified own-slot fetch
  (`makeOwnWrapFetcher`; wrap authors must be verified members — private
  channels through `filterVerifiedMembers`), the verify-before-cover target
  set, our own binding check, typed `publishChannelKeyEnvelope` publishes
  built by `buildChannelEpochKeyEnvelope` (a fresh envelope per call), a
  per-ACCOUNT `PendingEpochKeyStore`, `EscalationGate` and shared
  `TokenBucket` (replaced, pending keys zeroed, on every account switch /
  disconnect), the account guard after every await, `isFatalError` for
  account changes, a 30 s timeout on every dependency, the local clock, and
  `highestEpochSeen` from AUTHENTICATED evidence only (epochs of messages we
  decrypted, keys we established or verified, commitments other nodes
  reported — never a raw `key_epoch` field). One establishment per channel
  runs at a time.
- **The epoch number being established is persisted** (never the key; per
  wallet scope, keyed by client network + channel, ≤ 200 channels) until a
  terminal outcome. After a restart the next key activity on that channel
  (open, send, kick event) resumes THAT epoch first, so a key our device
  already won is finished with the same pair instead of forking. Resumed at
  most once per epoch per session.
- **Outcome handling.** `escalate`, `split` and `node_lagging` (recoverable)
  rotate to the next / recovery epoch through the SDK's escalation gate
  (once per channel per 10 min); `legacy` and `epochTooLow` pass the gate
  first; at most 2 follow-ups per call. `node_lagging` unrecoverable here /
  `epochTooHigh`, `unconfirmed_exhausted` and refused publishes surface as a
  key issue in the chat; `needs_binding` requests an own enc-key re-bind.
- **Split check against the user's other nodes** (`peerCommitments`): up to
  3 other known nodes are asked for the epoch's commitment with
  `Promise.allSettled` (8 s each, authenticated, `redirect: 'error'`; only
  the user's known nodes, private / loopback hosts rejected). CROSS-CLIENT
  PEER RULE (same in web, desktop and mobile): a 200 commitment is an answer;
  403/404 ("node does not carry the channel / we are not a member there") is
  skipped — neither answer nor failure; 401, network error, timeout and 5xx
  are failures. `[]` when there are no peers or every queried peer said
  403/404; any answer wins (failures ignored); the key stays unconfirmed
  only when NO peer answered and at least one failed.
- **Heal trigger.** A message at our CONFIRMED latest epoch (key with a
  verified pair) that our key cannot decrypt rotates to a new epoch — gated
  by the escalation gate (once per channel per 10 min), only for channels
  that may rotate, never while an establishment runs.
- **Evidence rule.** `highestEpochSeen` counts only messages decrypted under
  a key with a VERIFIED `(key_ts, key_commitment)` pair, verified wraps, our
  own confirmed establishments and peer commitments for the epoch asked
  (`legacy` / `arbitrated` — a peer's `none` is not evidence). A key we hold
  at an epoch makes `epochKnownToExist` true for that epoch only. Rotation
  targets and "already rotated" use only keys with a verified pair, so a
  hostile commitment-less wrap at a huge epoch (or such a key in an old vault
  backup) can no longer push a rotation past what nodes accept and brick the
  channel (regression test).
- **Floor-driven rotations are coalesced** (node-supplied floors from
  `channel_members_changed` / channel records): at most one per channel per
  60 s, requests in the gap collapse into one deferred run at the highest
  floor; with one establishment in flight plus ONE queued follow-up per
  channel (a kick arriving during an adopt/seed is no longer dropped; the
  follow-up is skipped if a confirmed verified key already covers it).
- **Keys carry their arbitration pair.** The in-memory key cache stores
  `(key_ts, key_commitment)` (plus confirmed / legacy state) with each key,
  and a cover at an EXISTING epoch publishes with exactly that pair. Keys
  without one (restored from the key vault, or fetched from our slot for
  decryption) recover it from the node's commitment, checked locally
  (`H(scope, epoch, key_ts, key) == key_commitment`); a key the node itself
  served must in addition come from an author-verified wrap before it is used
  to send or cover, and never takes the "old node / lagging node / legacy
  epoch" fallbacks (a hostile home node could otherwise make us send under a
  key it chose); a node-served key of a legacy epoch moves the channel to an
  arbitrated epoch instead (gated). Keys restored from the key vault are
  treated exactly like node-served ones (a backup may hold a key a node once
  served): decrypt yes; send, cover, evidence and rotation base only after an
  author-verified wrap.
- **Shared channel keyring (sdk-js 0.68.0 `ChannelKeyring`).** The web
  client's own key cache (`ChannelKeyCache` with its vault mapping, alternates
  and early/provisional handling) is replaced by the SDK keyring that web,
  desktop and mobile now share; `lib/channelKeyCore.ts` is a thin adapter
  (`ChannelKeys`: keyring + backup signal + per-slot check state). Semantics:
  - three checks kept apart: *pair-consistent* (the pair re-hashes to the key;
    says nothing about who made it), *author-verified* (our own key or a wrap
    verified by `verifyChannelKeyWrap`) and *final* (the node's final winner).
    Only a key that is author-verified, pair-consistent and not provisional
    (*trusted*) counts as evidence, rotation base, heal epoch or send key;
  - a key served from our slot is held as `fetch` (with its pair) or `legacy`
    (commitment-less), only for the epoch we asked for
    (`acceptFetchedEnvelope`) and never above the node's highest epoch + 256
    (`maxEpoch` on the put; the decrypt path reads the node's highest first
    when this session has not); it becomes author-verified only by re-putting
    the same bytes as `wrap` after our own slot's wrap of exactly that key and
    `key_ts` verified — with `ownSlot` when the wrap's verified author is our
    own wallet (our key, e.g. re-verified after a reload; never member-capped),
    otherwise as another member's wrap under the same `maxEpoch` ceiling and
    `final` only when the node reports that pair as the final winner;
  - legacy (pre-arbitration) channels: the web client has NO signal the node
    cannot forge that an epoch is pre-arbitration (no locally recorded
    activation; `/health` and the commitment state are the node's own claim,
    and pre-0.143.0 nodes are unsupported), so it never sends under a
    node-served legacy key (`bestForSendLegacy` / `allowUnverified` are not
    used). A legacy epoch is moved to an arbitrated one instead (gated, as
    before);
  - **sending uses only a trusted FINAL key**, the highest one up to the
    node's highest epoch + 256 (`bestForSend({finalOnly, maxEpoch})`); the
    early-use first key of a brand-new channel is used only while its
    establishment runs, and is then finalised as our own key (kept and backed
    up, sent under again only once final). Rotation base, "already rotated",
    resume, heal and legacy-move targets use `latestVerified` with the same
    bound — a malicious member's verified wrap at a huge epoch no longer moves
    the channel;
  - after a reload every restored key is a vault key: nothing is sent, and
    the rotation base is 0, until the own-slot wrap re-verifies the key;
  - every put carries the account-switch generation captured with the flow's
    guard: a key that outlived its account is refused (`stale`); in addition
    every wallet-scope change wipes the keyring and the coverage record
    (defense in depth; disconnect already did);
  - early use of a brand-new channel's first key requires a COMPLETE member
    set (an incomplete member-proof pass never counts as "only member");
  - never overwrite: a different key at an epoch is kept (decrypts, backed
    up); a strictly better key promotes itself, ties keep the first seen; a
    second final key from the SDK at a held final epoch is a conflict — both
    kept, logged, gated heal. A 409 on a cover marks the key LOST in the
    client's check state (the keyring never lowers a key) until a fresh
    commitment check says it won;
  - keys are copied in and out: the client compares bytes, wipes the copies
    it gets (decrypt, cover, send — the message key once the message is
    sealed), and `clear()` on disconnect zeroes the keyring's own copies.
- **Key vault backup: union, never shrink, merged before every seal.** The
  export is the keyring's union: every held protected key, every vault entry
  it could not interpret, and node-served history (exported as `S:E#ns<n>`
  within a quarter of the byte budget; backing them up does NOT protect them —
  they stay sheddable, the node can serve them again), under the SDK's
  collision-free names (`S:E`, `S:E#pri`, `S:E#alt5+`, `S:E#ovf<n>`; reads
  `#alt1..`, `~n` and unknown names, the latter kept verbatim). TWO-STEP:
  the record is prepared side-effect free (`prepareExport`) and committed
  (`commitExport`, keys marked persisted) ONLY after the node accepted the
  sealed vault — a failed or stale publish leaves every key as it was. The
  "anything to back up?" check before the wallet is asked for the backup key
  is a cheap count (`heldEpochCount` / `opaqueCount`), no export built. Before EVERY seal the remote vault is re-read,
  opened and merged (`runPublish`): the vault is one last-write-wins record,
  so sealing without it overwrote keys another device of the wallet added
  after our restore. A remote that turned unreadable meanwhile blocks the
  backup (banner: Retry / Replace). A 404 on that re-read for a wallet whose
  vault this device has already seen (`keyVaultSeen`) is `missing` — the node
  lacks a copy that exists elsewhere — and blocks the backup exactly like the
  restore path does, instead of sealing over it (audit r100 B1; before this
  fix the backup published and could overwrite that vault everywhere); a
  first-ever backup (no marker) still publishes, an unknown marker waits.
  Only the user-confirmed Replace of an unreadable or missing vault skips the
  re-read. A failed re-read publishes nothing and is retried with backoff. A provisional key is held back until
  finalised.
- **Backup paused instead of a silent shrink.** When the keyring refuses to
  export — `vault_too_large` (the keys that must be kept exceed the node's
  vault budget) or `opaque_overflow` (more unknown entries than the SDK
  keeps) — nothing is sealed or published and the key-vault banner says
  "Message-key backup paused" with the reason. For `vault_too_large` the user
  can "Free up space" — one level per click, least risky first, each a
  `pruneUnverified` DRY RUN whose counts and size the confirm shows before
  anything is removed: (1) node-served keys no author vouched for (the
  default); (2) other members' non-final wraps, only in the ONE channel that
  holds the most (a flood); (3) alternates restored from the backup, with a
  warning showing how many may be the user's own outranked keys
  (`ownAlternatesAtRisk`); (4) last resort, behind a second, stronger
  confirm: restored primary-name keys (most likely the user's own history).
  Every level keeps each channel's 16 newest epochs and never touches own,
  final or provisional keys; pruned keys stay pruned for the session (not
  re-imported), and the backup is retried. Replace is not offered for a
  paused backup (it cannot help). i18n (7 languages):
  `keyvault_too_large_body`, `keyvault_overflow_body`, `keyvault_prune`,
  `keyvault_prune_confirm`, `keyvault_prune_members_confirm`,
  `keyvault_prune_alternates_confirm`, `keyvault_prune_primaries_confirm`,
  `keyvault_prune_primaries_confirm2`, `keyvault_prune_nothing`,
  `keyvault_pruned`.
- **"Re-keying…" state and key issues in the chat** (`channelRekeying`,
  `channelKeyIssue`): a status banner while this account establishes or
  adopts an epoch, else the last problem (node cannot take the key, own
  device re-linking, members not agreed yet). `buildEncryptedChannelMsg`
  returns `'rekeying'` alongside `'waiting'`.
- **Own enc-key re-bind gating** (`encBindingPolicy.ts`, `deviceEnc.ts`). A
  re-bind of our own unbound row never runs against a node older than
  0.142.0 (`/health` version / `key_commitment_v1`; unknown = no), and is
  backed off 1 h → 4 h → 24 h per (wallet, device, enc_pub), 1 h after a 429
  (the node allows 10 DeviceEnc envelopes per wallet per hour). The epoch
  protocol's `needs_binding` request is SINGLE-FLIGHT per wallet (channels in
  parallel collapse into one attempt, then at most one per minute), every
  publish it starts is node-gated and backed off, and it NEVER opens a wallet
  prompt for an Extension / K5 account (the connect path prompts as before).
- **Per-wallet persisted creator pin and seen removals**, keyed
  `${network}:${channelId}` in the wallet scope. The creator returned by the
  first verification is pinned (never overwritten) and passed as
  `pinnedCreator` afterwards; a private channel this client creates pins its
  own wallet at creation (only for an id in the private range). Seen removals
  are stored one key per channel (≤ 256 newest entries, ≤ 24 KiB) with an LRU
  over ≤ 200 channels, merged in (max per wallet), never replaced; drops are
  logged. Both live in the wallet namespace: another account never sees them
  and a disconnect wipes them.
- Tests (keyring adoption): `channelKeyCore.test.ts` rewritten against the
  REAL SDK keyring and real commitments (31: fallbacks never for node-served
  / vault keys, wrap verification of exactly the held key, FINAL-only send,
  early key held back / finalised / never clobbering, guard + generation,
  hostile legacy key at epoch 100000 backed up + restored never evidence /
  rotation base / send key, malicious-member key above the bound,
  verified-over-legacy, alternates + conflict round trip, cached-before-
  restore survives the backup, OLD-format vault import loses nothing, a
  two-device seal/open round trip through `runPublish` / `runRestore` with
  the real `sealKeyVault` / `openKeyVault` and the two-step export,
  `vault_too_large` → paused, 409 lost mark, check state; `ownSlot` for our
  own re-verified wraps, negative controls: a member wrap without `ownSlot` at
  a full member cap is refused, a flood above node highest + 256 is refused,
  a failed publish commits nothing; prune defaults + ladder order + the
  flooded-channel scope); the old `ChannelKeyCache` tests are removed (the
  SDK's unit + property tests cover the store). `keyVaultController.test.ts`
  +8 (merge before seal incl. a negative control, unreadable before the seal, 404-after-seen → missing + controls, failed re-read retried
  blocks and Replace skips the merge, paused / rethrown snapshot errors),
  `keyVaultCore.test.ts` +2 (paused strings in 7 locales, banner wiring),
  `coverWiring.test.ts` +1 and updated guards. Mutation runs on the
  adoption: 14 of 14 and 11 of 11 (final API) mutants killed.
- Tests (second round, audit r60; the `channelKeyCore.test.ts` part is
  superseded by the adoption tests above): `channelKeyCore.test.ts` (9: node-served
  keys never send through a fallback, wrap verification, unconfirmed keys
  never sent, vault backup excludes early / unverified keys, guarded early
  and established cache writes, evidence only after a decrypt, the
  vault-laundering regression), `epochWiring.test.ts` +5 (peer rule incl.
  all-404 confirms / 404 + one down unconfirmed / answer + one down confirms,
  peer `none` not evidence, follow-up cap, queued follow-up, floor throttle),
  `encBindingPolicy.test.ts` +4 (request path never prompts external
  wallets, gated + backed off, single flight, revoke candidates of our device
  only). Mutation run: 44 of 45 mutants killed; the survivor is equivalent
  (the queued follow-up's `cleared` check duplicates the in-flight map reset).
- Tests: `epochWiring.test.ts` (14 — the REAL SDK protocol against a local
  fake arbitrating node with a fake clock: concurrent two-member establish,
  account switch mid-establish publishes nothing for the departed account,
  crash after own publish + restart resumes the persisted epoch with the same
  pair, gated escalation, legacy follow-up, heal gate, split via a peer node,
  peer-answer semantics, `node_lagging` from authenticated epochs, early use
  only for our own first key, persisted-epoch storage, refused rival pair at
  a final epoch; every guard checked by a negative-control mutant),
  `privateCover.test.ts` (32), `encBindingPolicy.test.ts` (6, incl. node
  version gate and backoff), `coverWiring.test.ts` (21 source-wiring guards,
  incl. the audit mutants M13 finally-write guard, M17 fetch guard before
  cache, M18 create-view pin guard), and private-range cases in
  `channelEncryption.test.ts`. The old protocol's `epochEstablish.test.ts` is
  removed with it.
- i18n (all 7 languages): `device_link_sig_required`,
  `chat_send_account_changed`, `channel_rekeying`, `channel_key_issue_node`,
  `channel_key_issue_binding`, `channel_key_issue_agree`.

### Removed

- `lib/epochEstablish.ts` (and its tests) — the client-side
  stagger/tie-break/escalate-once epoch protocol, including the
  `ROTATE_STAGGER_*` constants. Under per-device first-write-wins it could
  leave members on different keys for one epoch permanently; the node now
  arbitrates and the SDK protocol replaces it.
- Every commitment-less channel-scope key publish (`buildChannelKeyEnvelope`
  without a pair + `publishKeyEnvelope`): l2-node 0.143.0 refuses them for new
  epochs (`key_commitment_required`), which broke covering new members.

### Changed

- **Private-range ids are always private** (`PRIVATE_CHANNEL_ID_FLOOR`,
  2^32). The node's channel type is honoured as "not private" only for a
  positive safe id below the floor; any other id always verifies before
  cover, is never sent in plaintext (`resolveIsEncrypted`) and is never
  auto-joined. Rotation always verifies, whatever the caller passes.
- **Rotation only where it can matter** (item C). `rotateChannelKey` is a
  no-op unless the channel id is in the private range (≥ 2^32) or this
  account holds a creator pin for it; the send-side floor is 0 for any other
  channel. A node can no longer make members rotate a PUBLIC encrypted
  channel by reporting a `key_epoch_floor`. A public channel whose latest
  epoch predates arbitration is moved to a new (arbitrated) epoch by a member
  that has no key and wants to send (any member may seed a public channel;
  gated once per channel per 10 min).
- **Creator pins (and seen removals, persisted epochs) are keyed by the
  CLIENT-configured network** (`lib/clientNetwork.ts`), never by what a node
  reports, and a node reporting a different network is not used for
  private-channel covers or establishment (fail closed). The create view pins
  synchronously under the client network behind the account guard.
- Sending under an existing key now first confirms it is the node's winner
  for its epoch (cached once final); a key that lost is dropped and the
  winner adopted (the lost key stays an alternate), and a not yet final key
  waits ("re-keying…"). See the l2-node ≥ 0.143.0 requirement above.
- **UNIFIED CLIENT GUARD (nodeHighest + 256).** Every establish / rotate plan
  (seed, rotation, legacy move, heal, follow-up) beyond the node's highest
  known epoch + 256 is refused locally — nothing persisted or published —
  and a node-supplied `key_epoch_floor` beyond that bound is never trusted
  (a hostile floor of 100000 no longer makes members open an epoch honest
  nodes refuse).
- **Legacy moves target max(verified base, node highest, authenticated
  highest) + 1** on the send and cover paths — never the raw cached epoch +
  1 — and a persisted epoch is resumed unless a key with a VERIFIED pair
  already covers it; an unverifiable latest key no longer blocks sending
  when a FINAL key we established or verified at or above the floor exists.
- **Floor-driven rotations** are reset on account switch: deferred runs are
  cancelled, and one that still fires never rotates under the new account.
- **Peer URL hardening** on top of `validateNodeUrl`: hostnames with a
  trailing dot, IPv4 224.0.0.0/4 and above, IPv6 ::/96, ::ffff:0:0/96,
  64:ff9b::/96 (NAT64), fec0::/10, fe80::/10, fc00::/7 and ff00::/8 are
  rejected; the peer body is capped at 16 KB WHILE streaming; a peer answer
  for another channel or epoch is a failure.
- `coverChannelMembers`, `rotateChannelKey`, `ensureChannelKeyForSend` and
  `buildEncryptedChannelMsg` take the channel type (`isPrivate`). ChatView
  derives it only from a usable record for THIS channel (`privateHintFor`);
  unknown types are looked up, and a type that stays unknown defers the cover
  rather than guessing (keeping the throttle). The private-channel rotation
  effect is gated on a usable record for the open channel.
- **Cover cost.** Missing devices are computed first and only wallets that
  still have an uncovered device are sent for verification. Private (or
  unknown) channels are throttled to one pass per 60 s (public 10 s); a
  member-join event triggers an immediate pass, bounded to one per 5 s per
  channel. member-proofs calls run one at a time across channels (the node
  allows one build in flight per wallet), and a pass whose proofs could not
  all be fetched gets one delayed retry (20 s). The SDK already stops a
  batch at the first failed (429/503) chunk.
- **Device registration no longer falls back to a device-signed claim.**
  l2-node 0.142.0 rejects it (401). When the wallet does not sign the device
  claim, registration stops without a second prompt and the device banner
  says, in the user's language, that the wallet must sign to link the device.
  The "Provider not init yet" cold-reload skip is unchanged.

### Security

- **Own stale enc-key revocation only for rows that verify** for our wallet
  AND our device_id (`verifyEncKeyBinding` → `bound`): a node listing a
  foreign or unsigned row under our device_id can no longer make us revoke
  another device's key. The account is re-checked before every revoke.
- `solid-js` ^1.9.7 → ^1.9.17 (resolves 1.9.18) and the `seroval` /
  `seroval-plugins` overrides `>=1.6.3` → `~1.6.11` (resolves 1.6.12):
  GHSA-f86p-h4j2-7qgj (code injection through a typed array's constructor)
  and GHSA-9wx9-5pv9-3349 (script injection through RegExp sources), both
  fixed in seroval 1.6.11. seroval is solid's SSR serializer — a runtime
  dependency but not reached by this client-rendered app's bundle. The
  override now stays inside solid's own `~1.6` range; remove it once solid's
  declared range excludes the vulnerable versions. `npm audit`: 0
  vulnerabilities. Production build, dev-server dependency pre-bundling
  (`vite optimize --force`) and the test suite verified.
- Closes key-wrap forgery by a node on the web client: a node can no longer
  get a private channel's key wrapped to a wallet it merely lists as a member,
  to a device row it minted without the wallet's signature, or skip
  verification by reporting a private-range channel as public.
- **Account-switch safety on every key path.** Cover, establish, rotate,
  send and decrypt capture wallet + signer + wallet scope + switch generation
  before their first await and re-check after every await, when a queued
  member-proofs call starts, immediately before each key-envelope publish (on
  every retry), before caching a fetched or established key, before every
  scoped-state write and before signing a message (with the captured signer).
  ChatView posts through a client re-read after re-checking the account.
- The exportable e2e trace carries counts and reasons only, never member
  addresses. An unusable network name fails closed instead of silently
  disabling pins and seen removals.
- `npm audit fix` (no `--force`, lockfile only): `vite` 7.3.5 → 7.3.7
  (GHSA-9jrq-w75r-8gcw, GHSA-rq7h-c2jc-7f22 and the bundled `launch-editor`
  advisories GHSA-698v-4r3x-3vcv / GHSA-r825-w8mm-5pxw / GHSA-587h-7wmj-h5pm).
  Dev-server/build tooling only, not in the shipped bundle. `npm audit`:
  0 vulnerabilities. Production build and dev server (dependency
  pre-bundling) both verified.
- Honest limitations:
  - **`maxEpoch` trust:** the node-highest + 256 ceiling comes from the home
    node's own `highest` answer; a hostile home node can raise it by up to
    256 per answer (bounded, never unbounded), so the ceiling limits a flood's
    reach without making the node's epoch claims trustworthy.
  - **Keyring adoption limits.** Older clients (web ≤ 0.84, desktop ≤ 1.84,
    mobile ≤ 0.57) reading a backup this version wrote keep every value but
    rename our aliases on their own backup (see sdk-js 0.68.0); an old mobile
    client writes the first alias of an alias-only slot under the primary
    name. After a reload nothing is sent until the own-slot wrap re-verifies
    the key (one commitment + wrap read per channel); the first check per
    channel is of its LATEST epoch, which re-verifies our own key there
    (`ownSlot`) before older member wraps are looked at, but a member's
    newer wrap is checked first when it is the latest. `vault_too_large` with
    only own / verified keys cannot be pruned away: the backup stays paused
    and is surfaced (no automatic shrink). The vault restore passes no
    `maxEpoch` (the record spans all channels; the SDK takes one ceiling),
    so restored member floods are not pre-classed `memberWraps`. Keys a
    successful establishment ADOPTED from another member are held as
    `establish` (SDK: author-verified via the wrap), i.e. as own keys. A node that cannot be read and was
    never read in this session blocks sending ("waiting"); the heal trigger
    needs the node's highest epoch read in this session. Sending now waits
    for FINAL also on a lagging / unreadable node (the "own key on an old
    node" fallback is gone; l2-node ≥ 0.143.0 is required anyway).
  - Members whose devices never re-bind their enc key (pre-0.142.0 rows) do
    not receive new private-channel keys until they reconnect (Extension/K5:
    disconnect + connect; built-in wallets re-bind on the next load).
  - Nodes before 0.142.0 answer `member-proofs` with 404: on such a node a
    private channel's key is covered to nobody but ourselves until the node
    is upgraded (fail closed by design).
  - A node can still WITHHOLD evidence (a Kick/Ban, a revocation) — forgery
    is closed, withholding only narrowed (seen removals carry what this
    account has seen); `ChannelLeave` is not considered (protocol §8, W3).
  - Legacy private channels with an id BELOW the floor still rely on the
    node's channel type unless this account holds a pin for them.
  - The web client keeps no copy of a channel's own `ChannelCreate`, so
    `allowUnderivedCreator` is never set: members of pre-0.139 (underived)
    private channels this account has no pin for fail closed.
  - Pin-on-create trusts the channel id the create call returns (only within
    the private range); the SDK does not yet return the derivation inputs.
  - Re-keying waits for finality: after a removal, members cannot send in a
    private channel for about 2 minutes (plus the publish time for large
    channels); a member that was offline adopts the new epoch the next time
    it touches the channel and waits the same way if the key is not final yet.
  - Partition split (accepted, OPEN residual): node sync carries no key
    envelopes, so a gossip partition longer than the 120 s finality horizon
    during a concurrent rotation can leave the two sides on different keys
    for that epoch. Mitigated, not prevented: the split check against up to 3
    other known nodes, and the heal trigger (an undecryptable message at our
    confirmed epoch rotates, at most once per channel per 10 min). With no
    reachable peer node carrying the channel, only the heal trigger applies.
  - Members can no longer send under a key their node served but that
    cannot be author-verified — including every key of a legacy epoch they
    received by a cover: such a channel is moved to an arbitrated epoch first
    (one ~2 min re-key), and on a pre-0.143.0 node such members cannot send
    in encrypted channels at all.
  - A queued follow-up establishment answers its requester with the result
    of the establishment that was RUNNING (a lower epoch); the follow-up's
    own outcome lands in the cache / issue state only — the send path just
    reports "re-keying…" and re-checks on the next attempt.
  - Private channels created before l2-node 0.139.0 can have ids below 2^32:
    they rotate only once this account holds a creator pin for them (set at
    creation, or by the first verified cover pass); until then removals do
    not re-key them from this client and a legacy key there waits.
  - The heal trigger is also reachable by anyone who can post garbage
    ciphertext at our epoch (a member): bounded by the gate to one rotation
    per channel per 10 min per member.
  - Keys of LEGACY (pre-0.143.0) epochs have no commitment pair: this client
    never covers new members at such an epoch. On a private channel a missing
    member triggers a rotation to a new arbitrated epoch instead (gated); on a
    public channel the new member opens one when it first sends.
  - A key fetched from our slot whose wrap does not verify (e.g. its author
    cannot be verified as a member) is used to DECRYPT only, never to send
    or cover; sending waits.
  - The persisted epoch is resumed lazily (next open / send / kick event for
    that channel), not at login for every channel.
  - The client network is itself persisted from the first node reached at
    boot (`kleverNetwork`); it only resists a node claiming ANOTHER network
    later, not a hostile first node.
  - No WebSocket wake-up (`channel_key_commitment`) is wired yet: the SDK
    polls (≥ 1 s apart) while waiting for finality.
  - Members whose only device mapping is a chain `delegateDevice` (no
    dual-signed delegation envelope) cannot be verified and fail closed until
    they register the device with a wallet signature.

## [0.84.0] - 2026-10-20

Key-vault data-loss fixes (spec 01 §2.5, spec 05 §8.5). The E2E key vault is
one last-write-wins record per wallet, so any publish replaces it on every
node. New rule: the vault is never overwritten unless this session, for this
wallet and switch generation, opened it with a backup key verified to belong
to the wallet, confirmed it verifiably empty, or the user explicitly chose
"Replace backup". All fixes are in shipped (runtime) code.

### Security

- **The vault backup key is only derived from a signature verified to come
  from the connected wallet.** The Klever Extension / K5 sign with whatever
  account is active inside the wallet; after switching accounts there (and
  reloading) the app still restored the previous wallet, derived the backup
  key from the other account's signature and tagged it with the connected
  wallet. The restore then failed to open the vault, was treated as done,
  and the next backup sealed the keyring under the OTHER account's key into
  this account's vault, unreadable on every other device. The signature is
  now checked (new `lib/walletSigVerify.ts`: Klever signed-message format with
  the UTF-8 byte length, Keccak-256, Ed25519, against the wallet's public key;
  hex, base64-of-hex, base64 and raw-byte returns) for every wallet source,
  built-in included. On a mismatch nothing is derived, fetched or published,
  the wallet is not asked again (no popup per decrypt-miss) until the user
  presses Retry or the session changes, and a banner says "Your wallet signed
  as a different account than klv1…". The device-key binding signature path
  (`walletSignFn`) is unchanged.
- **A 404 no longer means "no vault anywhere".** Vaults replicate by live
  gossip only, so a node that joined after the last publish answers 404 for
  a vault that exists elsewhere, and the next backup overwrote it everywhere
  with this session's partial keyring. A 404 now counts as empty only when
  this device has never opened or published the wallet's vault (new
  per-wallet setting `keyVaultSeen`, set after a successful open or publish).
  With the marker set, backups pause (`blocked: missing`) and the banner
  offers Retry (e.g. after switching node) or "Replace backup". Remaining
  gap: a fresh device on a node without a copy still can't be told apart
  from a new user until nodes backfill vaults.
- **An unreadable vault is no longer overwritten.** A vault our own verified
  key can't open (another key's blob, corruption, an unsupported
  `format_version` from a newer client) used to end restore as done, and the
  next backup replaced it. It now pauses backups (`blocked: unreadable`, no
  GET loop, the backup intent is kept) until the user confirms "Replace
  backup", which warns that keys only in the old backup are lost.
- Publishing is gated on restore `done` for the current account both in the
  controller and again inside the publish run after the key derivation; a
  restore/done state reached for another wallet or switch generation reads
  as not done.
- **"Replace backup" acts only for the account the user confirmed for.** The
  banner captures the wallet and switch generation before the confirmation
  opens; if the account changed meanwhile (even A → B → A), Replace returns
  `stale` and publishes nothing, so confirming for one account can never
  overwrite another blocked account's vault. The controller re-checks that
  account again after waiting for an in-flight publish.
- **A backup key zeroed by a session clear is never used.** A run that held
  the cached key across a disconnect would open with an all-zero key
  (misreporting a readable vault as unreadable) or seal a blob no device can
  open. Restore, publish and the key cache now refuse an empty or all-zero
  key (same check as desktop and mobile).

### Fixed

- **Key changes during an in-flight backup were dropped.** A key cached while
  a publish was running was not backed up until the next key change (keys
  live in memory only). One follow-up publish is now scheduled after the
  flight, for the account that asked, only while it is still active.
- **A failed backup was never retried.** Failed publishes now retry after
  60 s, 5 min and 15 min (at most 3 automatic retries); success or a session
  clear resets the count.
- Concurrent restore triggers share one fetch; the controller state machine
  moved to a pure, injectable `createVaultController` in
  `lib/keyVaultCore.ts` (tests: `keyVaultController.test.ts`,
  `walletSigVerify.test.ts`, with negative controls against the pre-fix flow).

### Added

- `KeyVaultBanner` (Retry; "Replace backup" behind a confirmation) with
  translations in all 7 languages.
  After a confirmed Replace it says "Backup replaced" only when a vault was
  actually published; with no keys on this device yet it says the backup was
  unblocked and will be replaced with the next new key
  (`keyvault_replace_nothing`), since nothing was sent and the old vault
  stays on the node until then.

### Known limitations

- **Disconnecting forgets that this device has seen the vault.** The
  `keyVaultSeen` marker is a per-wallet setting, so `wipeWalletScope` removes
  it on disconnect / sign-out, and for Klever Extension users disconnect is
  the account-switch gesture. After the account is added again the device is
  back in the "fresh device" gap: a 404 from a node without a copy counts as
  empty and the next backup can overwrite the vault held elsewhere.
- **A node that missed the latest gossip update can serve an older vault.**
  An older but readable version opens fine, and the next publish then
  overwrites the newer version on every node, losing keys only the newer one
  had. Same root cause as the 404 gap above: vaults have no node backfill and
  the vault response carries no `updated_at` to compare against.
- **"It will be retried automatically" stops after 3 failed attempts.** The
  failed-Replace message and background backups retry after 60 s, 5 min and
  15 min only; after that the next key change (or Retry / a new session)
  triggers the next attempt.
- **A malformed wallet signature is not latched** (pre-existing): only a
  verified mismatch stops the wallet being asked again, so a wallet that
  returns garbage prompts again on each decrypt-miss.
- **On plain `http://` (no `crypto.subtle`) the signature can't be
  verified** and the banner reports a wallet mismatch. Copy only: nothing is
  derived or published, so no data is at risk, but the message is
  misleading.

## [0.83.0] - 2026-10-20

Client side of the private-channel invite gate (l2-node 0.140.0, sdk-js
0.64.0; spec 05 §8.4, spec 06 §6.5). Every node now rejects a Private
`ChannelJoin` / federate request that does not carry a signed invite naming
the joining wallet.

### Security

- **The join page no longer offers a Join button for a private channel
  without an invite.** It used to render "Click join to request access" plus
  a Join button that sent a bare `ChannelJoin` (and a federate) for any
  private channel id in a URL. The invite now comes from the personal link's
  `inv=` parameter or from the active wallet's pending `channel_invite`
  notification (`findPendingInvite`); without a usable one the page shows
  "This is an invite-only channel", the user's own address and a
  copy-my-address button, and nothing that joins. An invite for another
  wallet ("This invite is for a different account") or one past the client
  expiry margin ("This invite expired on …") also gets no Join button. The
  same invite bytes go to `federateChannel` and `joinChannel`. A node
  rejection for a missing/invalid proof falls back to the invite-only state.
  Channel types other than an explicit Public/ReadPublic take the gated path
  (fail-closed for gating). Every account-switch guard of 0.82.0 is kept; the
  private join flow additionally checks the wallet-switch generation after
  each await (catches A → B → A).
- **Existing members are not sent to a dead end.** When the active wallet is
  already the creator or a member of the private channel on this node, the
  join page offers "You are already a member — open channel" instead of the
  invite gate. This needs POSITIVE evidence: the home node's channel record
  names the wallet as creator, or a member list fetched for exactly this
  (wallet, switch generation, channel) contains it. That list is re-checked
  after its await. Anything unknown, failed, stale or past the first page
  (200) falls back to the invite-only state (fail closed). A cross-node
  preview never counts as membership.
- **A stale channel record can no longer drive the join page.** The join
  page's channel resource kept the PREVIOUS route's record while the next one
  loaded, so going from a public channel's join link to a private one could
  show the public Join for the private id. That click joined it without an
  invite and put the channel in the sidebar. The fetcher now returns
  `{ id, wallet, detail }`, and the view uses a record only when route id,
  wallet and the record's own `channel_id` all match (`currentChannelRecord`).
  The same check applies to cross-node previews. Inviter and membership
  information come from the matched record only. Both public join handlers
  now require positive evidence (a matched, non-gated record). Covered by a
  wiring test with a negative control and a source probe.
- **Floor-aware invite gate.** The new shared `isInviteGatedChannel(type, id)`
  gates every channel unless its type is exactly 0/1 AND its id is below
  `PRIVATE_CHANNEL_ID_FLOOR` (2^32). A hostile `?node=` host that answers
  `channel_type: 0` for a private-range id therefore can no longer show the
  public cross-node Join. The join page's gate and both public paths use it.
- **The bare "Copy invite link" is gone for Private channels.** It never
  granted access and now cannot. It is shown ONLY for an explicitly
  Public / ReadPublic channel below the private floor, whose loaded record
  matches the route. Anything else fails closed: no bare link; invites get
  the validity picker and a personal link.
- The join page's channel resource now has auth readiness in its key, so a
  cold start on `#/join/X` re-fetches once auth becomes ready (the not-found
  branch uses the pending invite's anchor node only when ready).
- **Hash-route query parsing hardened** (`lib/hashQuery.ts`, ported from
  desktop): the path ends at the first `?`, each pair splits on its first `=`
  (values containing `=`/`?` arrive whole), a malformed percent-escape drops
  that pair instead of throwing out of the router, and the query object has
  a null prototype (`__proto__` is plain data). A private
  channel's only link is the personal one produced by inviting an address.

### Added

- Private channel settings: invite validity picker (1 hour / 24 hours /
  7 days / 14 days, default 7 days, no free-form entry) and, after a
  successful invite, a "Copy personal invite link" button for that invitee
  (`buildPrivateChannelInviteUrl` with this node as the federation host) with
  the expiry date. The link state is tagged with wallet, switch generation
  and channel and never shown for another account or channel; invite errors
  (TTL range, unknown creator) are shown, an account switch mid-invite is
  dropped silently.
- `lib/privateInvite.ts`: pure invite-gate state machine (`none` /
  `wrong-account` / `expired` / `inviter-unverifiable` / `valid` / `member`),
  `membershipEvidence` (positive-evidence-only membership check), link vs
  pending-invite resolution, invite-proof rejection matcher and TTL options,
  with `node --test` coverage including negative controls.
- Tapping a `channel_invite` notification opens the join page
  (`#/join/{channel_id}`, plus `?node=<anchor_node>` when the notification
  carries an http(s) anchor node). Before, the click did nothing. The invite
  envelope is never put in the route; the join page fetches it with
  `findPendingInvite`. The row also gets an icon and a translated label
  (`notifications_channel_invite`, all 7 locales; it used to render the raw key).
- A failed federate/join on a private channel now shows the invite-only state
  for ANY HTTP 403, not only for the exact "invite proof required" wording
  (`isPrivateJoinRejection`). Errors on public channels are still shown as-is.
- **Creator can host their own private channel on a fresh home node.** When a
  private channel is known only from a cross-node preview, there is no usable
  invite, and the preview names the active wallet as creator
  (`isPreviewCreator`, shared), the join page offers "You created this
  channel — host it on this node". That calls `federateChannel(cid, host)`
  with NO invite; the node verifies the creator against the host's record
  and adds them. Every account-switch guard applies (wallet, generation,
  route, re-checked after the await). Membership detection stays home-only.
  The preview is untrusted: a host lying about the creator only gets a
  403/502, which goes through the normal error mapping. Before this, the
  creator hit the invite-only gate with no way forward.
- HTTP 429/503 from federate/join now show "The node is busy. Please try
  again shortly." (`channel_invite_busy_retry`, `isTransientFederateError`,
  shared) instead of the raw SDK string.
- Cross-node host hint for the join page falls back to the anchor node named
  in the link's invite, then in the pending invite, when `?node=` is absent.
- i18n (all 7 locales): `channel_invite_required`,
  `channel_invite_required_desc`, `channel_invite_expired`,
  `channel_invite_wrong_account`, `channel_invite_copy_my_address`,
  `channel_invite_address_copied`, `channel_invite_copy_personal_link`,
  `channel_invite_validity`, `channel_invite_valid_until`,
  `channel_invite_ttl_1h|24h|7d|14d`, `channel_invite_inviter_unverifiable`,
  `channel_invite_already_member`, `channel_invite_creator_host`,
  `channel_invite_busy_retry`.

### Changed

- `channel_private_invite_link` reworded in all 7 locales (it was English
  everywhere and promised a request-access flow that does not exist): a
  personal invite from a member is required.
- `@ogmara/sdk` (local) 0.63.0 → 0.64.0 in the lockfile.
- ChatView auto-join is unchanged and still covers only non-private
  encrypted channels.

## [0.82.0] - 2026-10-12

Multi-account hardening: several pieces of account-bound state survived a
disconnect followed by connecting a different wallet in the same page.

### Security

- **Another account's private channels could be seeded into the new
  account's joined set.** The Sidebar's channel-list resource was keyed on a
  version counter only, so after disconnect + connect of wallet B it still
  held wallet A's list (A's private channels) while B's fetch was in flight,
  and the reconcile effect ran `syncJoinedWithApi` on it under B — which,
  for a fresh account, persists every private channel it is handed. The
  resource now keys on the wallet, stale responses are discarded, ownership
  of the live list is tracked (`liveListOwner`, set only on a live success
  for the still-active wallet), and reconcile requires a live list for the
  current wallet, storage scoped to that same wallet and no fetch in flight
  (`lib/channelListSync.ts`, wiring test with negative control). The list is
  also reset to the new account's own cache the instant the wallet changes.
  Ownership is cleared at the start of every fetch and set only on a live
  success, so a failed refetch that falls back to the cached list can no
  longer re-pin a private channel the user just left.
- **Per-account detail routes no longer carry over to the next account.**
  With `#/chat/<id>`, `#/chat/<id>/settings` or `#/dm/<peer>` open, disconnecting and connecting a different wallet kept that route, so
  account B could be auto-joined to an encrypted public channel A was viewing
  (and record it as B's `lastChannel`) or open A's DM partner. When the
  wallet becomes a different one than the last wallet seen in the page, the
  app now redirects synchronously to the neutral `/chat` or `/dm`
  (`lib/accountRoutes.ts`, `redirectNow` in the router). The first login in
  a page does not redirect, so deep links keep working. Invite links
  (`#/join/<id>`) are deliberately left alone on an account change too, so an
  invite opened before connecting the right account still works (matches
  desktop); joining there is an explicit click and re-checks the wallet.
- **Button presses refuse a mismatched origin.** A press whose origin
  channel is not the channel on screen is refused, since its encryption and
  key decisions come from the on-screen channel's record (parity with
  desktop).
- **Channel and DM list caches removed on disconnect.** The Sidebar caches
  (`channelsCache:<node>:<addr>`, `dmConvsCache:<node>:<addr>`) use a single
  `:` separator, so the disconnect wipe (which matched `::<addr>`) left the
  private channel list and DM peer list on disk. `wipeWalletScope` now also
  matches these two prefixes; keys are not renamed.
- **E2E debug trace cleared on wallet change.** The in-memory trace buffer
  (addresses, channel and device ids) is now dropped on every wallet-scope
  change.
- **Channel join view re-checks the account.** The channel preview is keyed
  on the wallet, and join / federate-and-join abort silently if the wallet or
  the channel on screen changed during an await, so a join or joined-set
  entry is never recorded for an account that became active mid-flow. The
  preview fetcher's stale check compares the channel id as well as the
  wallet.
- **Channel creation can no longer be completed as a different account.**
  The shared API client is re-signed on reconnect, so an account change
  during the ~40 s on-chain confirmation wait made the L2 `ChannelCreate`
  get signed by the NEW account and the channel written into its joined set.
  Creation now aborts before publishing and before recording the channel if
  the wallet, the storage scope or the client's signer changed (signer
  compared to itself, so extension device keys work; `lib/accountGuard.ts`,
  same rule as desktop). The client is re-read right before publishing
  rather than captured before the awaits. A notice explains what happened:
  registered on-chain under the previous account, nothing created (private),
  or published under the previous account (`channel_create_interrupted`,
  `_private`, `_published`, all 7 locales, wording shared with desktop).
  A channel published just before the switch is not filed into the previous
  account's joined set: on web the switch is a disconnect that wipes that
  account's local data, and writing into it would bring data back that the
  user just removed. Private channels come back from the node's list on the
  next login; public ones are found via Search.
- **Settings sync re-checks the account after decrypting.** The derive and
  decrypt awaits in `decryptAndApplySettings` could span a disconnect +
  connect, after which the previous account's pinned/muted channels, channel
  organisation, hidden DMs and topics were written into the new account's
  namespace. Nothing is applied now unless the starting wallet is still
  active in both the address and the storage scope (`lib/ownedAwait.ts`,
  with tests); the on-login pull checks the scope as well.
- **Settings upload re-checks the account.** `uploadSettings` now seals and
  uploads only if the account it is for is still active (address and
  storage scope) after the encryption await. The debounced upload timers
  (channel organisation, hidden DMs, followed topics) capture that account
  before exporting the key, so an upload that fires across an account change
  never seals one account's data or uploads it under another's session.
- **Key-recovery vault restore/backup can no longer cross accounts.** A
  restore in flight across disconnect(A) / connect(B) imported A's DM and
  channel keys into the key caches serving B (B's next backup then sealed
  them into B's node vault); if the decrypt failed instead, restore was
  marked done for B's session, suppressing B's own restore so the next
  backup overwrote B's remote vault with a partial keyring. The backup-key
  derivation in flight was also handed to callers of another wallet. Now
  the restore and backup flows capture the wallet and a new wallet-switch
  generation (`getSwitchGeneration`, bumped on every scope change and
  pre-teardown reset) and re-check after every await: a stale run never
  imports, never publishes and never marks restore done; a decrypt failure
  is terminal only for the account whose own key failed; a backup key is
  used only for the wallet it was derived for; an in-flight derivation is
  shared only within the same wallet and generation, and is dropped by
  `clearKeyVaultSession` (`lib/keyVaultCore.ts`, with mutation-style tests
  and a negative control reproducing the pre-fix leak).
- **Settings-sync key exported only after the account is captured.** The
  Sidebar's on-login pull, the Settings page upload/download buttons and the
  debounced upload timers used to export the key first and pass it in, so
  the key could belong to an account that was replaced before the sync
  function captured its owner. The sync functions now capture the owner,
  export the key themselves, and re-check after the export; for built-in
  wallets the stored key must also be the owner's (`exportKeyForOwner` in
  `lib/ownedAwait.ts`). Extension wallets have no cheap check of this kind
  and rely on the ownership re-check.
- **Signer detached from the API client on disconnect.** `disconnectWallet`
  cleared the active-signer reference but left the signer attached to the
  shared client, so a signed-out page kept signing as the departed account.
  The SDK has no detach call, so the client instance is now reset; the next
  one is built without a signer (or with the next account's).
- **Unintended channel joins closed.** ChatView's auto-join was gated on
  `isEncrypted() && !isPrivate()`; `isEncrypted()` is fail-closed (true while
  the channel record is loading, errored or 404) and `isPrivate()` is false
  in the same window, so the join fired for any channel — private ones
  included — before its record loaded, and the node accepted it (real
  membership plus key cover). Auto-join now needs positive evidence
  (`shouldAutoJoinEncryptedChannel`: resolved, non-restricted record,
  non-private, `encryption_enabled === true`), a signed-in wallet with auth
  ready, and is tracked once per wallet per channel per session
  (`lib/autoJoin.ts`, cleared on wallet change, retried after a failure).
- **DM conversation list carried over to the next account.** The DM list
  resource was keyed on a boolean that stayed `true` across the switch; it
  now keys on the wallet, guards the cache write against a mid-flight switch,
  and resets to the new account's cache immediately.
- **Tab route memory carried over to the next account.** The Chats tab
  remembered the last channel in a closure variable that was never reset, so
  the next account was navigated into the previous account's channel
  (including private ones). The Chats tab now resumes the per-wallet
  `lastChannel` only when that channel is in the visible list; News/DM tab
  memory is owned by the wallet that produced it and reset on every wallet
  change (also re-checked at click time). Member lists, expanded member
  panels, context menus and the burger-menu profile are reset too.
- **Route re-parsed on wallet change.** A bare `#/chat` resolves to the
  active account's `lastChannel` only when parsed; the router now re-parses
  on every wallet-scope change (publishing only a real difference).
- **`lastChannel` / mark-read no longer recorded for the wrong account.**
  Previously written on ChatView mount regardless of wallet, auth or whether
  the channel record loaded (writing the un-namespaced key when signed out).
  Now only once the record is usable for this channel and this wallet,
  de-duplicated per wallet:channel. The channel-record resource also keys on
  the wallet so a record fetched for the previous account never counts.

### Fixed

- **Sending is blocked until the channel record resolves.** While loading,
  `isPrivate()` read false, so `canEstablishKey()`/`encFloor()` were computed
  as for a public channel. Send, edit and button presses now return early
  with a "channel info is still loading" notice (new
  `chat_channel_info_loading` key in all 7 locales, wording from mobile).
- **Send no longer stays blocked after a failed channel-record fetch.** A
  failed fetch resolved to `null` and nothing refetched it, so the "still
  loading" notice persisted until the channel was reopened. The record is
  now retried up to 4 times per wallet:channel (after 3/6/9/12 s; timers
  cleared on unmount), matching desktop (`lib/channelInfoRetry.ts`).
- **Edit on a channel that turned out to be encrypted** now leaves edit mode
  without sending instead of showing the misleading "still loading" notice;
  the typed text stays in the composer.
- **Aggregate channel unread limited to visible channels.** The collapsed
  Channels header summed the raw unread map, including channels the sidebar
  does not show (`lib/unreadTotals.ts` `sumVisibleUnread`). Per-row badges
  are unchanged.
- **Unread counters no longer show the previous account's numbers.** The
  poll re-arms on wallet change, zeroes every counter immediately, and drops
  results of a poll started for a different wallet.
- **Auth ordering:** `connectWithKey`, `generateWallet` and the built-in
  restore path now set the per-wallet storage scope BEFORE publishing the
  wallet address (extension connect already did), so effects keyed on the
  address never read the previous account's scoped stores.
- **Fresh accounts no longer open with the default channel's whole backlog
  as unread.** A wallet created on this device (`generateWallet` only — not
  import or extension connect) marks the default channel read once after its
  first live channel list (`lib/freshAccount.ts`).

### Changed

- `package-lock.json` root version re-synced (was still 0.81.0).
- The router no longer re-publishes an identical route on `hashchange`.

### Known limitations

- ChatView's `messages`, pinned-message and role resources are still keyed
  on channel + auth status, not the wallet. Safe today because web can only
  connect from the signed-out state (auth passes through `none`, which
  refetches them); revisit if in-place account switching is ever added.

## [0.81.1] - 2026-10-06

### Fixed

- **Sidebar (Modern style) silently clipped channels/DMs/conversations
  past the visible height, with no scrollbar** — the `<aside class="sidebar">`
  only set `display:flex; flex-direction:column; height:100%` inline for
  the mobile-viewport branch. At desktop widths it set only
  `width`/`min-width`/`position`, so the aside rendered as a plain block
  element with no height of its own; the inner tab-content div's
  `flex:1; overflow-y:auto` had no effect without a flex parent, and
  overflow was silently clipped by the ancestor `.app-body`'s
  `overflow:hidden` instead of scrolling. Added the same
  `display:flex; flex-direction:column; height:100%` to the desktop-width
  branch so the tab-content area actually scrolls once joined channels
  exceed the sidebar's height. (Classic design style was unaffected — it
  has its own separate `.sidebar` CSS with `overflow-y: auto` already.)

## [0.81.0] - 2026-10-06

### Security

- **Private channel creation no longer computes `channel_id` locally** —
  `ChannelCreateView` now lets `OgmaraClient.createChannel` (sdk-js
  0.63.0+) derive it, using the signer's resolved wallet identity.
  Closes l2-node 0.139.0's `federate_channel` first-sight-trust residual
  from the client side: the node now verifies this derivation, which
  only works if the client actually sends the `id_derivation_ts` it was
  computed with — see that release's CHANGELOG for the full rationale.
  No user-visible behavior change (private channel creation looks and
  works identically).
- **Dependency audit**: fixed 1 high (`source-map-js`, event-loop DoS via
  indexed source-map section offsets, build-tooling only — `tsup` →
  `postcss`, never shipped) and 3 critical (`seroval`, two advisories —
  Promise-thenable assimilation bypass + unchecked TypedArray-length
  memory exhaustion in JSON deserialization — a **runtime** dependency of
  `solid-js` itself). No stable `solid-js` 1.x release pulls a patched
  `seroval` (every one pins `~1.5.x`, all vulnerable; the fix landed in
  `seroval` 1.6.3, with only the `solid-js` 2.0.0 release-candidate line
  adopting it). Pinned via `overrides` (`seroval`/`seroval-plugins` `>=
  1.6.3`) rather than adopting an RC — same approach already used in this
  file for `postcss`/`esbuild`. Verified: typecheck, build (identical
  bundle size), and the full `node --test` suite (70/70) all still pass.

## [0.80.0] - 2026-09-24

### Added

- **Local message-history cache for channel chat and DMs** (Phase 1 of a
  cross-client caching plan; desktop and mobile follow in later phases):
  reopening a channel or DM you were already in now paints instantly from
  the last-seen snapshot instead of blanking and reloading from the network
  every time. New `src/lib/messageCache.ts`, wired into `ChatView.tsx` and
  `DmConversationView.tsx`.
  - **Security-critical design constraint, empirically confirmed against a
    live node (Phase 0)**: an `after`-cursor delta fetch can never
    resurface an edit, deletion, or reaction change on a message that
    predates the cursor — it's simply absent from the response, not stale,
    not updated, just missing (edits/deletes are a read-time projection
    server-side; the column families that record them have no REST
    reader). The cache is therefore capped at 50 rows — the smallest
    `limit` either caller's real unconditional fetch actually requests
    (not the node's 100 page-size clamp, which is merely an upper bound on
    what CAN be requested — see the Security section below, this was
    initially shipped wrong at 100) — so every cached row is revalidated
    by the very next such fetch. The cache is never refreshed via `after`;
    that stays exactly where it already was, in the existing
    live/steady-state poll.
  - Reconciliation (`mergeMessages`): on a fresh fetch, any id also present
    in the cache is replaced WHOLESALE by the fresh row (never a
    field-level merge, which could resurrect a cached body for a message
    the server now reports deleted); a fetch that shares zero overlap with
    the cache AND returned a full page is treated as a disconnected,
    unverifiable island and the cache is discarded outright rather than
    risk rendering it.
  - Ciphertext, not plaintext, is cached for encrypted channels/DMs — ADR
    documented in `messageCache.ts`'s header comment.
  - Wallet- and node-scoped storage keys (via the existing `walletScope.ts`
    primitive), a 50-row-per-conversation cap, a 512 KiB per-conversation
    serialized-size self-trim and a 64 KiB per-row payload cap (see
    Security below), a 7-day TTL, a 30-conversation cross-conversation
    LRU, and rate-limited quota-exceeded eviction-and-retry.
  - 42 unit tests: 38 in `src/lib/messageCache.test.ts` covering all
    `mergeMessages` branches, the optimistic/local-id filter, wallet AND
    node scoping (the cross-account/cross-node leakage class of bug),
    corrupt/schema-mismatched/expired-cache fallthrough, byte-bound
    rejection and self-trim, client-only-field stripping, malformed-payload
    rejection, and quota/eviction handling including the rate-limit; plus
    4 in the new `src/pages/conversationCacheWiring.test.ts`, which drives
    the real Solid `createResource`/`createEffect` scheduling directly
    (`npm test` now passes `--conditions=browser`, which resolves
    `solid-js` to `dist/solid.js` — the same production reactive build
    `vite build` ships — so this actually exercises real reactive
    behavior; Node's default resolution instead picks `solid-js`'s
    non-reactive SSR build) — added after the cross-conversation bug below
    was found a THIRD time, since nothing testing only `messageCache.ts`'s
    pure functions could ever catch a bug that lives entirely in Solid's
    scheduling.

### Fixed

- `ChatView.tsx`'s initial-page sizing was capped at 200 messages
  client-side, but the node silently clamps `GET /channels/:id/messages`
  at 100 — the 200 ceiling never actually took effect. Corrected to 100.

### Security

Two rounds of Code + Security audit (Agent tool, `model: opus`, run in
parallel each round, per this project's mandatory pipeline) on the feature
above. Round 1 found real, sometimes-critical issues in the FIRST
implementation, all fixed before anything shipped:

- **Cross-conversation content leak, two independent forms — the
  headline finding of round 1.** `createResource` (Solid) retains the
  PREVIOUS conversation's fetched value while a new fetch is in flight; a
  channel/DM switch does not make it `undefined`. Two effects read it
  without accounting for this:
  - The reconcile-against-cache effect could run mid-switch with the OLD
    conversation's messages, merging them into the NEW conversation's
    freshly-seeded cache and rendering them there.
  - The debounced persist effect read `props.channelId`/`peerAddress` and
    the live message list INSIDE its `setTimeout` callback (at fire time,
    not schedule time) — reachable by simply opening a conversation and
    navigating away within one second (the debounce window): the write
    landed under the NEW conversation's cache key with the OLD
    conversation's content. The `onCleanup` unmount flush hit this on
    *every* navigation, since `props.channelId` already reads `null` by
    the time a route's component is disposed.
  - Fixed with two independent layers: a `messages.loading` guard (defers
    reconciliation until the fetch for the CURRENT conversation has
    actually resolved — verified against the real `solid-js` runtime, not
    just reasoned about) plus a content-based spot-check (every message
    must actually carry this conversation's `channel_id`, or for DMs be
    authored by one of the two participants); and capturing the
    conversation id + a message-list snapshot at effect-*schedule* time
    into a small pending-write record, so the timeout/flush/cleanup paths
    never re-read live props at fire time.
- **The cache cap (100) exceeded what either caller's fetch actually
  validates (50)**, silently defeating the safety property in the module's
  own design doc for the older half of every cached conversation — an
  edit or delete in that half could re-render from cache indefinitely.
  Cap corrected to 50 (see Added, above).
- **No byte bound on a message's payload or a conversation's total
  serialized size** — a hostile channel member (no special access needed)
  could post enough near-max-size (64 KiB) messages to blow the origin's
  storage quota, which previously triggered evicting the VICTIM's OTHER,
  unrelated cached conversations on every failed write, with no backoff.
  Fixed with a per-row payload cap matching the protocol's own
  `MAX_CHAT_PAYLOAD_BYTES`, a per-conversation self-trim budget (trims
  that SAME conversation's own oldest rows, never a sibling's), and a
  rate limit on how often a failed write may trigger evicting other
  conversations at all.
- **No TTL** — a conversation whose access was later revoked (left/removed
  from a private channel, channel deleted, node lost the data) kept
  painting its last-cached content on every open, forever; a generic fetch
  failure (including a 403/404, i.e. actual revocation, not a network
  blip) was also never distinguished from "transient, keep the cache."
  Added a 7-day TTL and explicit cache-clearing on a 403/404 response.
  `clearCachedMessages` (present since round 1 but never called by
  anything) is now wired into "Delete conversation" and "Leave channel"
  too.
- `mergeMessages`'s discard branch aliased and in-place-sorted the
  `messages` resource's own backing array rather than copying it first —
  latent, not yet observed to cause a visible bug, but a real shared-
  mutable hazard against Solid's own reactive value. Fixed to copy first.
- A message's client-only annotations (anything starting with `_`) are now
  stripped by name pattern rather than by only excluding the two fields
  known to exist today — one of them, an optimistic row's `_media`, would
  carry a plaintext per-file content key were it ever cached (it currently
  isn't, by coincidence of the optimistic-row filter already catching it,
  not by design).
- A malformed `payload` (e.g. a plain string, reachable via an existing
  optimistic-edit fallback path) previously silently zero-filled instead
  of being rejected, which would have cached a corrupted body under a
  REAL message id. Now dropped instead of cached.
- `msg_id` normalization now matches the app's own `msgIdToHex` handling
  (hex string, `number[]`, or `Uint8Array`) — previously only accepted a
  hex string, silently dropping any row that legitimately arrives in one
  of the other two shapes from cache write/merge.
- A version-mismatched cache blob (from a future `CACHE_VERSION` bump) is
  now removed from disk on read instead of being left stranded and
  untracked by the LRU forever.
- A pathologically long conversation id (e.g. a crafted `/dm/<junk>` link)
  is now rejected as a no-op rather than becoming a storage key and an LRU
  churn source.

**Round 2 re-audit: the headline round-1 fix was INCOMPLETE, not wrong in
direction.** Per this project's mandatory re-audit-the-fixed-tree rule —
round 1's "content spot-check" mitigation for the cross-conversation
persist leak turned out not to hold weight:

- **CRITICAL, still open after round 1.** The persist effect's
  `channel_id`-based filter was **vacuous** — a REST-fetched chat envelope
  never carries a `channel_id` field at all (only WS frames do, and those
  flow through a separate path), so the filter passed every row through
  unfiltered. The DM equivalent (`author === peer || author === me`)
  rejected the wrong peer's inbound messages but passed through every
  message *I* had ever sent, to *any* peer, since I'm the author of all of
  them. Reproduced empirically on a rapid A→B→C channel switch: channel
  A's history landed under channel B's cache key. Root cause was the same
  one round 1 already fixed for the MERGE effect but never applied to the
  PERSIST effect: `createResource` retains the previous conversation's
  value while a new fetch is in flight, and the persist effect (unlike
  the merge effect) had no `messages.loading` guard. Fixed by applying
  the identical guard — read unconditionally so it stays tracked, arming
  a new pending write skipped while `true` — and removing the vacuous
  content filters entirely rather than leaving them in as inert,
  misleadingly-reassuring "defense in depth". Re-verified empirically
  against the real `solid-js` runtime with the exact rapid-switch
  reproduction that found it: zero contamination.
- **MEDIUM.** Clearing the cache on a 403/404 (access revoked) only wiped
  disk and the module's in-memory `warm` layer — the view's own LIVE
  `cachedMessages` signal, already seeded earlier in the same fetch cycle,
  kept rendering the pre-revocation content for the rest of the session.
  Now also reset on detection.
- **MEDIUM.** "Delete conversation" (DM hide) and "Leave channel" could
  have their cache-clear silently undone: if the conversation being
  cleared was the one currently open, its view stayed mounted (hide) or
  its unmount cleanup fired its own flush immediately after (leave),
  re-writing the cache moments after it was cleared. Both actions now
  navigate away from that conversation first (when it's the one open) and
  defer the clear a tick, so it lands after any unmount flush rather than
  before it.
- **MEDIUM.** `readCachedMessages` could throw on a corrupted disk blob
  with a malformed (e.g. `null`) row element, and it's called synchronously
  inside a `createResource` fetcher's channel-switch branch, BEFORE that
  fetcher's own `try` — an uncaught throw put the whole resource into an
  error state, breaking the entire view for the rest of the session (not
  just a bad row). Reachable by anyone who can write `localStorage` for
  this origin (XSS, devtools, a malicious extension) — already named as
  in-scope in this module's own threat model. Now defensive per-row, and
  the whole function is wrapped as a second safety net.
- **MEDIUM.** The per-conversation byte-budget self-trim re-stringified
  the ENTIRE (shrinking-by-one-row) object on every trim iteration —
  O(n²) — measured at ~94ms of blocking main-thread work per persist tick
  for a hostile channel's 50 near-max-size messages, repeatable up to once
  per second while messages flow. Rewritten to size each row once and
  take a single cumulative-size slice — O(n).
- **NOTE.** The in-memory `warm` layer could hold a different (untrimmed)
  row count than what a self-trim actually wrote to disk, so the same tab
  could read back more rows than were ever really persisted. `warm` is
  now set from what `writeConvToDisk` reports was actually written.
- **NOTE.** `isAccessRevokedError`'s regex is now anchored to the start of
  the message — unanchored, a non-403/404 error whose response body
  happened to quote 404-shaped text could false-positive.
- **NOTE.** `CACHE_VERSION` bumped 1→2 alongside the `cachedAt` (TTL)
  field, closing a gap where a hypothetical pre-`cachedAt` blob would read
  as permanently expired without ever being cleaned up (harmless in
  practice — this feature had not shipped, so there were no real v1
  blobs — but free to close before anything ships).

**Round 3 re-audit: the cross-conversation bug reopened a THIRD time, via
a path neither prior round touched — the `createResource` SOURCE
function.**

- **MEDIUM, the headline finding.** `DmConversationView.tsx`'s resource
  source was `authStatus() === 'ready' ? props.peerAddress : undefined` —
  conditionally `undefined`. Solid's `createResource` SHORT-CIRCUITS
  entirely when its source is falsy: no fetch starts, and critically
  `loading` stays `false` while `value()` keeps whatever the PREVIOUS
  peer's fetch last returned. That silently bypassed round 2's
  `messages.loading` guard specifically across a disconnect/reconnect
  (the one path where `authStatus` actually leaves `'ready'` mid-session),
  reopening the exact write-under-the-wrong-key bug for the third time.
  Reproduced empirically. `ChatView.tsx`'s source was already an
  always-truthy object (`{ channelId, auth }`) and was never affected —
  the DM view's source is now the same shape (`{ peer, auth }`), with the
  ready/not-ready decision moved inside the fetcher where returning
  `undefined` doesn't short-circuit anything.
- **MEDIUM.** `writeCachedMessages`/`readCachedMessages` never actually
  checked for an active wallet themselves — they relied on `scopedKey`
  returning `null` deep inside `writeConvToDisk`/`readConvFromDisk` to
  make the DISK operations no-op, but `warm.set`/`warm.get` don't go
  through `scopedKey` at all. A debounced write already armed when
  `setWalletScope(null)` fires (e.g. mid-disconnect) could repopulate the
  in-memory `warm` layer moments after the wallet-switch reset had just
  cleared it — served from memory to whatever reads that key next, until
  the following account-switch self-heals it. Both functions now check
  for an active wallet up front, closing the gap at its actual source
  instead of leaving it implicit two layers down.
- **LOW.** The now-removed-elsewhere-but-still-present `channel_id`/
  `author` "defense in depth" filters were still in the MERGE effects
  (round 2 removed them from the persist effects only). Confirmed harmless
  today (same reason as before — the fields they check don't exist on a
  REST envelope, or match unconditionally) but a LATENT hazard in the
  other direction: if the node ever attached `channel_id` in an
  unrecognized shape, the check would silently disable that channel's
  cache reconciliation forever — precisely the "stale content renders
  indefinitely" failure this whole module exists to prevent. Removed for
  consistency with the persist-effect decision.
- **LOW.** `touch()` (the cross-conversation LRU bookkeeping) ran even
  when a write totally failed, spending one of 30 LRU slots — and
  potentially evicting a genuinely-persisted sibling — for nothing. Now
  only records a conversation as touched when a write actually landed.
  **This was itself reversed by round 4 below** — that "for nothing" framing
  missed that skipping `touch()` on failure left the failed conversation
  permanently un-evictable instead.
- **NOTE.** The `setTimeout(0)`-deferred cache-clear ordering in
  `Sidebar.tsx` (added in round 2) works correctly, verified empirically,
  but its comment described the wrong mechanism (claimed a microtask
  boundary; the real reason is that `navigate()` changes
  `window.location.hash`, and the resulting route disposal is itself a
  same-priority `hashchange`-driven macrotask that a `setTimeout(0)`
  reliably queues after in every current engine). Comment corrected to
  describe the real, if less formally guaranteed, ordering.
- **Added `src/pages/conversationCacheWiring.test.ts`** (4 tests) — a
  regression test for the WIRING pattern itself (source + fetcher + merge
  effect + persist effect) against the real Solid scheduler, including a
  negative control proving the harness actually detects the bug class.
  `npm test` now passes `--conditions=browser --conditions=development`
  (verified: no effect on the other 63 pre-existing tests) so this
  actually runs reactively instead of against Solid's non-functional SSR
  build.
- **Deliberately not done, recorded rather than silently skipped:**
  extracting the duplicated merge/persist-effect wiring out of
  `ChatView.tsx` and `DmConversationView.tsx` into one shared, single-
  source-of-truth helper. That duplication is the actual reason this bug
  needed independent discovery and fixing in each file, twice. Not
  attempted in this pass — a fourth non-trivial change to this exact
  fragile area, needing its own audit round, was judged a worse trade
  than shipping the now-triple-verified fix and recording the follow-up
  explicitly. The new wiring test above at least means a future version
  of this bug gets caught before an audit round has to find it again.

**Round 4 re-audit — the cross-conversation wiring bug itself: NOT found
again.** This round deliberately went looking for a fourth mechanism (an
adversarial harness modeling the DM view's manual 8s poll `refetch()`,
`authStatus()` transitions mid-switch, and 60 randomized interleaved
switches — none of which any prior round's reproduction covered), traced
Solid's actual scheduler source directly rather than just re-reading the
guard code, and found the round-1/2/3 fixes hold: `refetch()` takes an
identical path to a source-change load (so the manual poll doesn't bypass
the guard), an abandoned in-flight fetch (manual or source-driven) can
never commit its value regardless of what races it, and the merge/persist
effects' ordering relative to the resource's own load is structurally
guaranteed by Solid's queue separation (pure computations before user
effects), not incidental timing. Two NEW findings, both confined to
`messageCache.ts` alone (not the wiring):

- **MEDIUM.** `writeCachedMessages` ran the expensive part (base64-
  encoding every message's payload) on the ENTIRE incoming snapshot before
  capping to `MAX_ROWS_PER_CONV`, rather than after. `ChatView.tsx` can
  pass up to 1000 rows (`MAX_TOTAL_MESSAGES`, after sustained scroll-up)
  to keep the newest 50 — measured at up to ~530ms of blocking work for a
  hostile channel's near-max-size flood, landing on every channel switch
  (`onCleanup`) and every tab hide (`visibilitychange`). The exact same
  shape as the O(n²) `trimToByteBudget` finding from round 2 (there:
  ~94ms/tick), reintroduced one layer earlier. Fixed by deduping, sorting,
  and capping the RAW messages first, and only then projecting the
  surviving <= 50 rows through the (expensive) encoding step.
- **MEDIUM.** Round 3's own `touch()` fix — only recording a conversation
  as LRU-touched when its write actually succeeded — meant a conversation
  whose write fails even after eviction-and-retry (the exact hostile-flood
  scenario this module is hardened against) lands in the in-memory `warm`
  layer but NEVER in the LRU index, and `warm` is only ever pruned by
  walking that index. Such an entry — holding the pre-trim, potentially
  multi-megabyte version of the conversation by design — became
  permanently un-evictable, defeating the 30-conversation bound
  specifically under sustained quota pressure (round 5 found this
  unconditional `touch()` still wasn't sufficient on its own when
  `localStorage` is entirely unwritable — see below). Both findings' fixes
  are covered by 2 new tests, each verified against a negative control
  (temporarily reverting the fix) to confirm the test actually catches the
  regression, not just that it passes.
- `package.json`'s test script dropped the `--conditions=development` flag,
  keeping `--conditions=browser` alone. Round 5 later corrected the reasoning
  recorded here at the time: the two condition sets do NOT resolve `solid-js`
  to byte-identical files (`--conditions=browser` alone resolves to
  `dist/solid.js`; adding `development` resolves to a different file,
  `dist/dev.js`) — the change is still correct, just for a different
  reason than originally stated: `dist/solid.js` is the exact production
  reactive build `vite build` actually ships, so testing under it (rather
  than the dev build) tests the real thing with one fewer moving part.
- **Deferred, recorded explicitly, not reachable today:** (a) a debounced
  write armed under wallet A could in principle write into wallet B's
  namespace if it fires after `setWalletScope(B)` — the round-3 guard
  checks "is a wallet active", not "is it the SAME wallet that was active
  when this write was scheduled". No extension `accountsChanged` listener
  exists in this codebase, and every actual account-switch path already
  unmounts and flushes the chat views first, so this has no live trigger
  today; worth closing before any code path changes that. (b) On a cold
  boot, `bootstrapNodeSelection()` can silently switch the active node
  (no reload, unlike a user-driven node switch) while a chat view is
  already mounted against the previously-selected node, opening a narrow
  window where a persist tick writes under the new node's cache key —
  same wallet, same channel id, so the blast radius is stale/wrong-node
  content, not a privacy or cross-account boundary.
- **Not done, recorded as a worthwhile follow-up:** broadening
  `conversationCacheWiring.test.ts` to also model `refetch()`, the seed
  effect, and the merge effect together (the round-4 audit's own
  ephemeral harness did this and is what actually found there was no
  fourth mechanism) — the shipped test currently covers the persist
  effect in isolation. Not folded into the committed suite this round;
  the wiring class is confirmed closed for now via the audit's own
  (unshipped) harness, so this is a coverage improvement, not an open
  finding.

**Round 5 re-audit — scoped narrowly to the two `messageCache.ts` fixes
above (not the wiring, per round 4's own recommendation), and specifically
verified rather than just re-read: differential fuzzing (6,000 randomized
cases) confirmed the raw-message dedup/sort/cap reordering is behaviorally
equivalent to the old projected-then-capped approach for well-formed
input; the performance claim was actually measured (1000×64 KiB snapshot:
~620ms old vs. ~31–35ms new, ~20x); the "does frequent `touch()`-ing of a
perpetually-failing conversation poison the LRU" hypothesis was probed
directly and is not a real concern (one idempotent slot, not one per
attempt); both new tests' negative controls were independently re-verified
(temporarily reverting each fix, confirming the corresponding test fails,
restoring). No critical/high/medium findings — the round-4 fixes hold.**

- **LOW.** `warm`'s bound still depended on the LRU index itself being
  writable — if `localStorage` is entirely unwritable for this origin
  (private-mode "block all site data", a near-zero quota, or quota already
  exhausted by non-cache data), the index can never be recorded, so
  neither `touch()`'s own cap nor `evictOldestHalf` can ever run, and
  `warm` grows without bound regardless. Measured: 200/200 conversations
  retained with `localStorage` fully unwritable, before this fix. Added a
  second, unconditional bound directly on `warm.size`, independent of
  whether any disk write ever succeeds — oldest-first by insertion order
  (not true recency-LRU, since `Map` re-`set` of an existing key doesn't
  refresh its position, but a hard bound that doesn't depend on the index).
  Covered by a new test forcing every write to fail and confirming the
  earliest conversation is still evicted from `warm`.
- **NOTE.** The new raw-level dedup assumes its input is already deduped
  by `msg_id` — true of both real call sites today, but if a later id
  collision's SECOND occurrence were rejected by `toCacheRow` (oversized/
  malformed payload), the id is now dropped entirely rather than falling
  back to an earlier good copy (a narrow divergence from the pre-round-4
  behavior). Recorded in a code comment rather than fixed, since it isn't
  reachable through either current caller.
- **NOTE.** The raw-level sort's timestamp handling didn't match
  `toCacheRow`'s own normalization (`?? 0`, which only guards `null`/
  `undefined`, vs. `toCacheRow`'s `typeof === 'number' ? x : 0`, which
  also catches a non-numeric timestamp) — a bogus timestamp from a
  malicious/buggy node could sort differently between the two and
  displace a legitimate row from the 50-row cap. Now uses the same
  normalization in both places.
- CHANGELOG numbers and claims in the round-3/round-4 sections above
  reconciled to their final values (they had drifted mid-edit across
  rounds — e.g. an intermediate "37 tests" that was already stale by the
  time round 5 started, and the byte-identical claim corrected as
  described above).

## [0.79.1] - 2026-09-23

### Fixed

- **Channel content stopped loading entirely** (`ChatView.tsx`, since 0.79.0):
  `setStrandedRecoverAttempts` was called inside the `messages` resource's
  fetcher, but the signal itself was declared later in the file. Solid's
  `createResource` runs its fetcher SYNCHRONOUSLY up to the first `await` as
  part of setting up the resource — inline during the component's initial
  body execution, not deferred to a later microtask — so this threw
  `ReferenceError: Cannot access 'setStrandedRecoverAttempts' before
  initialization` on every channel open, and the uncaught rejection left the
  message list permanently empty. Fixed by moving the signal's declaration
  above the resource. Caught only by actually running the app — neither
  `tsc` nor the test suite renders real Solid components, so this shipped
  despite both passing clean.

## [0.79.0] - 2026-09-22

### Added

- **Interactive message buttons** (protocol §3.3, `sdk-js` 0.61.0+): any
  wallet's chat message can attach up to 10 rows × 8 buttons (40 total) that,
  when tapped, sign and send an ordinary message whose content is the
  button's literal command — no confirmation dialog, matching the "immediate
  send" design. A press is flagged `via_button` and hidden from this
  client's default feed and new-message scroll counter (but never from a
  permalink to it — see Fixed; this client has no in-page message search or
  moderation view to suppress it from), so only the bot's reply becomes
  visible, letting a bot author build Telegram-style quick-reply menus
  (price/chart timeframe pickers, poll options, sub-menus)
  without any new wire construct. Works unchanged in encrypted and private
  channels — only `content` is ever sealed, so a press there is built and
  sent through the same epoch-key path as a typed message.
- Disclosure of the literal command a button will send (frontend spec
  §6.1.3, mandatory): a hover tooltip before pressing (mouse/desktop), and an
  input-agnostic, persistent "Sent: `<command>`" confirmation after —
  covering touch devices, where no hover affordance exists, without a
  hand-rolled long-press gesture.

### Fixed

- A permalink (`?msg=`) to a button-press message is no longer unreachable —
  it's exempted from the default-feed suppression, case-insensitively, once
  a visit to it resolves, per spec's "search results, permalinks, and any
  moderation view MUST render every message unconditionally."
- The new-message scroll badge no longer counts a button press from another
  user — it was suppressed from the feed but still incremented the "N new"
  counter, so scrolling down showed nothing new.
- A channel page consisting entirely of button-press messages (e.g. many
  users tapping one bot menu) no longer renders permanently blank with no
  way to reach the real history above it — `via_button` carries no
  server-side authority, so this was reachable by any wallet, not just a
  legitimate high-traffic bot. Older pages now auto-load (capped) until real
  content surfaces or history runs out; a channel whose entire loaded
  history is suppressed presses correctly falls back to the normal empty
  state once there's nothing older left to fetch.
- A button row that decodes to zero buttons (a malformed/truncated wire
  payload) no longer renders as blank vertical space under the message.
- Buttons no longer render (and no longer risk seeding an encrypted
  channel's epoch key as a side effect of one tap) for a user who isn't
  allowed to post in the current channel — they're now gated behind the
  same `canPostHere()` check as the composer.

## [0.78.0] - 2026-09-13

### Added

- **Invite-by-address now works for public channels too**, not just
  private ones. It previously granted no access on a public channel (anyone
  can already self-join freely) so the UI only showed it for private
  channels — but `ChannelInvite` now also generates a `channel_invite`
  notification (l2-node 0.128.0+) addressed to the invitee regardless of
  channel type, which is how a service/bot discovers "a channel owner wants
  me here" and joins on its own. A moderator or owner can now invite a bot
  (or anyone) to a public channel the same way they could already invite to
  a private one.

## [0.77.0] - 2026-09-12

### Added

- **`/`-command autocomplete for bots in channels** (frontend spec §6.1.2,
  protocol §3.11). Typing `/` at the start of a channel composer opens a
  keyboard-navigable picker of the commands offered by bots in that channel.
  - Triggers at **position 0 only** — not after whitespace, unlike `@`. A
    mid-message `/` is a date, a path, a fraction or an "and/or"; a leading one
    is unambiguous. A space closes the picker, since the user has moved on to
    arguments.
  - Matching is **case-insensitive** — mobile keyboards autocapitalise an empty
    composer, so `/C` finds `c`.
  - Picking a command inserts an ordinary chat message (`/name …`). When two
    bots in the channel expose the same command name it inserts `/name@handle`
    **and** puts the bot's wallet in `mentions[]`, so the address routes and a
    self-declared, non-unique handle cannot misdirect the command.
  - The bot list is fetched on channel open and cached for 60s — not per
    keystroke — and refreshed on the `bot_commands_changed` WebSocket event.
    Rows are capped at 20, matching the mention popover.
  - Every row shows the bot's **truncated `klv1…` address**, the same
    anti-impersonation rule §6.1.1 imposes on the mention popover, and for the
    same reason: handles are self-declared and non-unique.
  - Descriptor text renders as **plain text only** — never through
    `FormattedText` or any markdown/mention/link pass — and goes through
    `stripBidi()` at render even though the node rejects those codepoints,
    because the node serving you may be older than 0.127.0.
- **Bot badge** on message bubbles, mention-popover rows and command-picker
  rows. Neutral chrome — not a checkmark, not a shield, no green. It sits
  **beside** the on-chain verified badge and is never merged with it: `verified`
  means the wallet paid to register on-chain, `bot` means the account says it is
  automated. Shown for **every** self-declared bot, verified or not — an
  unverified bot is precisely the one a user most needs labelled.
- `is_bot` on the profile cache, so the badge works anywhere a profile is
  already resolved. Arrives via `GET /users/{address}`, a JSON passthrough, so
  it needs no node-side handler change; absent on pre-0.127.0 nodes, which reads
  as false.
- New i18n keys (`bot_badge`, `bot_badge_tooltip`, `bot_commands_label`) in all
  7 locales.

### Notes

- Requires l2-node 0.127.0 for `GET /channels/{id}/bots`. Against an older node
  the fetch fails, the picker never opens, and `/` stays ordinary text — which
  is the correct fallback rather than an error.
- The picker is **not** disabled in private channels. Doing so would be theatre:
  a bot invited into a private channel holds the symmetric epoch key and
  decrypts every message whether or not the composer autocompletes. The access
  comes from the invite, not the picker.

## [0.76.3] - 2026-09-04

### Fixed

- `news_following_empty` translation key was missing from every locale, so
  the empty "Following" feed showed the raw i18n key instead of translated
  text. Added across all 7 languages. Same gap found and fixed on desktop
  (1.76.2), which shares this exact string/behavior.

## [0.76.2] - 2026-09-04

### Changed

- Clarified `deviceEnc.ts`'s `getOrCreateDeviceId()` doc comment, which
  called the value a *"stable per-install device identifier"* — misleading,
  since it's actually per-ACCOUNT by construction (`deviceId` is a
  `PER_WALLET` key in `settings.ts`, transparently resolved to
  `ogmara.deviceId::<address>`). Investigated after a desktop security audit
  raised it as a possible cross-account privacy leak (a shared `device_id`
  would publicly link two wallet addresses as the same physical device,
  docs/specs/05-clients.md §5.5.1a) — confirmed the underlying behavior was
  already correct on both desktop and web; only the comment was stale. Added
  `deviceIdScope.test.ts`, a behavioral regression test (two accounts on one
  install resolve to two different `device_id` values, stored under distinct
  address-suffixed keys) exercising the real modules end to end, since the
  only existing coverage checked classification, not runtime behavior.
  Required enabling `allowImportingTsExtensions` in `tsconfig.json` (already
  set on desktop) so `settings.ts` could use an explicit `.ts` import
  specifier `node --test` can resolve, matching this project's existing
  convention for test-reachable modules.

## [0.76.1] - 2026-09-04

### Fixed

- **"Ungrouped" was the only channel section in the sidebar that couldn't
  collapse**, while user-created groups could. Its header was a plain,
  non-interactive `<div>` with no toggle at all. Now uses the same
  `org-group-header`/`org-group-toggle` markup as a real group (chevron +
  click-to-collapse), keyed on the `UNGROUPED_BUCKET` sentinel already used for
  its drag-and-drop drop target — with no rename/delete menu, since it isn't a
  real group. When there are no groups yet there is no header at all, matching
  the existing plain-list behavior, and in that case the list is never hidden
  (there would be no way to expand it again). Same bug, found and fixed
  identically on desktop and mobile.

## [0.76.0] - 2026-09-04

### Changed

- **Followed Topics moved out of the News sidebar and into its own settings
  page**, ported from desktop (1.74.0). The sidebar section used to be an
  always-expanded management panel — an add-topic input, per-tag ✕ buttons,
  inline rename, a floating context menu — sitting in a list of feeds that
  otherwise looks like Global and Following: an icon, a label, a description,
  click to switch. It read as a settings panel bolted onto the sidebar.

  The sidebar now shows exactly two kinds of entry — Followed Topics and one
  row per topic group — styled identically to Global/Following, with the
  description line listing the hashtags each one covers. All editing lives on
  a new page at `/settings/topics` (`TopicsSettingsView`), reached via a
  "Manage topics" link. Unlike desktop, this keeps `window.confirm` for the
  delete-group prompt — desktop had to replace it because Tauri's dialog
  plugin hijacks `window.confirm` to call an IPC command that throws instead
  of showing anything; a real browser has no such problem, and `window.confirm`
  is what every other destructive action in this app already uses.

### Fixed

- **The sidebar's active tab did not follow "Default Landing View."** Setting
  it to News opened the News pane correctly (`index.tsx` already rewrites the
  boot URL from that setting before the router parses it), but the modern
  sidebar's Chat/News Feed/Messages tab strip always initialized to Chat — the
  two were never connected. `activeTab` is now seeded from the real initial
  route, and a `createEffect` keeps it in sync with any navigation that
  doesn't go through the sidebar's own tab buttons.
- The classic sidebar's "Settings" row now also highlights while on
  `/settings/topics`, matching how it already covers `/settings`.

## [0.75.2] - 2026-09-03

Second audit pass, against the tree 0.75.1 fixed.

### Fixed

- **The enc-key guard turned key sharing into key destruction.** 0.75.1 stopped
  `getOrCreateEncKeypair` minting into the shared device-global slot by checking
  that a wallet scope existed — but not that it was UNCHANGED, while
  `encVaultStore` re-resolved the slot after the IndexedDB round-trip. A wallet
  switch mid-call therefore landed the freshly minted secret in the OTHER
  wallet's slot, overwriting its live X25519 key: every envelope wrapped to that
  `enc_pub` permanently undecryptable, and `revokeStaleEncKeys` then retiring it.
  A narrower blast radius than the sharing bug, but a worse outcome.

  The slot is now captured once before any await and written through
  `encVaultStoreAt`, which refuses a slot that already holds a secret — minting
  only ever follows an empty read, so a non-empty slot means the target moved.

- The disconnect teardown now runs BEFORE the wallet scope is cleared, matching
  desktop. Awaiting it (0.75.1) fixed the late-resolution hazard; running it
  after every signal had been nulled still left the previous account's content
  keys and decrypted-media object URLs live for the duration of the teardown.

## [0.75.1] - 2026-09-03

### Security

- **The device encryption key could still be minted into the shared global
  slot.** `getOrCreateEncKeypair` resolved its slot across IndexedDB awaits and
  fell back to the legacy device-global key when no wallet was scoped — so a
  disconnect landing in that window wrote one wallet's fresh secret where the
  NEXT wallet's adoption path would claim it as its own identity. That
  reintroduces the shared `enc_pub`, and with it cross-account envelope
  decryption, which 0.75.0 exists to remove. It now refuses to mint with no
  wallet active, matching desktop.
- **The E2E cache teardown on disconnect was fire-and-forget.** The DM,
  channel, key-vault and decrypted-media clears ran un-awaited at the very end,
  after the scope had already been cleared. On the extension path — where
  disconnect-then-reconnect IS the account-switch gesture — the next wallet
  could start while the previous one's content keys and decrypted-media object
  URLs were still live, and a late-resolving clear could then wipe the new
  wallet's fresh caches.
- `decryptAndApplySettings` now re-checks the active wallet after its decrypt,
  matching the guard its sibling `downloadChannelOrg` already had. It awaits
  `deriveKey` and `crypto.subtle.decrypt` before writing pinned/muted channels
  and news read positions through the scoped setters and then re-uploading — a
  switch inside that window filed one account's settings under another's
  namespace and pushed them to the node.

Found by the full audit pipeline run over the multi-account work; the desktop
equivalents shipped in desktop 1.70.0.

## [0.75.0] - 2026-09-03

### Fixed

- **Disconnecting a wallet left the previous account's data in the browser.**
  Topic groups, channel organisation, collapsed groups, joined channels, hidden
  DMs, the cached own-avatar, pinned/muted channels and users, news read
  positions and the notification read marker all lived under GLOBAL
  localStorage keys. Connecting a different wallet showed the previous
  account's lists — confusing, and a privacy leak between accounts on a shared
  browser. Reported against mobile first; the web client had it too, from the
  same pattern.

  Per-wallet data is now namespaced `<key>::<address>` and wiped on disconnect.
  Namespacing alone would keep the data addressable in the browser forever;
  wiping alone would lose it whenever the extension switched away and back —
  doing both means an account's data survives a switch but not a deliberate
  disconnect. Device-level preferences (language, theme, node URL, font size,
  sidebar width, push) stay global, so connecting a different wallet does not
  reset the app.

  A one-time migration claims the pre-namespacing keys for the wallet that
  owned them — the last persisted `walletAddress`. It runs exactly once, before
  any wallet is connected: doing it later, with a different wallet active,
  would irreversibly adopt the old account's channels and topic groups into the
  new account's namespace, which is the reported bug made worse.

- **The device encryption key was shared across wallets.** `enc_pub` is
  published to the node's directory in the clear, so one secret served two
  wallets published the SAME `enc_pub` for both — proving to the node, and to
  anyone reading the directory, that they are the same person. Worse, a
  ciphertext wrapped to wallet A was decryptable by wallet B in the same
  browser. This bit hardest on the extension path, where disconnect
  deliberately keeps the device key so the L2 identity is reused on reconnect.
  The secret is now per wallet, with the legacy one adopted by COPY (never a
  move) for the first wallet to look, so an interrupted adoption cannot destroy
  a key that existing envelopes are wrapped to. Matches protocol spec §2.4.

### Security

- **Settings sync could write one account's data into another's namespace.**
  `downloadChannelOrg` and `downloadSettings` had no wallet guard, and there
  are several awaits between fetching the blob and applying it. A
  disconnect-then-connect-another-wallet landing in that window wrote the first
  account's channel organisation, hidden DMs and followed topics into the
  second account's storage — and then uploaded them under that account's key,
  linking the two accounts' interest graphs on the server. Both now capture the
  wallet up front and re-check it after every await, before any write.

- **The enc-key binding could revoke the wrong account's key.**
  `ensureDeviceEncBinding` runs un-awaited on connect and resolves its keypair
  from the current wallet scope. A switch mid-flight bound the new account's
  `enc_pub` to the old account's wallet, and the follow-up revoke retired the
  old account's real key — making every envelope already wrapped to it
  permanently undecryptable. Guarded after the keypair resolves and again
  immediately before the irreversible revoke.

- Armed settings-sync upload timers are cancelled before teardown. A timer
  firing mid-disconnect resolves the key via `vaultExportKey()` and would have
  sealed the departing account's data under whatever key was current by then.

## [0.74.0] - 2026-09-02

Verification now pays the on-chain registration fee and credits the node the
user verified through (smart-contract 0.10.0, l2-node 0.126.0+).

### Fixed

- **`callValue` was sent as a STRING, which the Klever node rejects outright**
  ("cannot unmarshal string into Go struct field
  SmartContractRequest.callValue of type int64"). Every payable contract call
  from this client was therefore broken. It went unnoticed because no payable
  call had ever shipped — `sendTip` builds a type-0 transfer, not a contract
  invoke, so `value` was never set. Verified against live testnet on both the
  extension and direct-RPC signing paths: the number form is accepted, the
  string form is not. **This fix is a prerequisite for verifying at all once a
  fee is set.**

### Added

- `registerUser` accepts the live fee and the node operator to credit. The fee
  is read from `GET /api/v1/registration/info` at CONFIRM time, never
  hard-coded — it is set by node governance and changes with no client
  release. `via_node` is an `OptionalValue` tail argument encoded by presence,
  so omitting it routes the whole fee to the protocol treasury.
- Cost disclosure before the user commits: the fee, the operator's share, the
  network fee, and what verification unlocks. Rendered as a themed panel using existing CSS tokens.
- New `verification_fee_*` strings in all 7 locales.

### Changed

- Stale cost text corrected. "~4.4 KLV" is the NETWORK fee only; the protocol
  verification fee is separate, governance-set, and read live.


### Security

- **CRITICAL — the smart contract address was taken on the connected node's
  word.** `setContractAddress` accepted whatever `GET /api/v1/network/stats`
  reported, overwriting any configured value. Harmless while `register` was a
  zero-value call; the moment it carries a 100 KLV payment, a hostile node
  operator — anyone may run one — could name their own contract and receive
  the fee outright, with no refund and no recourse. The canonical addresses
  are now PINNED in the client per network, the node's value is advisory only
  and a mismatch is refused, and `invokeContract` additionally refuses to
  attach any value to an unpinned address.
- **Malformed operator addresses reached calldata.** `operator_address` came
  straight from the node into the `via_node` argument. The bech32 decoder
  verified only the charset — not the checksum or the 32-byte length — so a
  corrupt value produced a wrong-length argument that reverted the invoke,
  burning the network fee on every attempt with nothing pointing at the cause.
  The address is now validated centrally in `loadRegistrationCost` (checksum
  and payload length) and dropped to `null` when malformed, which the contract
  already handles by routing the whole fee to the treasury. The decoder itself
  was also hardened, and verified to produce byte-identical output to the
  SDK's across 2000 generated addresses.
- **A node could display one amount and charge another.** The displayed fee
  came from the node's own `registration_fee_klv` string while the signed
  amount came from a separate field, so the two could disagree. The display is
  now derived from the amount actually signed, and the panel's value is the
  one submitted rather than a second, later fetch.
- Fees above the contract's own 10,000 KLV ceiling are rejected as UNKNOWN
  rather than signed. Negative and non-decimal values are rejected too.

### Notes

- A failed fee lookup NEVER blocks verification. It degrades to "amount
  unknown — your wallet will show the exact cost", because the wallet's own
  confirmation still reveals it. Refusing to let someone verify because a
  lookup failed would be the worse failure.
- `contract_configured: false` and a null fee both mean UNKNOWN, not free.
  Treating either as 0 would build a zero-value transaction the chain rejects.

## [0.73.0] - 2026-09-01

### Fixed

- **Followed topics, channel groups and hidden DMs now sync across nodes, not
  just across devices on the same node.** Needs l2-node 0.125.0+ (which gossips
  the encrypted settings blob on the profile topic) and `@ogmara/sdk` 0.54.0.
  The settings upload now carries a cleartext `updated_at` (the max `updatedAt`
  across the synced objects) as the node's last-writer-wins key, and on
  connecting to a node the client re-uploads its copy once when it is newer than
  the node's (or the node has none) — seeding that node, which then gossips it
  on. Switching home node (failover, best-ping, or by hand) now surfaces the
  same followed topics / groups / hidden conversations instead of a different
  set per node.

## [0.72.2] - 2026-09-01

### Changed

- News Feed sidebar: the follow / unfollow controls are now always visible under
  **Followed Topics** instead of hidden behind a "Manage topics" toggle — an
  add-a-hashtag field plus every followed tag as a chip with a ✕ to unfollow.
  Each group's hashtags are likewise shown as ✕-removable chips under the group
  row. Removes the last remaining discoverability gap (there was no visible way
  to unfollow a topic).

## [0.72.1] - 2026-09-01

### Fixed

- News Feed topic groups: creating a group, renaming it, and adding a hashtag to
  it used raw `window.prompt` / `window.confirm` dialogs — unstyled OS popups
  that also render unreliably inside the Tauri webview (desktop). Replaced with
  inline `<input>` editing and a styled floating menu (Add topic / Rename /
  Delete), matching the channel-group sidebar. New groups are created with a
  default name and drop straight into inline rename. (Delete still uses the same
  `confirm()` the channel-group sidebar uses.)

## [0.72.0] - 2026-09-01

### Added

- **Follow news topics by hashtag, with subgroups.** Below Global / Following
  in the News Feed sidebar: a **Followed Topics** entry (the union of every
  followed hashtag) plus user-named groups. Follow/unfollow from the manage
  panel or any post's tag chip; create groups, rename/delete them, and add
  hashtags to a group. Selecting an entry filters the feed to those tags
  (`?topics=all` / `?group=<id>` → `listNews({ tags })`). The whole
  `topicGroups` object syncs across devices through the existing encrypted
  settings blob (last-writer-wins, debounced upload), and re-pulls on the new
  `settings_changed` WebSocket nudge (l2-node 0.124.0+) so a second device
  picks up an edit immediately. Needs l2-node 0.124.0+ for the server-side
  tag filter; against an older node the filter simply returns nothing.
- **Hot Topics ("Trending").** A list below the topic groups of the network's
  most-used news hashtags over a rolling 24h window, each with a usage count
  (`Intl.NumberFormat` compact). Click one to filter the feed to that tag.
  Refreshes every 60s and on window focus; hidden entirely against a node too
  old to expose the endpoint; a fresh/partitioned node's `scope: "local"`
  result shows a muted "network view warming up" hint.
- **Active-filter chip.** When the feed is filtered by a topic, group, or a
  trending tag, the header shows a `Filtered by #tag ✕` chip that clears back
  to Global. In-post tag chips now filter the feed in place instead of
  opening the search page.
- New i18n keys for all of the above, across all 7 locales.

### Note

- The SDK dependency (`@ogmara/sdk`, `file:../sdk-js`) must be built with
  `@noble/*` correctly resolved for `tsc` to see its types — see the sdk-js
  0.53.0 notes. CI builds it fresh; a local `npm run build` may trip on a
  pre-existing `@noble` hoisting issue that also affects the current `main`.

## [0.71.1] - 2026-09-01

### Fixed

- **Sidebar right-click menus no longer run off-screen.** With enough channels
  or DM conversations to fill the sidebar, right-clicking one near the bottom
  opened the context menu past the viewport edge, where its lower items were
  clipped or unreachable. Every sidebar floating menu (channel, DM, member, and
  channel-group) is now measured after it opens and pulled back into view —
  flipped above / left of the pointer when there is no room below / right, and
  clamped to an 8px margin from each edge. A menu taller than the viewport
  (many "move to group" targets) pins to the top and scrolls. Right-clicking a
  different row while a menu is open re-runs the repositioning.

## [0.71.0] - 2026-09-01

### Added

- **News Feed history + resume position.** The feed is now an accumulator, not
  a fixed 20-post page. Scrolling to the oldest loaded post autoloads the
  next-older page; scrolling back to the top autoloads posts that arrived
  since, with the viewport anchored so nothing jumps. Reopening the feed within
  24h restores the post you were last looking at as the scroll anchor (a page
  is fetched each side of it) so you scroll **up** for what's new; idle over
  24h — or a first visit — opens at the newest post. Applies to both the global
  and Following feeds (needs l2-node 0.123.0+ / `@ogmara/sdk` 0.52.0+ for the
  `before`/`after` cursors; older nodes degrade to a single newest page).
- "Show new posts" pill when a live post arrives while you're scrolled away
  from the top.

### Fixed

- **The feed jumped to the newest post whenever any reaction, comment, edit or
  delete arrived over the WebSocket — including the echo of your own reaction.**
  Every news WS frame triggered a full `refetchNews()` that rebuilt every card
  and reset the scroll position. Live news envelopes are now applied in place to
  the one affected card (reaction ±1, comment count, edited/deleted flags), the
  echo of the user's own action is skipped, and a genuinely new post prepends
  (when at the top) or increments the pill instead of reloading the list.

## [0.70.0] - 2026-08-31

### Fixed

- **Built-in (vault) wallets could not register or transact on-chain at all**
  — every on-chain SC call (`register`, `createChannel`, `delegateDevice`,
  `revokeDevice`, `updatePublicKey`) and tipping went through
  `window.kleverWeb` unconditionally, so a user who created/restored a
  wallet in the app's own vault (no Klever Browser Extension) saw
  "Install Klever Extension for on-chain features" even though the vault
  is a fully capable Ed25519 signer — desktop and mobile already sign
  these transactions directly via the vault, web never got the same path.
- **False "Already registered" error for an unregistered vault wallet** —
  a knock-on effect of the same bug: if the browser happened to have the
  Klever Extension installed (regardless of which wallet source the app
  was actively using), the register button appeared and silently signed
  the transaction with the *extension's own connected wallet* rather than
  the vault wallet shown in the UI. If that extension wallet had been
  registered previously, the SC correctly rejected the TX as
  `Already registered` — for the wrong address entirely, with no
  indication to the user that the signer didn't match the displayed
  wallet.

### Added

- Built-in wallets now build, sign (`WalletSigner.signRawHash`), and
  broadcast Klever transactions directly against the network's public
  node REST API (`/transaction/send` → `/transaction/decode` →
  `/transaction/broadcast`), mirroring desktop's and mobile's standalone
  signer. The Klever Extension path is kept for `klever-extension`
  wallet sessions. Verified against testnet: an unfunded vault wallet's
  register call now reaches the real node and fails with a genuine
  on-chain validation error instead of "Extension not available".

## [0.69.1] - 2026-08-30

### Fixed

- **Profile "Posts" count stuck at 50** for any user with more than 50
  posts. `UserProfileView.tsx` displayed `posts()?.length` — the length of
  the `limit: 50`-capped fetch — instead of the server's real count. Now
  reads the API response's `total` field (fixed server-side in l2-node
  0.122.2, which had the same bug: it echoed back the page length instead
  of computing a real total).

## [0.69.0] - 2026-08-30

### Added

- **Invite a wallet address to a Private channel directly**, without a
  deeplink. `ChannelSettingsView.tsx` gained an "Invite" section (creator/mod
  only, Private channels only) that calls the SDK's `inviteUser(channelId,
  address)` — already fully specced end-to-end (`ChannelInvite` message,
  `POST /api/v1/channels/:id/invite/:address`, node-side pending-invite gate
  on `ChannelJoin`) but never wired into any client UI. This is what makes
  inviting a bot/service wallet (which has no UI to click a deeplink)
  practical: the operator invites its address, then the bot calls
  `client.joinChannel()` itself.

### Fixed

- **No way back from a "details" view to wherever you actually opened it
  from.** `UserProfileView.tsx` had no back affordance at all — reachable
  from a chat message, a channel member list, a news post, a DM, search
  results, and more, but once there, desktop had zero way out short of the
  browser's own back button. `ChannelSettingsView.tsx`, `NewsDetailView.tsx`,
  and `DmConversationView.tsx` had a back button, but it always returned to
  one hardcoded parent regardless of where the view was actually opened from
  (e.g. opening a news post from Bookmarks or Search still sent you back to
  the main feed). `router.ts`'s `goBack()` (a working wrapper around
  `history.back()`) existed but was used in exactly one place. Added a
  navigation-count guard to `goBack(fallback?)` so it safely falls back to a
  sensible default only when there's no real in-app history to return to
  (e.g. a fresh deep link), and wired it into all four views plus the
  mobile-viewport global back button (previously just toggled the list/detail
  pane, dumping you into the chat list regardless of origin).
- Fixed a latent bug the above change would have triggered:
  `ChannelCreateView.tsx`'s back button passed the `goBack` function
  reference directly as an `onClick` handler, so the click event itself would
  have been passed as the new optional `fallback` argument.

## [0.68.2] - 2026-08-29

### Fixed

- **Editing an existing news post never restored its tags or attachments.**
  `ComposeView.tsx` decoded `post.payload` by calling `atob()` on it, on the
  assumption it was a base64 string — that assumption was always wrong; the
  L2 node sends `payload` as a raw byte array (`number[]`), which this file's
  own `getPayloadTitle`/`getPayloadContent` calls one line above already
  handled correctly. `atob()` on an array either threw (silently caught) or
  decoded garbage, so the tags field and attachment preview came back empty
  every time an existing post was opened for editing. Surfaced by the
  `@ogmara/sdk` 0.51.0 type fix (`Envelope.payload` is now correctly typed as
  `number[]`, not `string`) — this file no longer compiled once the lie was
  corrected. Now decodes `payload` directly, same as the rest of the file.
- Removed a dead `typeof props.post.payload === 'string'` branch in
  `NewsView.tsx`'s post-decode memo, left over from the same wrong mental
  model — `post` always comes from a real API fetch, never a locally
  constructed string-payload placeholder, so the branch never ran.

## [0.68.1] - 2026-08-28

### Fixed

- **Reposts rendered as empty cards** in the feed, a repost's own permalink,
  bookmarks, and a user's profile posts — header and action row, no title,
  no body, no link back to what was reposted. A `NewsRepost` payload only
  carries `{original_id, original_author, comment}`; the code decoded it the
  same way as a `NewsPost` (`title`/`content`), which is always empty for
  this type. Requires l2-node 0.122.1, which now enriches repost items with
  `original_*` preview fields — `NewsCard`, `NewsDetailView`, `BookmarkCard`,
  and the profile posts list all gained a quote-card branch that renders the
  reposted post's author/title/content (or "Original post unavailable" /
  "Message deleted" when it can't be shown), plus the repost's own optional
  quote-comment text.

## [0.68.0] - 2026-08-25

### Fixed

- **Clicking an image in a news post opened a new tab instead of the zoom
  viewer.** `ImageLightbox` — wheel/pinch/double-click zoom, pan, download — is
  mounted at the app root and already used by chat through `FormattedText`, but
  the news views never called it. They passed `MediaImage` an `href` and no
  `onOpen`, and that exact combination is what makes `MediaImage` fall back to
  rendering a plain `<a target="_blank">`. So the lightbox was present the whole
  time and news simply never opened it.

  Fixed at all three news sites: the feed card, the post in the detail view, and
  comment attachments. The inline thumbnail still uses `thumbnail_cid` while the
  lightbox opens the full-size `cid`.

## [0.67.0] - 2026-08-25

### Fixed

- **The news feed never updated live.** l2-node 0.119.0 fixes the node half of
  this (it previously broadcast no news envelope over the WebSocket at all);
  this is the client half. The feed now refetches when a news envelope arrives
  over the WS, instead of only when something forced a REST refetch.

  It refetches rather than splicing the envelope into the list: a WS frame is a
  raw envelope with a MessagePack payload, while the list holds node-decoded
  posts, so the two are not the same shape. Refetching also covers edits,
  deletes, reactions and reposts through one code path, and news volume is far
  too low for the extra request to matter.

  Requires l2-node 0.119.0+ to have any effect; against an older node the
  behaviour is unchanged rather than broken.

### Changed

- Bumped `@ogmara/sdk` to 0.48.0 for `isNewsEnvelope`.

## [0.66.0] - 2026-08-17

### Security

- **Cross-network envelope replay (l2-node final pre-mainnet audit C1) —
  coordinated wire-format cutover.** Bumped `@ogmara/sdk` to 0.42.0, which
  binds every signed envelope's msg_id/signature to the target Klever
  network — matches l2-node 0.83.0's `PROTOCOL_VERSION` 1 → 2 hard cutover.
  No app-level call-site changes needed for the normal `OgmaraClient` path
  (network resolution is internal to the SDK); `src/lib/deviceEnc.ts`'s two
  direct `buildDeviceEncBinding`/`buildDeviceEncRevoke` calls (these build
  wallet-authored envelopes outside `OgmaraClient`) now pass the new
  required `network` parameter via the SDK's new `OgmaraClient.getNetwork()`.
- **Breaking:** hard wire-format cutover — this build only works against
  l2-node 0.83.0+; a pre-0.83.0 node rejects every envelope it sends.
  Ships together with matching bumps in `desktop` and `mobile`.
- **Same finding, second signing scheme (post-fix internal audit).** The
  device-key-registration claim (`ogmara-device-claim:...`, built by
  `registerDeviceOnNode` in `src/lib/auth.ts` via the SDK's
  `buildDeviceClaim`) signs a fixed string, not a msg_id, so it needed its
  own network binding — now passes `network` from
  `getClient().getNetwork()`.

### Fixed

- `npm audit`: bumped a transitive `nanoid` (via `vite` → `postcss`,
  build-tooling only, not shipped) past a high-severity infinite-loop
  advisory (GHSA-2v37-7h3g-55p8) via `npm audit fix`.

## [0.65.3] - 2026-08-16

### Fixed

- **DM conversation list could go blank in the sidebar on a transient REST failure** (e.g. right after the connected l2-node restarts). `dmConversations`'s `createResource` fetcher in `Sidebar.tsx` treated any fetch error as "no conversations" (`catch { return []; }`); the channel list already had a `localStorage` cache-fallback for this exact failure mode, but DMs didn't. Fixed by giving DM conversations the same per-(node, wallet) cache-and-fallback treatment. Also scoped the existing channel-list cache key by wallet address (previously node-only) — private channel membership is wallet-specific, so a node-only cache key could otherwise show a previously-connected wallet's channels to a newly-connected different wallet on the same node+browser profile until the next successful refetch. Same class of bug (and same fix) shipped for desktop in its 1.50.4.

## [0.65.2] - 2026-08-02

### Fixed

- **Preventive: the node's per-IP media-concurrency cap could be tripped by a
  channel with many attachments.** Found and fixed live on desktop (a
  channel with several encrypted images froze the app, see desktop
  CHANGELOG 1.50.2) — `fetchCipherWithRetry` fired one ciphertext GET per
  attachment/thumbnail with no concurrency limit, and any non-200/404
  status (including `429 too many concurrent media requests` from the
  node's per-IP limiter, `l2-node api/media_limiter.rs`, default 4
  concurrent) failed immediately instead of retrying. A browser tab's own
  per-origin connection throttling likely kept this from manifesting here,
  but that's not a guarantee (doesn't hold over HTTP/2's much higher
  multiplexed concurrency), so the same fix is applied for consistency:
  a `MAX_CONCURRENT_MEDIA_FETCHES = 3` slot queue, and 429 is now retried
  (honoring the node's `Retry-After` header, clamped to the remaining
  retry budget) instead of failing immediately.

### Security

- The `Retry-After` value the node returns is untrusted input; the retry
  wait is now clamped to the remaining `MEDIA_FETCH_MAX_WAIT_MS` budget so a
  large or malformed value can't stall a single attachment past the
  documented wait window (audit finding).

## [0.65.1] - 2026-08-02

### Fixed

- **Cross-node media retry budget (45s) was sometimes shorter than the
  node's own worst-case fallback.** l2-node's cross-node media fallback
  (spec 03-l2-node §3.3.1) dials up to 3 candidate peers at 5s connect / 30s
  total each — up to ~90s server-side before it even reports a miss. A 45s
  client retry budget could give up before the node's own fallback had a
  realistic chance to land, permanently failing an attachment until the
  user navigated away and back (confirmed live: an image 404'd through the
  full retry window, then decoded fine after switching channels and
  returning — same CID, same key, it just needed more time). Raised the
  budget to 3 minutes and the poll interval to 5s (fewer redundant requests
  over the longer window) in `src/lib/mediaCrypto.ts`.

## [0.65.0] - 2026-08-02

### Security

- **Media encryption gate failed OPEN: private/encrypted-channel images could
  upload to IPFS as plaintext.** `isEncrypted()` read
  `channelInfo()?.channel?.encryption_enabled`/`channel_type` directly off a
  `createResource` that returns `undefined` while loading (initial channel
  open, or mid-refetch) — both clauses default to `false` when the record
  isn't in yet, so an image attached during that window uploaded UNENCRYPTED
  even in a private channel, readable by any non-member, the node, or
  anyone on IPFS. Confirmed live: `GET /media/:cid` returned a valid PNG,
  not ciphertext.
  Fixed by extracting the decision into `src/lib/channelEncryption.ts`'s
  `resolveIsEncrypted()`, which **fails closed**: unless the channel record
  has definitively resolved (`state === 'ready'`) to a record that is
  neither private nor `encryption_enabled`, it now returns `true`. Also
  disabled both attach entry points (`MediaUpload`, the modern-style attach
  button) until the channel record resolves, so a user can't even try to
  attach mid-load — belt-and-suspenders alongside the fail-closed check.
  DMs were verified independently: `attachFile` calls the encrypted upload
  path unconditionally with no resource dependency, so no equivalent race
  exists there.
- **`canEdit()` used the wrong check and allowed plaintext edits on
  public-encrypted (P4) channels.** Found while auditing the fix above: the
  edit gate checked `!isPrivate()` (channel TYPE) instead of `!isEncrypted()`
  (whether content is actually encrypted) — a public channel with
  `encryption_enabled: true` isn't "private" by type, so editing was never
  blocked there, and an edit would have sent the new text as plaintext.
  Fixed to check `!isEncrypted()`, which also inherits the fail-closed fix
  above.
- Added the first regression tests in this repo:
  `src/lib/channelEncryption.test.ts` (8 cases, `node --test`, no new
  dependency — Node 24 strips simple TS syntax natively). New `npm test`
  script; `tsconfig.json` excludes `*.test.ts` from the app's own
  bundler-mode typecheck.
- **Known gap, not yet fixed (flagged by the same audit):** `isPrivate()`
  itself still fails open the same way while `channelInfo` is unresolved,
  and separately still drives `encFloor()` (the P2d member-removal
  rotation-floor check) — a fast channel-switch-then-send could in theory
  reuse a pre-removal epoch key during that window. This does **not** leak
  plaintext (`isEncrypted()` still forces encryption), it's a narrower
  key-freshness issue; tracked as a follow-up.
- The specific test image that was confirmed to leak in the clear during
  triage cannot be un-published from IPFS/its pinning peers — noted for the
  record, no user data was involved.

## [0.64.1] - 2026-08-01

### Fixed

- **DM attachment picker intermittently did nothing — no error, just silence.**
  The modern-style DM composer's attach button built a file input via
  `document.createElement('input')`, called `.click()` on it, and never
  appended it to the DOM. Nothing kept that detached element referenced once
  the click handler returned, so between the synchronous `.click()` and the
  async native file dialog resolving, the element could get garbage-collected
  before `onchange` ever fired — the attach handler was simply never called,
  with nothing to catch or report. The channel composer never had this bug
  because it already used a persistent, DOM-mounted input. Replaced with the
  same pattern: a real `<input type="file" style="display:none">` in the
  JSX tree, clicked via a ref.

## [0.64.0] - 2026-07-29

### Added

- **Image lightbox with zoom, pan, and download.** Tapping an image in a
  message, news post, or comment previously either did nothing or opened the
  raw CID URL in a new browser tab. New `ImageLightbox` component
  (`src/components/ImageLightbox.tsx`), mounted globally, replaces both:
  mouse wheel / pinch (2-pointer) zoom anchored to the cursor/pinch midpoint,
  drag-to-pan once zoomed, double-click to toggle zoom, Escape/click-outside
  to close, and a download button that re-fetches the image as a blob so the
  saved file gets its real filename instead of the CID. Wired into
  `FormattedText` (plaintext attachments — channels, DMs, news, comments)
  and `EncryptedAttachments` (P5 encrypted media).

## [0.63.1] - 2026-07-29

### Fixed

- **Cross-node encrypted media 404s permanently.** A freshly-uploaded CID can
  404 for a few seconds on a receiving client talking to a different node,
  while it propagates over IPFS bitswap. `decryptedMediaUrl` (`src/lib/mediaCrypto.ts`)
  now retries a 404 or network error on a flat 3s poll for up to 45s (mirrors
  the existing channel-key-arrival poll in `ChatView`) before falling back to
  the "🔒 encrypted attachment" state — previously it failed permanently on
  the first attempt. Non-transient error statuses still fail immediately.
- **Web composer showed no attachment preview in modern style.** The classic
  `.chat-media-bar` (which hosts `MediaUpload`'s preview) is CSS-hidden in
  modern style, and unlike desktop, web never had a substitute — picking a
  file or pasting an image gave no visible feedback even though the upload
  succeeded. Added the same `.modern-attachments-preview` chip strip desktop
  already has, to both `ChatView.tsx` and `DmConversationView.tsx`.

## [0.63.0] - 2026-07-27

### Added

- **Delete a DM conversation.** Right-click a conversation in the DM list for
  a new "Delete conversation" option, alongside the existing "mark as read".
  This is a per-user "hide from my list" action, not a destructive delete —
  DMs are two-wallet, so the other party's copy is untouched. A hidden
  conversation reappears automatically if the peer sends a new message
  afterward. New `src/lib/dm-hide.ts`: a synced `{peerAddress: hiddenAtMs}`
  map, riding the existing encrypted `SettingsSync` blob (same mechanism
  already syncing theme/language/channel groups) — no new server endpoint or
  SDK method, and no protocol-level message type, since this needed to be
  per-user local state, not something the other party or the node should see.
  Cross-device merge is a simple per-peer `max()` (hiding is monotonic, so no
  whole-blob last-writer-wins bookkeeping is needed, unlike `channelOrg`).

## [0.62.0] - 2026-07-27

### Added

- **React to channel deletion live.** A deleted private channel used to just sit in the sidebar
  forever — "joined channels" is a client-local list with no server resync, and unlike kick/ban
  there was no WS event for deletion at all. New `channel_deleted` WS handler in `Sidebar.tsx`
  (bundled SDK 0.41.0) drops the channel from the local list and bounces out of its view if
  currently open, mirroring the existing kick/ban handling.

## [0.61.2] - 2026-07-26

### Fixed

- **Private-channel "waiting for the channel key" could stick forever after a cross-node
  join.** The late-key-arrival poll (`ChatView`) gave up after ~60s (20 ticks × 3s) with
  nothing to resume it short of reopening the channel. Live testnet diagnosis (darkw0rld +
  freeweb) showed the real cross-node round trip — joiner's `ChannelJoin` reaching the host,
  the host WS-notifying the mod, the mod's client covering, the key envelope gossiping back
  to the joiner's node over a topic-mesh that may need to graft for the first time — can
  legitimately run past a minute; the node-side federation stack (F1/F-complete) itself was
  confirmed working (identical `CHANNEL_KEYS` storage observed on both nodes). Extended the
  give-up budget to ~5 minutes and, since the client already listens for `channel_members_changed`
  on the open channel, reuse that event to renew the budget — a membership change is exactly
  the signal that a cover may be in flight. No new subsystem; reuses existing signals.

### Security

- **Dependency scan (`npm audit fix`).** Resolved 3 dev/build-tooling advisories (1 critical:
  `seroval` promise-resolver type confusion during deserialization; 1 high: `postcss`
  sourcemap path traversal; 1 low: `@babel/core` arbitrary file read via sourceMappingURL) —
  all transitive build-tooling deps, not shipped in the production bundle. `npm audit` now
  reports 0 vulnerabilities. Re-verified: `tsc --noEmit` clean, production build clean, dev
  dependency pre-bundling (`vite optimize --force`) clean.

## [0.61.1] - 2026-06-15

### Removed

- Dead i18n key `dm_attachments_not_encrypted_yet` from all 7 locale files. The string's
  only callers (the pre-P5 "attachments coming soon" block in `ChatView`/`DmConversationView`)
  were deleted when P5 enabled encrypted attachments everywhere; the orphaned translations
  are now swept. No behavior change.

## [0.61.0] - 2026-06-15

### Added

- **Encrypted media (P5 / protocol §8.x, spec 04 §9).** File attachments now work in
  E2E-encrypted contexts (every DM, private channels, and public *encrypted* channels).
  File bytes are encrypted with a fresh per-file key BEFORE the IPFS upload
  (`encryptFile` → `uploadMedia(cipher, { encrypted: true })`); the per-file key + real
  MIME/filename ride INSIDE the message's sealed content as a `MediaDescriptor`, and only a
  stripped `{ cid, size, mime: application/octet-stream }` reaches the wire. The node never
  sees plaintext bytes, the real type, or the filename.
  - New `src/lib/mediaCrypto.ts`: `uploadEncryptedFile(file)` and a CID-keyed
    `decryptedMediaUrl(descriptor)` with an object-URL cache (revoked on logout / view
    teardown to avoid leaks and redundant refetch/redecrypt).
  - New `src/components/EncryptedAttachments.tsx`: renders the sealed `media[]` descriptors
    by fetching the ciphertext, `decryptMedia`-ing it, and showing a plaintext `blob:` URL
    (image/video/download). Shows a "decrypting…" placeholder while async work runs and a
    "🔒 encrypted attachment" fallback on decrypt failure / missing key.
  - `MediaUpload` gained an `encrypted` prop: in an encrypted context it encrypts-then-uploads
    on pick and shows the composer preview from a LOCAL object URL of the original file (the
    CID is ciphertext), revoking those URLs on removal/unmount/send.
  - Crypto wrappers extended: `buildEncryptedChannelMsg` (new `media` opt) and `buildEncryptedDm`
    (new `media` param) seal descriptors via the SDK; `decryptChannelMessage`/`decryptDmMessage`
    now surface `media` on the `DmDisplay`.
  - i18n: `encrypted_attachment`, `media_decrypting` added to all 7 locales.
  - Requires `@ogmara/sdk` 0.40.0+.

### Removed

- The `dm_attachments_not_encrypted_yet` block that rejected attachments on private channels
  (`ChatView`) and DMs (`DmConversationView`) — attachments are now encrypted there instead of
  refused. (The i18n key is retained but unused.)

## [0.60.0] - 2026-06-14

### Added

- **Encrypted public/ReadPublic channels (P4 / protocol §8.1).** New channels are created
  E2E-encrypted (forced on, no toggle) via `encryptionEnabled: true`; the P2 channel-crypto
  machinery is reused. The encrypt/decrypt decision is now driven by the channel's
  `encryption_enabled` flag (`isEncrypted()`), not `channel_type === private`, so legacy
  plaintext channels stay v1 (dual-read).
  - Permissionless key establishment: in a public encrypted channel **any member** may seed/
    cover the epoch key (`canEstablishKey()`), vs mods-only for private; the rotation floor
    applies to private channels only (public has no removal-rotation — anti-bulk-readout, not
    member-confidential).
  - **Auto-join on open** for encrypted public channels — you must be a member to receive the
    epoch key (permissionless join; private channels still use the invite/join flow).
  - Attachments ride as plaintext metadata in encrypted public channels (media-file encryption
    is P5); they remain blocked in **private** channels (IPFS media would leak to non-members).
  - Requires l2-node 0.79.0+ / `@ogmara/sdk` 0.38.0+.
- **Honest-claims encryption indicator** in the channel header (🔒) — "Encrypted" for private,
  "Encrypted · public by design" for public/ReadPublic (per spec §13: public channels are never
  labelled "private"/"confidential"). New `channel_encrypted_private` / `channel_encrypted_public`
  strings in all 7 locales.

## [0.59.0] - 2026-06-14

### Added

- **E2E key-recovery vault (P3 / protocol §2.5).** DM `conv_key`s and private-channel
  epoch keys now persist to the node sealed under a wallet-derived backup key, so a
  fresh install / new device can restore full encrypted history. New `keyVault.ts`:
  - **Backup:** any newly-cached content key debounces (4 s) a `sealKeyVault` →
    `syncKeyVault` publish (one last-write-wins record per wallet). `dmCrypto` /
    `channelCrypto` notify via a callback registry — no import cycle.
  - **Restore:** a decrypt-miss (key wrapped only to a prior device, or a forward-only
    channel joiner) triggers a **session-once background** vault pull → `openKeyVault`
    → merge into the in-memory caches; the next decrypt retry succeeds.
  - The backup key derives once per session from `signMessage("ogmara-keyvault-v1")`
    (silent for built-in wallets; one popup for Extension/K5), cached in memory with
    concurrent-call dedup so restore + backup share a single popup.
  - `disconnectWallet()` now also clears the DM/channel key caches and the cached vault
    backup key, so a different account on the same device can't read the prior keys.
  - Requires l2-node 0.78.0+ / `@ogmara/sdk` 0.37.0+.

## [0.58.0] - 2026-06-14

### Added

- **P2d private-channel key rotation.** When a member is removed (kick/ban/leave), the
  channel's key is rotated so the removed member can't read FUTURE messages. The node
  publishes a `key_epoch_floor` (raised on each removal); clients re-key to it — wrapping
  a fresh key to the remaining members only — and refuse to send under a below-floor
  (compromised) epoch. Rotation triggers on the membership-change event (any remaining
  member, app-wide) and on opening a channel whose floor is ahead (catch-up when nobody
  was online at removal time). New members get only the current epoch (forward-only
  history). Requires l2-node 0.77.0 + sdk-js 0.36.0.

## [0.57.0] - 2026-06-14

### Fixed

- **Deleting a channel now propagates across nodes.** Via sdk-js 0.35.0,
  `deleteChannel` sends a signed `ChannelDelete` message that the node gossips +
  reconcile-indexes, so a deleted channel no longer resurrects on other nodes (and
  no longer appears in their channel list / search). Requires l2-node 0.76.0. A
  channel deleted earlier via the old local-only path can be cleaned up by deleting
  it again from an updated client.

## [0.56.0] - 2026-06-14

### Fixed

- **Private-channel messages no longer stay stuck on "waiting for the channel key".**
  When a brand-new member joins, an existing member's client wraps the channel key to
  them moments later — but the decrypt effect only re-ran on message-LIST changes, so
  the key arrived without the already-rendered messages picking it up (you had to leave
  and re-open the channel). ChatView now polls every 3s while any message is waiting and
  re-decrypts as soon as the key lands (bounded to ~60s of waiting, cleared on channel
  switch). `fetchChannelKey` caches only successes, so the retry resolves once the
  envelope arrives and is cheap thereafter.

### Changed

- **A brand-new account no longer auto-fills its sidebar with the entire public channel
  catalogue.** First-time init now seeds only the default `ogmara` channel plus any
  private channels the node returned (membership-gated); other public channels are
  discovered and joined explicitly.

## [0.55.0] - 2026-06-14

### Added

- **Live private-channel key delivery + removal handling.** The sidebar now handles the
  `channel_members_changed` WebSocket event (l2-node 0.75.0, sdk-js 0.34.0): when someone
  joins a private channel I'm a member of, my client wraps the channel epoch key to them
  (`coverChannelMembers`) — reliable key delivery that no longer requires me to be
  actively viewing the channel. If I'm kicked/banned, the channel is dropped from my
  sidebar and I'm navigated out of its view. The wrap target list is always re-fetched
  from the node's authoritative member/enc-key list (the event payload is a trigger only),
  so a forged `join` event cannot leak the key to a non-member.

## [0.54.1] - 2026-06-14

### Fixed

- **Re-opening a private-channel invite link now refreshes the federated channel's
  metadata** (logo/display name). `handleJoin` re-federates when the link carries a
  `?node=` host hint, so an already-federated channel that was missing its logo (federated
  before l2-node 0.74.2) picks it up. Requires l2-node 0.74.3.

## [0.54.0] - 2026-06-14

### Changed

- **Cross-node private-channel join now FEDERATES instead of switching nodes.**
  Opening a private-channel invite link on a different node previously offered
  "Switch & join" (switched the whole app to the host node). It now previews the
  channel from the host and, on join, calls `federateChannel` so the member's HOME
  node replicates the channel (subscribes + records membership) — the channel's
  encrypted messages/keys then flow to the home node live and the member stays put
  (requires l2-node 0.74.x). Removed the node-switch + reload + auto-join dance.
  `channel_on_other_node` reworded; new `channel_federate_failed` (all 7 locales).

## [0.53.0] - 2026-06-14
## [0.53.0] - 2026-06-14

### Added

- **Cross-node private-channel invite links.** A private channel lives only on its
  host node, so a recipient on a different node previously hit a dead-end "Channel
  not found → News". Now:
  - The invite link (Channel settings → copy link) for a PRIVATE channel embeds the
    host node (`#/join/{id}?node=<host>`). Public channels omit it (chain-discoverable).
  - The join page reads the hint: if the channel isn't on the current node, it fetches
    a **preview from the host node** (name / description / member count — the node
    serves limited info for private channels) and shows a **"Switch & join"** button
    that switches the app to the host node and auto-completes the join after reload.
  - Falls back to the plain "not found" only when there's no usable host hint.
  New i18n strings (`channel_on_other_node`, `channel_switch_and_join`), all 7 locales.

## [0.52.1] - 2026-06-14

### Fixed

- **Node discovery now consults `/network/presence`**, recovering nodes whose URL
  the raw `/network/nodes` (SC-derived) view leaves null. `getAvailableNodes` fed
  only `discoverAndPingNodes` (raw `/network/nodes`), which DROPS any peer with a
  null `api_endpoint` — so a node that promotes its URL only via off-chain presence
  (or whose on-chain metadata lacks it) never appeared in the picker. Now also feeds
  the presence-joined `client.getKnownNodes()` URLs (spec 5 §1.1) into the ping/merge.
  (Additive + best-effort; the connected node must still have *some* record of the
  peer — a node whose URL hasn't propagated to the connected node at all still needs
  the node-side fix: publish its api_endpoint on-chain or fix outbound gossip.)

## [0.52.0] - 2026-06-14

P2b — **end-to-end-encrypted PRIVATE channels** (web). Private channels now encrypt
message text client-side; public/read-public channels are unaffected.

### Added

- **`channelCrypto.ts`** — channel group-key orchestration: a single random
  `channel_key` per epoch, wrapped per member device (`ChannelKeyEnvelope`, channel
  scope) and fetched author-agnostically (canonical empty author). `ensureChannelKey
  ForSend` establishes epoch 1 with read-back-adopt — but ONLY for creator/mods;
  a regular member gets `'waiting'` until a mod seeds/covers the key (matches the
  node's group-key model, l2-node 0.72.0). `coverChannelMembers` wraps the current
  key to new joiners (throttled, full member pagination). `decryptChannelMessage`
  fetches the channel key by epoch and decrypts (number[]→bytes coercion for the
  server-re-encoded payload).
- **ChatView**: private channels encrypt the text on send (`buildEncryptedChannelMsg`),
  decrypt on render with a 🔒 "waiting for the channel key" / "can't decrypt"
  placeholder (new i18n strings, all 7 locales). Attachments are blocked on private
  channels (encrypted media is a later phase); message editing is disabled on private
  channels (encrypted channel edit is a later phase).

## [0.51.3] - 2026-06-14
## [0.51.3] - 2026-06-14

### Changed

- **Editing/deleting a DM with an unverified wallet now shows a "verify your
  wallet" prompt** instead of silently doing nothing (or failing with a server
  400). The node gates edits/deletes behind on-chain registration
  (`requires_verified_identity`); the actions stay visible on your own messages
  so unverified users discover the feature and are nudged to verify (modal links
  to the wallet page). This corrects 0.51.2, which dropped the client gate and let
  the action hit a raw 400. Reuses the existing `verification_required` copy.

## [0.51.2] - 2026-06-14
## [0.51.2] - 2026-06-14

### Fixed

- **DM edits now reach the recipient and decrypt correctly.** Three fixes behind
  "the edit never arrived / shows can't-decrypt":
  - An edited DM's payload is re-encoded server-side by rmp_serde as msgpack
    arrays (not `bin`), so the client decoded `content`/`nonce`/`conversation_id`
    as `number[]` and the `instanceof Uint8Array` check rejected it → "can't
    decrypt". The decrypt path now coerces these to bytes, so an edited DM
    decrypts exactly like a fresh one.
  - The client refetches the authoritative conversation on a DM `target_msg_id`
    (edit/delete) WS event instead of appending a phantom message — paired with
    l2-node 0.71.0 which actually delivers DM edits/deletes cross-node.
  - An edited bubble re-decrypts when its `last_edited_at` advances (peer edits
    too).
- **Edit/Delete now appear in the DM context menu reliably.** They were gated on
  `isRegistered()`, which the node does NOT require for DM edits (only NewsEdit) —
  so a stale registration-detection (boot race) wrongly showed an empty menu.
- **DM context menu no longer opens partly off-screen** — it re-measures its real
  size on mount and nudges fully into the viewport (the emoji row is wider than
  the pre-clamp estimate).

## [0.51.1] - 2026-06-14
## [0.51.1] - 2026-06-14

### Fixed

- **DM messages now have a right-click / long-press context menu** (parity with
  channel chat), exposing Edit / Delete / quick-react. The 0.51.0 DM-edit feature
  shipped with only hover-reveal buttons, which weren't discoverable — there was
  no way to edit a DM via right-click as in channels. Hover buttons are retained.

## [0.51.0] - 2026-06-14

### Added

- **DM edits are now end-to-end encrypted.** Editing a direct message re-encrypts
  the new text under the conversation's `conv_key` (`buildEncryptedDmEditEnvelope`)
  and sends it via the DM POST path — the node never sees the edited plaintext
  (requires l2-node 0.70.0+). Replaces the old plaintext `editDm` call.
- **"Recipient hasn't enabled encryption" feedback.** When the recipient has no
  registered device encryption keys, the DM send is blocked with a clear message
  (new `dm_recipient_no_encryption` string, all 7 locales) instead of silently
  appearing to send. A transient key-fetch failure is no longer mistaken for a
  keyless recipient (`getConvTargets` lets genuine fetch errors propagate).

### Fixed

- **Edited DMs now re-render in place.** The per-message decrypt effect re-decrypts
  a bubble when its `last_edited_at` advances, so an edit (mine or the peer's)
  shows the new text without a reload; the sender also sees it optimistically.

## [0.50.3] - 2026-06-13

### Fixed

- **Late-joining device gets the key without an app reload.** `coverDevices` was
  once-per-session, so a peer device that registered after a sender established its
  conv_key stayed "🔒 waiting for key" until the sender restarted. It's now
  re-runnable (throttled ~10 s per conversation/epoch) and is triggered on each
  **incoming DM** (`coverPeerDevices`): when a peer is active, the sender re-wraps
  its conv_key to the peer's current devices, so a newly-joined device decrypts
  automatically. (Reduces — but doesn't fully close — the offline case; the durable
  node-side store-and-forward fix is planned separately.)

## [0.50.2] - 2026-06-13

### Fixed

- **New incoming DM conversations now appear in the list immediately.** The DM
  conversation list only refetched on tab-switch / mark-read, so a DM from a
  never-seen peer didn't show until you navigated away and back (the unread badge
  updated, but not the list). Now the list refetches on the live `dm` WS event and
  on each unread poll while the DMs tab is open.

## [0.50.1] - 2026-06-13

### Fixed

- **Send-path fell back to a corrupted epoch.** When a sender couldn't find its own
  conv_key on the node, `ensureConvKeyForSend` established at a hardcoded **epoch 1**,
  which re-collided with a polluted epoch 1 and (via read-back) adopted a stale key →
  recipients got "can't decrypt". It now establishes at a **fresh epoch**
  `max(myLatest, peerLatest) + 1`, so a new key never re-collides with an existing one.

## [0.50.0] - 2026-06-13

### Fixed

- **DM "can't decrypt" / "invalid tag" — conv_key divergence.** Root cause: the node
  keys `channel_keys` envelopes by `(author, target-device, epoch)` first-write-wins
  and the publish endpoint returns 200 even when a write is silently dropped. A
  sender who re-established its epoch key (e.g. across the device-id churn) used a
  *locally-generated* key the node never stored → it encrypted under a key recipients
  (and itself on reload) couldn't fetch → AEAD `invalid tag`. `establishMyKey` now
  does a **FWW read-back**: after publishing it re-fetches its own key and **adopts
  whatever the node serves**, so it always encrypts with the key everyone will fetch.

### Added

- **`reKeyConversation(recipient)` / `window.__ogmaraE2EReKey('<peer>')`** — a clean
  **epoch bump**: establishes a fresh `conv_key` at `max(myLatest,peerLatest)+1`,
  where no envelopes exist yet so one establish wins FWW on *every* device → a single
  consistent key. Escapes a conversation whose earlier epoch was corrupted by repeated
  establishes (different keys per device). Both participants re-key once; old-epoch
  messages remain unreadable (expected — those keys are lost).

## [0.49.1] - 2026-06-13

### Added

- **Persistent E2E trace recorder** (`lib/e2eDebug.ts`) — an always-on in-memory
  ring buffer of every DM-encryption step, immune to console flooding (e.g. the
  Klever extension's chatter). Console helpers: `__ogmaraE2ETraceSave()` (downloads
  the full ordered trace as JSON), `__ogmaraE2ETrace()` (console.table),
  `__ogmaraE2ETraceClear()`. The `ogmara.e2eDebug` flag now only controls live
  console mirroring; recording is unconditional.
- **`__ogmaraE2E(peer)` now probes stored messages** — per recent message it
  reports `payloadType`/`byteLen`/decoded shape (`contentType`/`hasNonce`/
  `hasConvId`/`keyEpoch`) and the real `decryptResult`.
- **Traced the decode/shape path** in `decryptDmMessage` (toBytes/msgpack/
  content-nonce/conversation_id) — previously a "can't decrypt" that bailed before
  any key fetch produced NO logs; now every bail-out is recorded.

## [0.49.0] - 2026-06-13

### Added

- **E2E self-check console diagnostic** — `await window.__ogmaraE2E('klv1…peer')`
  prints a clear verdict per client (my device_id, local enc_pub, registry match,
  peer devices, and whether my/peer conv-key fetch is OK / MISSING→"waiting" /
  CORRUPT→"can't decrypt"). Plus opt-in `[e2e]` lifecycle logging
  (`localStorage['ogmara.e2eDebug']='1'`). Turns DM-encryption debugging from
  node-dump guesswork into one command.

### Fixed / Changed

- **Registry-verified enc-key binding** — `ensureDeviceEncBinding` now checks the
  node's `getEncKeys(self)` and re-publishes if the registry's enc_pub for my
  device_id ≠ my local enc_pub, instead of trusting only the local marker. Fixes
  the "can't decrypt" enc_pub divergence that the marker couldn't detect.
- **429-resilient E2E publishes/fetches** — binding/revoke/key-envelope publishes
  and key fetches retry with backoff on rate-limit, so a transient 429 no longer
  leaves the key directory half-healed.
- **Rewrap-on-send for late devices** — on send, the conv_key is wrapped to any
  participant device that registered after first establishment (closes the
  "device joined mid-conversation → waits for key forever" gap).
- No hardcoded node URL (via sdk-js 0.30.0) — discovery is SC + gossip driven.

## [0.48.2] - 2026-06-13

### Fixed

- **Dev server broken by the 0.48.1 esbuild pin.** Forcing `esbuild 0.28.1` under
  Vite 6 made `vite dev`'s dependency pre-bundle fail ("Transforming destructuring
  to the configured target environment is not supported yet") because esbuild 0.28
  changed syntax-lowering and Vite 6's dev target tripped it. Bumped Vite to `^7.3.2`
  (which natively uses the patched esbuild 0.28.1 and handles it correctly); the
  esbuild override is retained so the whole tree — incl. the linked SDK's `tsup` —
  stays on the patched build. `build.target` is unchanged (`esnext`), so the shipped
  bundle's browser support is identical. `npm audit` stays at 0; dev pre-bundle +
  production build both verified.

## [0.48.1] - 2026-06-13

### Security

- Cleared all `npm audit` findings (build toolchain only — esbuild/vite are
  build-time, not in the shipped bundle): pinned `esbuild >=0.28.1` via `overrides`
  (GHSA-gv7w-rqvm-qjhr, affected range ends at 0.28.0). `npm audit` now reports 0
  vulnerabilities; web + bundled SDK build verified on the patched esbuild.

## [0.48.0] - 2026-06-13

### Added

- **E2E direct messages for built-in (raw-key) wallets.** Built-in wallets no
  longer need the Klever Extension's delegated device key to send/read encrypted
  DMs. They now mint a stable random per-install `device_id` (`lib/deviceEnc.ts`,
  `getOrCreateDeviceId`, persisted in settings) and publish their X25519 enc-key
  binding on connect, generate, and session restore — mirroring the desktop model.
  Fixes **"device not ready for encrypted DMs"** on the raw-key login path.

### Fixed

- **"Can't decrypt" from a stale device key.** The node keys the enc-key directory
  by `enc_pub` but wraps DM keys by `device_id` (first-write-wins), so a regenerated
  enc key left a stale `enc_pub` active → two keys for one device → colliding key
  envelopes where the wrong wrapping could win. `ensureDeviceEncBinding` now revokes
  (0x37) superseded `enc_pub`s for the device when the key changes, and
  `establishMyKey` wraps to only the newest `enc_pub` per `(target, device_id)`. The
  binding marker is bumped to `v2:` so existing installs self-heal once on next login.
- **DMs appearing empty on reload.** The conversation message fetch now re-keys on
  auth readiness — previously it fired before the signer was attached on a cold
  reload, the authenticated fetch 401'd, and it didn't refetch until the 8 s poll.
- **DM view opening scrolled to the oldest message.** The auto-scroll trackers are
  now reset per conversation, so opening/switching a DM lands on the newest message.
- Undecrypted DM bubbles show `…` while decryption resolves instead of rendering blank.

## [0.47.4] - 2026-06-12

### Fixed

- **Cross-node DMs decrypting as "can't decrypt".** Moved to **per-sender keys**
  (`lib/dmCrypto.ts`): each participant has their own `conv_key`; a message is
  decrypted by fetching its author's key (`getKeyEnvelope(..., author=msg.author)`),
  cached by `(conversation, epoch, author)`. Fixes the split-brain where both sides
  generated their own epoch-1 key and neither could read the other. Needs l2-node
  0.65.0 + sdk-js 0.29.0. Removed the temporary `[dm-e2e]` diagnostic logging.

## [0.47.2] - 2026-06-11

### Changed

- DM conversation list shows **"🔒 Encrypted message"** for encrypted conversations
  instead of a blank/`...` preview. (The garbled-ciphertext preview itself is
  fixed node-side in l2-node 0.64.1 — `last_message_preview` is a node field rendered
  identically by both clients; this is the client-side label for the now-empty
  encrypted preview.)

## [0.47.1] - 2026-06-11

### Fixed

- **Identity UI intermittently showing "unlinked" (no verify-tick / username / DMs)
  after a load.** Identity-dependent loads ran before node selection
  (`bootstrapNodeSelection`) had landed a node, then **latched the empty result**:
  - `checkRegistrationStatus` set `isRegistered=false` on any failure (incl. node
    not ready) — now waits for a node, retries transient failures, and only records
    a value from a real response (never latches false on a blip).
  - `resolveProfile` cached an empty profile (30s TTL) on failure — now waits for a
    node and does **not** poison the cache when no node was reachable (only caches a
    genuine not-found), so the name/avatar appear as soon as the node is up.
  - DM conversation list + thread fetchers now await a node before fetching.
  - New `awaitNodeUrl()` gate in `api.ts`.
  Desktop was unaffected (built-in-wallet boot doesn't hit this race). Note: a
  service-worker stale-cache after a deploy is separate — hard-refresh (or bump the
  SW) after deploying.

## [0.47.0] - 2026-06-11

E2E encryption P1 — encrypted Direct Messages (text).

### Added

- **`lib/dmCrypto.ts`** — DM conv_key lifecycle: establish on first send (wrap to
  every device of both participants via `ChannelKeyEnvelope` 0x61, `peer` always the
  recipient), fetch+unwrap on demand, in-memory cache, encrypt/decrypt.
- DM send now **encrypts text** (`buildEncryptedDm`); messages decrypt on render via
  the SDK crypto core. "🔒 waiting for key…" / "🔒 can't decrypt" bubble states
  (i18n in all 7 locales). Multi-device: keys wrapped to every bound device.

### Changed

- DM attachments are **blocked** (with a clear message) until encrypted media ships
  (P5/D6) — sending one would have downgraded the whole message, text body included,
  to plaintext (audit 2026-06-11 Sec-W1). Legacy/MVP plaintext DMs (`key_epoch 0`)
  render via a plaintext path; encrypted DMs (`epoch ≥ 1`) decrypt.

### Notes

- conv_keys are cached in-memory (per session); cross-device/restart recovery is P3
  (wallet key vault). DM edit/delete content E2E is a P1 follow-up.

## [0.46.0] - 2026-06-11

### Changed

- **Block-explorer links now point to the Ogmara explorer (kleverchain.org)**
  instead of Kleverscan. Tip-sent transaction links in NewsView and
  NewsDetailView now resolve through the new explorer. Links are built with a
  small `klever-explorer-links` helper (`ex.tx()` / `ex.wallet()` /
  `ex.asset()`) so URL shapes live in one place. The Ogmara explorer
  auto-detects mainnet vs. testnet (falling back to testnet when a hash isn't
  found on mainnet), so the per-network `testnet.kleverscan.org` switch — and
  the `getExplorerUrl()` helper — are gone; a single base URL covers all
  networks.

## [0.45.6] - 2026-06-11

### Fixed

- **Channel logos / avatars / media re-downloaded on every page reload (flicker).**
  The service worker bypassed *all* cross-origin requests, so node media (served
  from a different origin than the web app) was never cached app-side — and a
  cross-origin `<img>` isn't reliably held by the browser HTTP cache even with
  `Cache-Control: immutable`. The SW now caches `/api/v1/media/<cid>` **cache-first**
  in a dedicated, durable `MEDIA_CACHE` (CID content is immutable, so it's safe to
  keep forever). Media now paints from the SW cache on reload — no network, no
  flicker. Range requests (e.g. video seeking) and partial responses are never
  cached; the cache is capped (200 entries) and preserved across app-shell updates.
  Pairs with the node-side fix (l2-node 0.63.4, dropped the cache-defeating
  `Vary: Range`).

## [0.45.5] - 2026-06-11

### Fixed

- **Channel logos no longer flicker on refresh.** Logo bytes were already
  browser-cached (the node serves media `immutable`), but the sidebar's
  channel-list resource started empty on every load and re-fetched, so the
  sidebar rendered blank → then the cached logos popped in once the list
  resolved. The channel list is now seeded from a per-node localStorage cache
  and rendered immediately on boot (logos paint from cache, no flicker); the
  live fetch reconciles in the background. The joined-channel sync runs only
  against the live list (never the seeded cache), so a stale cache can't re-pin
  a private channel the user has left.

## [0.45.4] - 2026-06-11

### Fixed

- **CSP no longer blocks the service-worker registration script.** The B4.6/W3
  `script-src 'self'` policy blocked the inline SW-(un)register script in
  `index.html` (`Executing inline script violates ... 'script-src 'self''`), so
  the service worker couldn't be managed on production. Allowed exactly that one
  static script via its SHA-256 hash (`'sha256-TIbeecLDQA1P6N7GWFGQ98O+4HyieI3SeHiouGv9e2Y='`)
  — no `'unsafe-inline'`, no other inline scripts permitted. Hash verified
  against the built artifact. (Note: the SW bypasses cross-origin node API
  calls, so this is not the cause of the device-link 401 — that's tracked
  separately.)

## [0.45.3] - 2026-06-11

### Fixed

- **Single-flight dedup for node-API GETs (client-side DoS guard).** A reactive
  refetch loop (an effect re-firing faster than its fetch resolves, a remount
  storm, or — as seen on first wallet-connect — a device-link 401 churning auth
  state) could launch hundreds of identical `GET /api/v1/...` requests, exhausting
  the browser's socket pool (`ERR_INSUFFICIENT_RESOURCES`) and bursting the node.
  Concurrent identical GETs to the node API are now collapsed into one upstream
  request (each caller gets an independent `Response.clone()`); mutations
  (POST/PUT/DELETE) and body-bearing requests are never deduped. Post-build
  code+security audit: clean.

## [0.45.2] - 2026-06-09

### Fixed

- **ChatView role-fetch loop (client-side DoS).** The per-channel role
  `createEffect` fetched `/channels/{id}/members?limit=200` on a cache miss but
  only populated the cache after the async resolved — so when the effect re-fired
  faster than the fetch completed, every re-fire missed and launched another
  request, flooding the node until the browser ran out of sockets
  (`ERR_INSUFFICIENT_RESOURCES`). Added an in-flight guard (at most one fetch per
  channel+wallet); the first success caches the role and stops the churn.

### Changed

- **Remember reachable nodes** (`getAvailableNodes`): peers the client actually
  reached are persisted to `knownNodes` (capped at 50, FIFO; unreachable nodes
  excluded), so the node picker is never empty on a later open even if live
  discovery transiently fails. Adopts sdk-js >=0.26.1.

## [0.45.1] - 2026-06-08

Cleanup (audit 2026-06-07 fix-plan Batch 5).

### Fixed

- Added 3 missing i18n keys (`channel_private_invite_link`, `channel_not_found`,
  `channel_not_found_desc`) to all 7 locales (were English-only → rendered as raw
  keys elsewhere; non-English copies are placeholders pending translation).

### Removed

- Dead app-internal exports (8) removed; documented the intentional
  `design-styles.css` border-radius override exception.

## [0.45.0] - 2026-06-08

Correctness + CSP (audit 2026-06-07 fix-plan Batch 4). Adopts sdk-js ≥0.26.0.

### Security

- **Content-Security-Policy added (B4.6/W3).** `index.html` now sets a CSP:
  `script-src 'self'` (XSS defense), `connect/img/media` over `https:`/`wss:`
  only (no plaintext), `object-src 'none'`.
- Inherits the sdk-js `validateNodeUrl` SSRF hardening + https-required node URLs.

### Fixed

- **TypeScript now clean + enforced (B4.1).** Resolved all 30 tsc errors (SDK
  type alignment + app fixes: ChatView WS-envelope handling, the `addModerator`
  missing-permissions bug, `import.meta.env` via `vite-env.d.ts`, BufferSource
  casts, base64-payload decode). `build` now runs `tsc --noEmit` before `vite
  build`, so type errors fail CI.

## [0.44.0] - 2026-06-08

### Security

- **Host-bound auth (audit 2026-06-07, fix-plan B1.3/B1.2).** Adopted sdk-js
  ≥0.25.0. The DevTools device-repair helper (`window.__ogmaraRepair`) now signs
  the new node-bound auth format (fetches `node_id`/`network` from `/health`,
  adds a single-use nonce). Push-gateway registration/unregistration now use
  `signPushClaim` (gateway-host + nonce bound) instead of the old node-auth
  header, matching push-gateway ≥0.5.0. **Requires l2-node ≥0.61.0 and
  push-gateway ≥0.5.0.**

## [0.43.0] - 2026-06-07

### Added

- **"No node connected" landing page.** When the app can't reach or discover an L2
  node (e.g. a fresh visit on mainnet, which currently has no registered nodes), it
  shows a clean, branded screen — a "connecting…" state while discovery runs, then
  an informative page with a manual node-connect field, a retry button, and an
  automatic exponential-backoff retry that self-heals once a node comes online
  (spec 05-clients §1.1) — instead of an empty feed with a raw `Unexpected token
  '<' … not valid JSON` error. The app body is gated on a connected node, so no
  data view mounts (and no misleading fetch error fires) until one is reachable.
  Localized in all 7 languages. The manual-connect field persists the validator's
  canonical origin (strips credentials/path/query).

## [0.42.5] - 2026-06-07

### Added

- **Right-click "mark as read" on DM conversations** in the sidebar — mirrors the
  channel context menu. Optimistically clears that conversation's unread badge.

### Fixed

- **Auto-mark-read when you reach the latest message**, for both channel chats and
  DMs. Previously a conversation was only marked read on open / on every WS message
  (with no scroll awareness), so scrolling down to catch up never cleared it. Now
  reaching the bottom marks it read (once per scroll-to-bottom). The active DM
  conversation also no longer shows its own unread badge while you're viewing it.

## [0.42.4] - 2026-06-07

### Fixed

- **DMs now appear without reopening the conversation.** The open conversation only
  fetched once (on open) — a DM arriving while you viewed it only showed after
  leaving and returning. It now polls the recipient's own authenticated endpoint
  every 8s (the node can't push DM bodies over the shared WS broadcast — that would
  leak plaintext to every client). The dedup now drops a sent message's optimistic
  `local-` copy once the real one arrives, so polling no longer duplicates sends.
- **DM conversation list** refreshes (polls every 12s) so new conversations and
  updated previews/unread appear without a reload.
- **Unread badge** poll sped up 30s → 12s so DM counts update and clear promptly.

## [0.42.3] - 2026-06-07

### Fixed

- **Reverted the 0.42.2 DM poll** — it caused sent messages to duplicate (optimistic
  `local-` copy + polled real copy weren't deduped). Reverting restores correct
  display; cross-node DM delivery is being fixed node-side instead.
- **DM conversation isolation.** Clear per-conversation local message state when the
  peer changes (the view is reused across DM routes), and the real-time WS handler
  now only adds messages from the current peer (was also matching your own sends to
  *other* peers) — fixes your sent messages leaking into other conversations.

## [0.42.2] - 2026-06-07

### Fixed

- **Cross-node DMs now appear in the open conversation.** The DM view had no polling
  fallback (unlike channels), and the node deliberately broadcasts only a DM
  *notification* (the unread badge) over WS — never the message content (that would
  leak DM plaintext to every connected client). So a received DM updated the sidebar
  count but the open conversation didn't fetch it. The DM view now polls the
  recipient's own authenticated DM endpoint every 10s (mirrors the channel view).

## [0.42.1] - 2026-06-07

### Fixed

- **Edit/delete/react blocked on unconfirmed messages (data loss).** A message
  still showing its optimistic `local-<ts>` placeholder id (real `msg_id` not yet
  echoed back) could be edited — which hex-decoded `"local-…"` → "Invalid hex
  string", and the failed edit could then drop the message from the view entirely.
  Edit/delete/react are now disabled until a message confirms (`canEdit`/`canDelete`
  + guards in `startEdit`/`handleDelete`/`handleReact`).

## [0.42.0] - 2026-06-07

### Added

- **Device encryption key (E2E P0, protocol §2.4).** On wallet connect the app mints
  a per-device X25519 encryption keypair (IndexedDB, alongside the device signing
  key) and publishes a wallet-authored `DeviceEncBinding` to the node, so other
  users can wrap message keys to this device. `device_id` is the delegated device
  signing key; the external wallet (Extension/K5) signs the binding claim. Idempotent
  (cached `encKeyBound` marker), best-effort (retries next connect).

### Fixed

- **K5 wallet signatures now accepted.** Device registration and legacy-device repair
  validated the `signMessage` return with `/^[0-9a-fA-F]{128}$/`, which **rejected
  K5's base64-of-hex encoding** — silently falling back to device-signed claims.
  Both paths now use the SDK's `normalizeWalletSig` (handles Extension hex, K5
  base64-of-hex, and raw bytes), so K5 wallet-authorized flows work.

### Notes

- The enc private key is stored raw in IndexedDB (no web keyring); it is not yet used
  to decrypt anything (message encryption is P1). Folding it into the
  wallet-encrypted key vault is a P3 (§2.5) follow-up.

## [0.41.0] - 2026-06-07

Sidebar channel organization — group, reorder, and tidy the channel list.
Channels were previously shown in raw API order with no way to organize them.

### Added

- **User-created channel groups** in the sidebar (both Classic and Modern
  styles). Create a group via the 🗂 button next to the channel list, rename it
  inline, collapse/expand it, and delete it (its channels fall back to the
  ungrouped list — never lost). Collapsed groups show an aggregate unread badge.
- **Alphabetical-by-default ordering.** Channels with no custom placement sort
  A–Z (`display_name` then `slug`); the default `ogmara` channel is always
  pinned first. A "Sort A→Z" reset clears manual ordering while keeping groups.
- **Drag-and-drop reordering** of channels within and across groups, powered by
  `@thisbeyond/solid-dnd` (pointer + touch sensors). A keyboard/touch-friendly
  "Move to group" submenu in the channel right-click menu is provided as a
  non-drag alternative, plus "Move up/down" for groups.
- **Cross-device sync of the organization.** Groups, group order, channel→group
  assignment, and custom ordering ride along in the existing encrypted
  `SettingsSync` blob (E2E-encrypted; the node never sees plaintext). Edits
  auto-upload (debounced) and the organization auto-downloads on login, resolved
  last-writer-wins by an `updatedAt` stamp. A channel grouped on one device
  auto-joins (becomes visible) on the others.
- New `sidebar_*` i18n strings across all 7 locales (en, de, es, pt, ja, zh, ru).

### Changed

- Per-device view-state (which group is collapsed, the last-open channel) stays
  local and is **not** synced, by design.
- Joined-channel tracking extracted from `Sidebar.tsx` into `lib/joined-channels.ts`
  so library code can auto-join without importing a UI component.

## [0.40.2] - 2026-06-06

### Fixed

- **Chat no longer jumps/scrolls up when a reaction (or edit/delete) arrives.**
  0.40.1 handled live reactions via a full message-list refetch, which rebuilt
  every row and lost the scroll position (most visible when scrolled up reading
  history). Reactions/edits/deletes are now applied **in place** to the target
  message (copied out of the channel resource into `localMessages` if needed) —
  no refetch, no re-render, scroll stays put. Own reactions are skipped on the
  WS echo (already counted optimistically) to avoid double-counting. (Replaces
  the 0.40.1 refetch + resource-overlay approach.)

## [0.40.1] - 2026-06-06

### Fixed

- **Reactions from other users now appear live** (previously only after leaving
  and re-entering the channel). 0.40.0 refetched on a reaction event, but the
  authoritative resource was hidden by the localMessages-first dedup: a message
  received via WS sits in `localMessages` with no reactions and wins the dedup,
  so the refetched reaction count never showed. `allMessages` now overlays the
  resource's `reactions` onto the localMessages copy when present — and because
  the node omits the `reactions` field when empty, this never clobbers an
  optimistic own-reaction before the refetch catches up.

## [0.40.0] - 2026-06-06

### Added

- **Reactions, edits, and deletes now update live** (paired with l2-node
  0.57.0's broadcast). A `ChatReaction` WS event triggers a debounced refetch
  for authoritative reaction counts; edits/deletes apply client-side and also
  schedule the same refetch as a backstop — so an in-place update to a message
  loaded from the channel resource (not just `localMessages`) is reflected too,
  without a manual reload.

## [0.39.2] - 2026-06-06

### Fixed

- **No more duplicated message after posting.** The optimistic-message dedup
  only matched the real message when it came from the channel's REST resource —
  but the real message can arrive via the live WS event or the 15s poll (into
  `localMessages`) first, leaving the optimistic copy until a full reload. The
  filter now also matches real (non-optimistic) messages already in
  `localMessages`, so the optimistic copy is removed as soon as the real one
  lands by any path. (Pairs with l2-node 0.56.0's real-time WS chat delivery,
  which also makes cross-node messages appear live instead of on reload.)

## [0.39.1] - 2026-06-06

### Fixed

- **Creating a channel now works in the browser** (it was the last flow still
  calling Klever's RPC directly — CORS-blocked). `getChannelIdFromTx` no longer
  polls the Klever TX status or `getChannelBySlug` SC view; it polls the
  connected node's new `GET /api/v1/channels/by-slug/:slug` instead. The node's
  chain scanner records the channel once it sees the on-chain creation, so a
  successful lookup both confirms the TX and yields the SC-assigned
  `channel_id`. (Requires l2-node 0.55.0 + sdk 0.23.0.)

## [0.39.0] - 2026-06-06

### Changed

- **Extension / K5 device keys now live in their OWN vault slot
  (`KEY_DEVICE_PRIVATE`), fully separate from a built-in wallet
  (`KEY_PRIVATE`).** Previously both shared one slot, so switching wallets in
  the same browser risked overwriting a built-in wallet when regenerating the
  device key — the 0.38.3 fix could only guard against this with a fragile
  `walletSource` check (which failed closed and left the device-link banner
  stuck). Now the device key has a dedicated slot the device flow can freely
  (re)generate; **no device-flow code path ever writes or clears `KEY_PRIVATE`**,
  so a built-in wallet can never be destroyed, and the guard is gone. Switching
  wallets reliably mints a fresh device key and clears the banner.
- Existing extension users are migrated transparently: a legacy device key in
  the shared slot is copied (never moved/cleared) into the device slot on next
  load, so no re-registration is needed.

### Fixed

- Real-time DMs and the signer re-attach on node-switch/boot now use the active
  signer for extension/K5 users (they previously read the old shared slot, which
  is empty in the new layout). Audit-found regressions fixed before release.

## [0.38.3] - 2026-06-06

### Fixed

- **Switching wallets in the same browser no longer leaves the "device not
  linked" banner stuck.** The browser holds a single device key; when you
  connected a new wallet, the node refused to reassign that key from the
  previous wallet (cross-wallet hijack defense → 409). `connectKleverExtension`
  now detects the 409 and **mints a fresh device key for the new wallet**, then
  retries registration. Device keys are ephemeral and per-wallet, so each
  wallet gets its own.
- **Vault safety:** the fresh-key path is **fail-closed** — it only regenerates
  when the vault provably holds an ephemeral device key (`walletSource` is
  `klever-extension` or `k5-delegation`), never when it could hold a built-in
  wallet (`builtin`/unset), so it can never overwrite a user's stored wallet.

## [0.38.2] - 2026-06-06

### Fixed

- **Node discovery no longer hammers Klever's RPC from the browser
  (CORS-blocked + 429 spam).** `getAvailableNodes` was calling the Klever SC
  RPC directly (`node.{network}.klever.org/vm/query`), which the browser blocks
  (no `Access-Control-Allow-Origin`) and Klever rate-limits — flooding the
  console and breaking the picker. Discovery now comes entirely from the
  **connected node's `/api/v1/network/nodes`** (`discoverAndPingNodes`), which
  the node derives from the SC registry server-side. For **cold boot** (no node
  saved yet) the app seeds from a **same-origin `/nodes.json`** the website
  serves — so there's no hardcoded node domain in the app and the browser never
  touches Klever's RPC. (Desktop is unaffected — Tauri bypasses CORS and keeps
  direct SC discovery.)

## [0.38.1] - 2026-06-05

### Fixed

- **Device-mapping banner no longer false-fires on reload and is dismissible.**
  On a cold reload the Klever extension isn't initialized yet, so the
  speculative device re-registration was raising the "device not linked"
  banner even when the node already had the mapping (now propagated via the
  node's delegation gossip, l2-node 0.49.0+). `verifyDeviceMapping` — which
  actually asks the node whether the mapping is live — is now the SOLE
  authority for the banner, and the banner has a ✕ to dismiss it (re-shown only
  on a genuinely new failure). Builds against @ogmara/sdk 0.22.0, whose
  `registerDevice` now co-signs the device claim so the node can gossip a free,
  unforgeable delegation that follows the user to any node.

## [0.38.0] - 2026-06-04

### Added

- **Own-avatar local cache** (`lib/ownAvatar.ts`): the user's own avatar is
  cached as a data URL in localStorage (populated on profile-load and on
  upload, cleared on disconnect) so it renders on ANY node — including ones
  with no IPFS backend or that haven't synced this user's media. The
  burger menu now shows the avatar (was initials-only), and the prominent
  own-avatar spots (toolbar, profile, news posts, chat messages) resolve
  through a cache-aware `avatarUrl()`.
- **News image placeholders**: news post + comment attachment images now use
  the shared `MediaImage` component, so an image that can't be fetched (e.g.
  hosted on a node without IPFS) shows the "Image hosted on another node —
  switch nodes to view" placeholder instead of a broken icon. Chat already
  had this; both now share one component (placeholder CSS in `global.css`).

### Fixed

- Profile-page avatar was broken even on the node that hosts it — it built a
  **relative** `/api/v1/media/<cid>` URL (resolves against the page origin,
  not the node) while every other avatar used `getClient().getMediaUrl()`.
  Now uses the node-based URL like the rest.

## [0.37.3] - 2026-06-04

### Changed

- Build: split third-party code into `solid` / `sdk` / `vendor` chunks via
  Rollup `manualChunks` (grouped by change-cadence). Same total size
  (~643 kB), but editing app code no longer busts the vendor cache, and the
  >500 kB chunk-size warning is gone (largest chunk now ~484 kB).

## [0.37.2] - 2026-06-04

### Fixed

- **App failed to start** (`Uncaught ReferenceError: Cannot access 'KX'
  before initialization`) — a temporal dead-zone crash introduced in
  0.37.1. The new `activeNodeUrl` signal initialized via
  `getCurrentNodeUrl()` at module-eval, which reaches the `STALE_NODE_URLS`
  const + `resolveNodeUrl()` declared lower in the file — reading a `const`
  before its declaration runs throws. The signal now initializes inline
  (saved node, dev-proxy origin on localhost, else '') without calling into
  the later functions.

## [0.37.1] - 2026-06-04

### Fixed

- Node-picker current-node label was blank on a fresh load (only the ▾
  toggle showed) until the user manually selected a node. Regression from
  0.37.0 dropping the `DEFAULT_NODE_URL` fallback to `''`: the picker read
  the current URL into a signal once at mount — before
  `bootstrapNodeSelection()` silently landed a node (no reload) — and that
  signal wasn't reactive to the switch. The active node URL is now a
  reactive signal (`activeNodeUrl`) updated by `switchNodeSilent`, so the
  label appears the moment bootstrap (or any silent switch) settles.

## [0.37.0] - 2026-06-04

Ports the desktop 1.24–1.25 fixes to the web app. Requires
@ogmara/sdk 0.21.0+ and l2-node 0.48.7+. Web keeps its stricter SSRF
posture throughout (no `allowPrivateHosts` — the browser must never
probe private space).

### Added

- On-chain node discovery: the picker and cold-load bootstrap now source
  nodes from the Klever KApp registry (`discoverNodesViaSc`, current
  network) ∪ the user's `knownNodes`, with a 7-day anchor-staleness
  filter. New `kleverNetwork` setting persists the last-known network so
  cold-load discovery targets the right registry; `getKleverNetwork()`
  added.
- Media-capability awareness: reads the node's `media_uploads` health
  flag (`lib/media.ts`); the attach button is disabled with an
  explanatory tooltip when the node can't host files, and inline images
  that fail to load render a "hosted on another node" placeholder.

### Changed

- **Dropped the hardcoded `DEFAULT_NODE_URL` seed (`node.ogmara.org`).**
  Dead, yet always injected into the picker as a permanent-∞ row and
  used as the fallback. `getClient`/`getCurrentNodeUrl` now resolve to
  the dev-proxy origin on localhost else `''` (until discovery / a saved
  node lands one). The deprecated seed is purged from `knownNodes` at
  boot, and the picker's ✕ no longer exempts it — any stale known node
  is removable.

### Fixed

- **"Signer required" after a node switch** — `getClient()` now
  re-attaches the vault signer on every (re)creation (works for builtin,
  extension, and K5 signers), so a `resetClient()` no longer drops it.
- **Manual node switch didn't stick** — a user switch is recorded as a
  one-shot explicit choice honored across the reload, instead of
  bootstrap re-running best-ping and bouncing the user elsewhere.
- **Real-time died after a silent switch** — `switchNodeSilent` now
  reconnects the WebSocket (gated on an already-live socket) instead of
  only closing it. `validateNodeUrl` now runs at that single chokepoint.
- **Node-picker ping label overlapped the ✕** — the row is CSS Grid with
  explicit `[pin][url][ping][✕]` tracks; the URL truncates with an
  ellipsis.
- **Missing i18n keys rendered as raw key names** (e.g.
  `node_default_pinned`). Added the 5 `node_*` + 3 `media_*` keys to all
  7 locales.

## [0.36.0] - 2026-06-01

Default-node pinning + best-ping bootstrap (spec 5 §1.1 / spec 13
§10.8). Lands alongside l2-node v0.48.0 + sdk-js v0.19.0 + website
v0.9.0 — completes Phase 4 of the presence-gossip rollout for the
web client.

### Added

- **`defaultNodeUrl` setting** — user-pinned "always connect here
  first" node URL. Set via the ★ toggle in the node picker. When
  set, the boot sequence tries this URL first; otherwise it picks
  the lowest-ping candidate. Useful for private channels hosted
  natively at a specific node — pinning guarantees the client
  always lands there.
- **`bootstrapNodeSelection()`** runs once at app boot before any
  authenticated fetch:
  1. If a default is pinned and reachable within 3 s → land on it.
  2. Otherwise (or if the pinned default is unreachable) → ping
     `knownNodes ∪ DEFAULT_NODE_URL ∪ peers-of-current-node` and
     land on the lowest finite ping.
  3. If no candidate is reachable → leave `nodeUrl` as-is; the
     existing "Network unavailable" error path takes over.
- **`switchNodeSilent(url)`** — public helper used by bootstrap.
  Same as `switchNode` minus the `window.location.reload()`, so
  the boot-time switch doesn't restart the page mid-init.
- **★ / ☆ pin toggle** in the node picker. Per-row star button
  flips the pinned-default state without switching nodes. A new
  "Default: foo.example.org" summary row at the top of the
  dropdown surfaces the pin when set.
- **"Default unreachable" boot notice** appears once in the
  picker when the pinned default failed the 3 s probe at boot
  and we silently fell back to best-ping. Dismissable.
- **CSS** for the new picker affordances: gold inset bar on the
  pinned row, gold star for active pins, amber notice strip.

### Changed

- **`switchNode(url)`** is now a thin wrapper around
  `switchNodeSilent(url)` + `window.location.reload()`. No
  behaviour change for user-driven switches.

## [0.35.1] - 2026-05-18

Parity fix with desktop v1.22.1: switching to a different L2 node
only reset the HTTP client + WS but every `createResource` kept
serving the previous node's cached payload, leaving channels /
news / profile / DMs visibly stale until the user manually
reloaded the page.

### Fixed
- **`switchNode` triggers `window.location.reload()`** after
  persisting the new URL and tearing down the cached client/WS.
  [src/lib/api.ts](src/lib/api.ts). Synchronous localStorage
  writes complete before reload fires so persistence is intact.

## [0.35.0] - 2026-05-17

Mirrors the desktop v1.22.0 node-picker fixes to web for parity.
The SDK's SSRF block stays on (web is hosted; LAN/private hosts
remain a real attack surface here, unlike desktop) but every other
UX bug uncovered during the first cross-node test on testnet is
also fixed in the PWA.

### Added
- **Persisted `knownNodes` list** in localStorage. Every successful
  `switchNode` (picker, manual-add field) appends the URL. Solves
  "switched to a new node and the previous node disappeared from
  the dropdown" — the new node's peer registry doesn't necessarily
  advertise the old back, so we keep our own breadcrumb.
- **Per-row ✕ remove button** in the picker for entries the user
  manually added. The default node and the currently-selected node
  never get a remove control (default re-appears from
  `getAvailableNodes`; current is what's in use).
- **Hostname-level dedup** in `getAvailableNodes`. When a node's
  `public_url` is misconfigured (advertises itself under a wrong
  scheme/port), the duplicate row is suppressed: current URL wins,
  otherwise lowest ping wins.
- **`node_remove_known` localization key** across all 7 supported
  locales.

### Fixed
- **Picker refreshes on OPEN, not on close.** [src/components/NodeSelector.tsx](src/components/NodeSelector.tsx)
  previously called `handleRefresh()` after `setOpen(!open())`, which
  reads the already-flipped signal — so refresh ran on the CLOSE
  transition. Manually-added nodes only appeared on the second open.
- **`tryAddManual` surfaces the actual fetch error.** The previous
  code collapsed every failure class (CORS, mixed-content, DNS,
  invalid URL, schema mismatch) into a silent "nothing happened"
  drop. The picker now reports the specific reason with hints for
  CORS / mixed-content cases.
- **WebSocket subscription resets on `switchNode`.** [src/lib/api.ts](src/lib/api.ts)
  was only resetting the HTTP client; the WS kept streaming push
  events from the old node, which masked switches under the hood.

## [0.34.1] - 2026-05-17

Extends the v0.34.0 feed picker to the Classic and Glassmorphism
design styles. The previous release only updated the Modern sidebar's
tabbed feed-tab content, leaving the legacy sidebar (used by Classic
and Glassmorphism) with the old single "📰 News" button — so users
on those design styles couldn't reach the Following feed at all.

### Added
- **Feed-mode pills in the Classic / Glassmorphism sidebar.**
  [src/components/Sidebar.tsx](src/components/Sidebar.tsx) replaces
  the single `📰 News` nav-item with two adjacent `sidebar-nav-item`
  rows — `🌐 Global` and `👥 Following` — rendered in the legacy
  design style's compact visual language. Wires to the same
  `?feed=...` URL query + auto-saved `defaultFeed` setting as the
  Modern pills, and shows the muted-with-padlock state for the
  Following row when the user has no wallet connected.
- **`currentFeedMode()` hoisted to component scope.** Both
  rendering paths (Modern tabbed sidebar, Classic/Glassmorphism
  nav-item sidebar) now read the active feed mode through the same
  helper — guarantees the two designs can never drift on "which
  pill should be lit" logic.

## [0.34.0] - 2026-05-17

Brings the Global / Following feed picker from desktop v1.21.0 to web
so the two clients stay feature-parity. Wires the long-existing
`client.getFeed()` SDK method (auth-required, returns posts from
followed users) to a UI for the first time on the PWA.

### Added
- **Global / Following pills in the sidebar's Feed tab.**
  [src/components/Sidebar.tsx](src/components/Sidebar.tsx) replaces
  the placeholder card with two click-targets. The active pill follows
  the live URL query (`#/news?feed=global` vs `#/news?feed=following`)
  so opening a post detail and coming back keeps the right pill lit.
  Tab switches preserve the feed mode via `lastFeedRoute`.
- **`defaultFeed: 'global' | 'following'` setting.**
  [src/lib/settings.ts](src/lib/settings.ts) persists the user's last
  chosen mode in localStorage. NewsView writes it via a
  `createEffect` whenever the resolved mode changes, so a power user
  who always wants Following on launch gets that automatically — no
  settings UI required.
- **NewsView reads the feed mode reactively.**
  [src/pages/NewsView.tsx](src/pages/NewsView.tsx) computes
  `feedMode` from `queryParam('feed')` falling back to the saved
  default, then keys a `createResource` off it so switching pills
  triggers an immediate refetch. The header title swaps between
  **News Feed** and **Following** accordingly.
- **Anon value-prop card when an unauthenticated user clicks
  Following.** Instead of hiding the option (which removes a teaching
  moment for new visitors) or silently returning an empty list, we
  show a centered card with three bullets explaining why a wallet
  matters on Ogmara (own your identity, curate your feed, portable
  across web/desktop/mobile) plus a single **Connect wallet** CTA
  routing to `/wallet`. The Following pill itself is rendered with
  reduced opacity + a 🔒 affix so the gating is obvious before the
  click.
- **12 new i18n keys × 7 languages.** `news_feed_global`,
  `news_feed_global_desc`, `news_feed_following`,
  `news_feed_following_desc`, `news_feed_following_locked_hint`,
  `news_feed_following_empty`, plus the five
  `news_following_anon_*` strings for the value-prop card. All seven
  supported locales (en, de, es, pt, ja, zh, ru) carry hand-localized
  copy — no machine-translated strings.

## [0.33.0] - 2026-05-15

### Fixed
- **Videos on news posts + comments now play inline.** Both `NewsView`
  (feed cards) and `NewsDetailView` (detail page + comments) previously
  rendered every non-image attachment as a download link, so video
  uploads showed up as a paperclip even though the browser would have
  played them fine. Added an explicit `video/*` branch that emits an
  `<video controls preload="metadata">` element with the same sizing
  treatment as inline images. Browsers ship native H.264/AAC, so this
  works without any of the GStreamer codec dance the desktop build has
  to deal with.
- **News edit no longer loses title, tags, or attachments.** The compose
  page now preloads `title`, `content`, `tags`, **and `attachments`**
  from the existing post when entering edit mode, keeps the MediaUpload
  widget visible (previously hidden in edit mode), and forwards the
  attachment list to `editNews`. Pairs with the L2 v0.37 projection
  fix that no longer flattens edited posts to a content string.
- **Emoji picker is now available on the news compose page.** Mirrors
  the picker already present on chat + DMs — opens via a 😊 button
  next to the content textarea and inserts at the current caret
  position.
- **Save button stays disabled when the post-to-edit fails to load.**
  Previously, hitting Save after a failed fetch would overwrite the
  original post with empty title/tags/content. The form now keeps
  Save disabled until the existing post loads cleanly, and surfaces
  a visible error if the fetch fails.
- **Optimistic chat/DM messages with attachments render immediately.**
  Both `ChatView.handleSend` and `DmConversationView.handleSend`
  previously dropped the attached image/video into the bubble as a
  plain-string payload, which made `getPayloadAttachments` return `[]`
  and the file vanish until the WebSocket echo arrived. They now
  encode a real msgpack payload via `buildOptimisticChatPayload` so
  the bubble looks identical before and after the server roundtrip.
- **Optimistic chat-edit preserves attachments + mentions visually.**
  `ChatView.handleEdit` now uses `rewriteContentInPayload` to swap
  just the `content` field inside the existing msgpack payload, so
  attachments, mentions, and `reply_to` survive the local update
  until the server echo lands. Pre-fix the entire payload was
  replaced with the new content string, which made attached media
  disappear from the bubble at the moment of save.

### Added
- **`src/lib/sanitize.ts`.** Centralizes `stripBidi()` for untrusted
  text reaching JSX (chiefly attachment filenames). Future audits can
  grep for the import to confirm every boundary is gated.
- **`safeAttachmentName(att)`, `buildOptimisticChatPayload(...)`, and
  `rewriteContentInPayload(...)` in `src/lib/payload.ts`.** Mirrors the
  desktop helpers — keeps the two apps' rendering and optimistic-update
  paths consistent.

### Security
- All attachment filenames now flow through `safeAttachmentName()`
  before reaching JSX or the browser's `download=` attribute. A
  hostile uploader can no longer slip a U+202E into a filename to
  visually swap the extension shown in the message bubble.

## [0.32.2] - 2026-05-13

### Fixed
- **Empty sidebar after fresh browser / cleared cookies + cache.** The
  joined-channel filter is stored in localStorage as
  `ogmara_joined_channels` and gates which channels appear in the
  sidebar list. The first-time migration only seeded the default
  `ogmara` channel — networks without that channel ended up with a
  permanently empty sidebar even though the API returned a full
  catalog of channels the user could access. Direct navigation
  (`/chat/<id>`) still worked because routing isn't gated by the
  filter; that mismatch is what made the bug obvious. Fix: on the
  very first migration after install / storage clear, seed the
  joined set with every channel the API returns (private ones are
  already pre-filtered to members; public ones form the visible
  catalog). Subsequent syncs continue to only auto-add private
  channels, and the user can still explicitly leave channels.

## [0.32.1] - 2026-05-12

### Changed
- **More visible mention highlight.** v0.32.0's mention bubble tint was
  too close to the regular bubble background to read at a glance. Bumped
  the Modern bubble's accent mix from 14% → 28%, added a thicker accent
  border (65% mix vs 40%), a 3-px left stripe via `::before`, and a soft
  outer glow shadow so the bubble pops without overwhelming the chat
  flow. Classic mode's stripe was kept (just slightly stronger tint).
- **Inline `@username` mentions colorized.** `FormattedText` now matches
  `@klv1<bech32>` and `@<DisplayName>` tokens in message content
  alongside hashtags, rendering each as an accent-tinted pill. `@klv1…`
  pills are clickable and navigate to the user profile; display-name
  pills are visual-only because the resolved address isn't available
  from the text alone (it's stored separately in `payload.mentions[]`).
  Picks up automatically inside chat messages, news posts, and
  comments — anywhere `FormattedText` is used.

## [0.32.0] - 2026-05-12

### Added
- **Highlighted message bubbles for @-mentions.** Chat messages whose
  payload `mentions[]` contains the viewer's wallet address now render
  with an accent-tinted background and an accent left-border in
  Classic style, plus an outlined accent fill in Modern. A hover
  tooltip (`You were mentioned`) labels the highlight for clarity.
  Skips own messages, deleted/muted messages, and unauthenticated
  views. Works in both light and dark themes via `color-mix()` over
  existing CSS theme tokens.
- **Sidebar `@` indicator on channels with unread mentions.** The
  channel list (both Classic and Modern) now shows a small amber
  `@` badge next to the existing unread count for any channel that
  contains at least one unread message in which the viewer was
  @-mentioned. Surfaces *where* you were pinged without opening each
  channel. Counts come from `getUnreadCounts().mentions` (l2-node
  ≥ v0.33.0); older nodes simply show no indicator.
- **Share links for news posts and chat messages.**
  - News post **Share button** in the detail-view action bar (next
    to Bookmark/Tip) and a small 🔗 share icon on each news feed
    card. Copies `https://ogmara.org/app/#/news/<msg_id>` to clipboard.
  - Chat message **"Copy link to message"** entry in the right-click
    / long-press context menu. Copies
    `https://ogmara.org/app/#/chat/<channel_id>?msg=<msg_id>`.
  - **Deep-link consumer in `ChatView`.** When a chat URL carries
    `?msg=<hex>`, the view scrolls to and momentarily highlights the
    target message after load. If the message is older than the
    initial page, the view auto-paginates older history up to 3
    times before falling back to a "Message not found" toast.
  - Share base is hardcoded to `https://ogmara.org/app` so recipients
    always land on a working URL regardless of where the sharer runs
    the client (web / desktop / self-hosted).
  - Clipboard helper has a `document.execCommand('copy')` fallback
    for insecure-context / older-browser scenarios.

### Changed
- `lib/payload.ts` exposes a new `getPayloadMentions(payload)` helper
  shared by ChatView's mention-highlight check.
- `i18n` keys added to all 7 locales (EN / DE / ES / PT / JA / ZH / RU):
  `share`, `share_news_link`, `share_message_link`, `share_link_copied`,
  `share_link_failed`, `share_link_unavailable`, `chat_mention_you`,
  `sidebar_mentioned_here`.

## [0.31.2] - 2026-05-11

### Fixed
- **Regression from v0.31.1: opening a sidebar context menu in Modern
  broke the main window layout.** When v0.31.1 moved the menus out of
  the classic-fallback `<aside>` into a shared helper, it didn't move
  the `.channel-context-menu` / `.context-menu-item` CSS rules — those
  still lived inside the classic aside's `<style>` block, which never
  renders in Modern. With no `position: fixed` and no `display: block`
  on items, the menu became a flex child of `.app-body`, consumed
  layout space, and pushed the main content into a narrow column on
  the right with the menu items strung horizontally across the top.
  Co-located the needed CSS rules inside `sharedContextMenus()` via
  an inline `<style>` so they always apply, regardless of which style
  is active.

## [0.31.1] - 2026-05-11

### Fixed
- **Modern sidebar: right-click context menu missing.** The two `<Show>`
  blocks rendering the channel menu (mark-read / settings / leave /
  delete) and the member menu (profile / kick / ban / promote / demote)
  lived inside the *classic* fallback `<aside>` in `Sidebar.tsx`, so the
  Modern style wired up the `onContextMenu` handler but no menu UI ever
  mounted — leaving Modern users with no way to leave or delete a
  channel, or to moderate members. Extracted both `<Show>` blocks into a
  `sharedContextMenus()` helper rendered at the top level of the
  component, so both styles get them. Functions and signals it closes
  over (`contextMenu`, `memberMenu`, `handleMemberAction`,
  `handleMarkRead`, `isModOrOwner`, `isOwner`, `walletAddress`) are all
  in the component scope, unchanged.
- **Optimistic messages render as empty bubbles in public channels.**
  `tryDecodeBase64Payload` in `payload.ts` ran `atob()` on plain text;
  any string using only base64-valid characters (e.g. `"Hello"`)
  succeeds with garbage bytes, the subsequent msgpack decode then fails
  into `{ content: '' }`, and the caller's `?.content ?? payload`
  returned the empty string (because `??` only triggers on
  null/undefined). Users saw a bubble with only a timestamp until they
  left and re-entered the channel and the API refetch delivered the
  real binary payload. **Fixed** by returning `null` from
  `tryDecodeBase64Payload` when the decode yields no recognizable
  payload fields (no content/title/media_cid/attachments), so callers
  fall back to treating the string as the literal content. Confirmed
  no impact on legitimate payloads (every chat message has `content`
  per `sdk-js/src/envelope.ts:chatMessagePayload`).
- **Edit message via right-click silently failed.** A side effect of
  the empty-bubble bug above: `startEdit` prefilled the composer with
  `getPayloadContent(payload)` which returned `''`; clicking Send hit
  `handleEdit`'s `if (!newContent) return` and bailed without any
  user-facing signal. The payload fix above resolves the root cause.
  As a defense-in-depth measure, `handleEdit`'s `catch` now writes to
  the existing `sendError` banner (and `console.error`) instead of just
  `console.warn`, matching the `handleSend` error pattern so future
  edit failures aren't invisible.

## [0.31.0] - 2026-05-07

### Changed
- **Dynamic, unread-aware message loading** — channels no longer fetch
  a fixed 200 messages on every switch. Initial fetch is `clamp(50,
  unreadCount + 20, 200)`, so a channel with 120 unread messages
  loads 140 (all unread plus 20 lines of context above the divider),
  while a quiet channel loads only 50. Older history is fetched on
  scroll-to-top in 50-message pages, with viewport position
  preserved across the prepend so the user stays anchored. Eliminates
  the multi-second freeze on rapid channel switching, especially in
  high-traffic channels.

### Performance
- **Cancel in-flight fetches on channel switch** — the messages
  resource now wires an `AbortController` so requests for a previous
  channel are aborted when the user clicks a new one. Prevents
  out-of-order state updates and reduces wasted network/CPU.
- **Cache per-channel role lookup** — `getChannelMembers({limit:200})`
  was firing on every channel open just to determine the viewer's
  role for permission gating. Now cached in-memory for 30 s keyed by
  `channelId+walletAddress`. Removes one full-fan-out request per
  switch on cache hit.
- **Break the profile-resolver feedback loop** — the effect that
  resolves author profiles read `profiles().has(addr)` and also
  called `setProfiles()` from inside its own `.then()` handler,
  causing the effect to re-run on every individual resolution
  — O(N²) on author count per channel switch. The read is now
  wrapped in `untrack()` so the effect only re-runs when
  `allMessages()` changes.
- **Defer `markChannelRead` to a microtask** — the read marker no
  longer shares a frame with the channel-switch click handler.
- Incremental poll fetch trimmed from 200 → 50 messages.

## [0.30.2] - 2026-05-07

### Fixed
- **Search results omitted users** — `SearchView` only queried
  `listNews()` and `listChannels()`. Even though `client.searchUsers()`
  was added in v0.30.1, the search page never adopted it, so typing a
  display-name prefix returned posts and channels but never users.
  Now fetches users in parallel via `client.searchUsers(query, 20)`
  (skipped for `#hashtag` queries — display-name prefix isn't
  meaningful there). Renders a new "Users" results section above
  channels with avatar, display name, verified checkmark, and
  truncated address; clicking navigates to the user profile page.
  Pairs with `l2-node` v0.32.0+; older nodes return 404 and the
  user section silently stays empty.

## [0.30.1] - 2026-05-07

### Fixed
- **`@`-mention popover never opened** — the v0.30.0 `MentionPopover`
  used `textareaRef: HTMLTextAreaElement | undefined` and was passed
  a plain `let inputRef` from the composer. SolidJS refs are assigned
  to plain locals AFTER mount, but plain `let` variables aren't
  reactive — so the popover's `createEffect` saw `undefined` on first
  run and never re-bound when the textarea actually mounted. Result:
  the input/keydown listeners were never attached, popover stayed
  silent on `@` typed.

  Fix: converted `textareaRef` to a SolidJS accessor
  (`() => HTMLTextAreaElement | undefined`). `ChatView` and
  `NewsDetailView` now use `const [inputRef, setInputRef] =
  createSignal<HTMLTextAreaElement>()` with `ref={(el) => setInputRef(el)}`,
  and pass the accessor (`textareaRef={inputRef}`) so the popover's
  effect subscribes to the signal and re-binds once the element
  mounts. All other call sites updated to invoke as `inputRef()`.
- **Sidebar minimum width** bumped 280 → 360. 320 was an interim value
  that still left the bell button flush against the right divider —
  and because the 1px border between sidebar and right pane is barely
  visible against the similar dark-blue backgrounds, users perceived
  the bell as overlapping into the main pane even when it structurally
  wasn't. 360px gives the bell ~28px of clear space from the divider
  and reads as proper visual separation. Also added 4px extra
  right-padding on `.sidebar-header` so the bell sits inset rather
  than flush.

## [0.30.0] - 2026-05-06

### Added
- **`@`-mention autocomplete popover** — Telegram-style picker that
  opens when the cursor enters a fresh `@<prefix>` token in any wired
  composer. Pairs with `l2-node` v0.32.0+ and `@ogmara/sdk` v0.15.0+.
  Component: `src/components/MentionPopover.tsx`.
  - Trigger: `@` at start of input or after whitespace; closes when
    the prefix contains whitespace or another `@`.
  - Debounced 150ms server search via `client.searchUsers(prefix, 20)`.
  - In-memory 30s cache per prefix so re-typing is instant.
  - Keyboard nav: ↑/↓ to move, Enter or Tab to select, Esc to close.
  - On select: replaces `@<prefix>` with `@<DisplayName>` (or short
    address if no name) and pushes the resolved `klv1...` into the
    composer's `pendingMentions` set.
  - Renders verified checkmark for on-chain registered users.
- **Wired into `ChatView` chat composer** (Modern + Legacy textareas
  share the same `inputRef`, so a single popover serves both).
  `pendingMentions` is merged with raw `@klv1...` tokens still parsed
  from the message text — power users who paste full addresses keep
  working alongside autocomplete users.
- **Wired into `NewsDetailView` comment composer** with the same
  pattern. Merged mentions are passed to `client.postComment(...,
  { mentions })`.
- **3 new i18n keys** in all 7 locales (en, de, es, pt, ja, zh, ru):
  `mention_no_results`, `mention_popover_label`, `user_verified`.

### Fixed
- **Sidebar minimum width** bumped from 200px → 280px in
  `components/Sidebar.tsx`. At 200px the Modern header (`burger +
  search input + bell`) was so cramped that the right pane appeared
  to overlap the sidebar's search bar. 280px matches Telegram
  desktop's minimum and keeps every header control fully visible.
  Existing users with `ogmara.sidebarWidth=200` saved auto-bump to
  280 on next load via the existing `Math.max(SIDEBAR_MIN_W, …)`
  guard — no migration needed.

### Notes
- DM and `ComposeView` (news posts) composers are NOT yet wired —
  `DirectMessage` payloads are end-to-end encrypted and don't carry
  a plaintext mentions field, and `NewsPostPayload` doesn't have a
  `mentions` field at all per protocol spec §3.5. Those would
  require a wire-format extension first; deferred to a future
  release.
- The popover positions itself anchored to the textarea's top-left,
  rendering above the input via CSS transform (no per-character caret
  tracking — the typical Telegram/Discord pattern that works well
  enough without a hidden mirror element).

## [0.29.0] - 2026-05-05

### Added
- **Read-only / broadcast channel UI (paired with `l2-node` v0.31.0 and
  `@ogmara/sdk` v0.14.0).** When a channel's runtime `channel_type` is
  `ReadPublic` (1), `ChatView` now hides the entire composer stack
  (input, attachments, edit/reply indicators) for non-creator/non-mod
  viewers and replaces it with a `📢` broadcast banner explaining that
  only moderators can post here. Reactions remain enabled per-message.
  Creators and moderators see the normal composer.
- **Posting-mode toggle** in `ChannelSettingsView` (creator + mods with
  `can_edit_info`, never visible for Private channels). Flips the channel
  between `Public` (open chat) and `ReadPublic` (broadcast) at runtime by
  publishing a `ChannelUpdate` envelope with the new `channelType` field.
  Local change propagates via the existing `ogmara:channels-changed`
  event so the sidebar and other open views refresh immediately.
- **Broadcast indicator in `Sidebar`.** `ReadPublic` channels now show a
  📢 icon in both the joined-channel list and the search-result rows,
  alongside the existing 🔒 indicator for Private channels. The
  description fallback line uses a new `sidebar_broadcast_channel` label
  when the channel has no description set.
- **9 new i18n keys** in all 7 locales (en, de, es, pt, ja, zh, ru) —
  `chat_broadcast_only`, `channel_posting_mode_label`,
  `channel_posting_mode_public_desc`,
  `channel_posting_mode_readonly_desc`,
  `channel_posting_mode_make_public`,
  `channel_posting_mode_make_readonly`,
  `channel_posting_mode_saved`, `channel_posting_mode_failed`,
  `sidebar_broadcast_channel`.

### Notes
- Posting policy is enforced server-side at the L2 node — the UI gate is
  a UX affordance only. A non-mod that bypasses the local UI hits 403
  (`broadcast_channel_post_denied`) from the API.
- Bumped `@ogmara/sdk` peer to v0.14.0 (file: dependency, no lock change
  needed).

## [0.28.1] - 2026-05-02

### Security
- **Bumped `postcss` to ≥ 8.5.10 via overrides** — addresses CVE-2026-41305
  (Dependabot alert #3, medium severity: XSS via unescaped `</style>` in CSS
  stringify output). PostCSS is a transitive build-time dep via Vite; the
  vulnerable code path requires parsing user-submitted CSS, which Ogmara
  doesn't do. Bumped anyway so the security tab is clean.

## [0.28.0] - 2026-05-01

### Added
- **"Modern" design style** — opt-in 5th style selectable in Settings. Features:
  - Tabbed sidebar (Chat / News / Messages) with pill-button tabs
  - Burger menu in sidebar header (profile, wallet, settings, theme, create, disconnect)
  - Bubble-style chat with avatars outside, own messages right-aligned with accent tint
  - Inline timestamps (float right inside message text)
  - Right-click context menu with expandable emoji reaction row
  - Channel header with logo, name, member count, search + settings buttons
  - DM conversation list in sidebar with avatar, name, preview, unread badge
  - Mobile single-pane navigation with reactive viewport switching
  - Back arrow on mobile detail views
  - Uniform dark background across all areas
  - Dedicated `chat-view.css` with bubble/reply/reaction/scroll-FAB/unread-divider
    styling — scoped under `[data-style="modern"]` via CSS native nesting so it
    has zero effect on Classic / Glassmorphism / Elevated / Minimal.
- **Color scheme selector** — accent color dropdown in Settings
  (Ogmara Blue, Amber, Teal, Violet, Coral, Neutral Gray). Works with all styles.
  Synced across devices via the existing settings-sync flow.
- **Network activity bar** — animated 2px bar under toolbar, shows loading state
  for L2 node requests. Warning label after 1.5s slow threshold.
- **Mobile navigation** — reactive viewport signal, single-pane layout below 768px,
  automatic switch between list/detail views on resize.
- **Resizable sidebar** — drag handle on right edge (200–600px), width persisted
  in localStorage.
- **Floating date header** — appears on scroll showing current date, auto-hides
  after 2 seconds.
- **Scroll-to-bottom FAB** — floating button with unread message badge counter.
- **Channel avatar upload** — upload, change, remove channel logo in settings.
- **Channel member list** — full member list with avatars, display names,
  verified badges, and role indicators.
- **Timestamp normalization** — handles ISO strings, numeric strings, and unix
  seconds/milliseconds transparently across all views.
- **Bare `/chat` route restores the last visited channel** — opening `#/chat`
  with no channel ID falls back to `lastChannel` from settings if available.
- **Context-menu second-pass viewport clamp** — the right-click menu re-measures
  its actual size after mount and nudges back into the viewport if the static
  pre-clamp underestimated (e.g. all moderator actions visible on a small window).
- **Device-mapping verification + banner** — after each Klever-extension auth
  success we now query `GET /api/v1/devices` and confirm the L2 node has a live
  device → wallet mapping for the current session. If the resolver returns the
  wrong wallet or our device isn't in the list, a warning banner appears across
  the top of the app explaining that private channels, DMs, notifications and
  channel-admin actions won't work, with a one-click "Link this device" button
  that re-runs the on-node device registration through the extension. Closes a
  silent-degradation failure mode where a session looked authenticated but every
  request resolved to an orphan `ogd1...` identity.

### Changed
- **Modern is the new default design style for new users.** Existing users keep
  whatever style they had selected — only fresh installs (no `ogmara.designStyle`
  in localStorage) pick up the new default. Settings list reordered so Modern
  appears first.
- **All user-facing strings now go through i18n** — replaced hardcoded German
  fallbacks in `theme.ts`, `ChannelSettingsView.tsx`, and `SettingsView.tsx`
  with `t()` calls. Adds `color_scheme_*`, `channel_logo_*`, `channel_no_members`,
  `channel_moderator`, `channel_verified` keys to all 7 locales.
- **`chat_member_count` translation** — added to es, ja, pt, ru, zh
  (was previously only in en/de).
- **Settings-style grid uses `auto-fit`** — replaces fixed `repeat(4, 1fr)`
  so the new 5-style grid no longer wraps with an orphan tile.
- **Settings sync now covers `theme`, `designStyle`, and `colorScheme`** as
  raw-string keys, fixing a pre-existing JSON round-trip bug for `theme`.

### Fixed
- **News tab landed on a previously-open detail post**, not the feed. The
  modern sidebar tracked the last route per tab and stickied the URL even
  when it was a `news-detail` or `compose` view. Now the tracker only
  sticks on the bare `/news` list — clicking the News tab always returns
  to the feed.
- **"Back to feed" from a news post** went to the last visited chat, not
  the feed, because `goBack()` falls through to browser history. Replaced
  with an explicit `navigate('/news')` so the label matches the action.
- **Selected channel row in modern sidebar** used the fully-saturated accent
  color, making the channel description (rendered in `--color-text-secondary`)
  almost unreadable. Replaced with a new `--color-chat-active-bg` token —
  `color-mix(in srgb, var(--color-accent-primary) 38%, var(--color-bg-secondary))`
  — so the selection remains visually prominent but text contrast holds across
  all 6 color schemes.
- **`package.json` version** now matches the CHANGELOG entry (was 0.27.2).
- **Modern style no longer overrides `--font-size-*` tokens** — only colors,
  radii and shadows differ between styles per project convention.
- **Modern style preview thumbnail** added to Settings (was empty).
- Authenticated channel list fetch so private channels appear when logged in.
- Auto-scroll waits for images to load before final scroll position.
- DM conversation auto-scroll on new messages and after sending.

### Removed
- **"Minimal" and "Elevated" design styles** — visually similar to the others
  and not worth the maintenance cost. Existing users on those styles fall
  through to the default (Modern) automatically because `getDesignStyle()`
  validates against `DESIGN_STYLES` before returning. CSS dropped ~380 lines
  (~7 kB minified). Surviving styles: Modern (default), Glassmorphism,
  Classic.
- Dead imports (`showMobileList`, `isModernStyle`) in `ChannelJoinView.tsx`
  and `NewsView.tsx`.

### Added (this iteration)
- **Default landing view setting** in Settings: choose Chat or News as the
  initial screen when opening the app with no specific URL hash. Defaults
  to Chat. Translated for all 7 locales.
- **Stale nodeUrl migration** — clients that still have the pre-SDK-0.13.1
  default `https://ogmara.org` (the marketing site, not a node) saved in
  localStorage now get auto-reset to the current default on next launch.
  Symptom was the StatusBar showing `ogmara.org` instead of `node.ogmara.org`
  in dev sessions seeded from old settings.

## [0.27.2] - 2026-04-11

### Fixed
- **All auth signatures rejected (401) on mainnet** — the SDK symlink caused
  Vite to resolve `@noble/ed25519` from `~/node_modules/` (stale v1.7.5)
  instead of the project-local v2.3.0. Noble v1.x produces incompatible
  Ed25519 signatures. Added `preserveSymlinks: true` to Vite config so the
  SDK's imports resolve from the symlink location (web/node_modules/) not
  the target (sdk-js/ → ~/node_modules/).

## [0.27.1] - 2026-04-11

### Fixed
- **Wallet registration fails on mainnet** — two issues:
  1. Service Worker was intercepting cross-origin requests from the Klever
     Extension, causing "Failed to fetch". SW now skips all cross-origin
     requests. Cache bumped to `ogmara-v2`.
  2. Klever mainnet provider URLs were wrong (`api.klever.org` and
     `node.klever.org` don't exist). Fixed to `api.mainnet.klever.org` and
     `node.mainnet.klever.org`, matching the testnet pattern.

## [0.27.0] - 2026-04-11

### Added
- **Dev proxy for local development** — custom Vite plugin (`ogmaraDevProxy`)
  forwards `/api/v1/*` requests to the upstream L2 node using Node's native
  fetch, bypassing CORS and preserving Ed25519 signatures. Configurable via
  `DEV_UPSTREAM_NODE` env var, defaults to `https://ogmara.org`.
- **Localhost API routing** — SDK client now uses `window.location.origin` on
  localhost so requests hit the dev proxy instead of the upstream directly.

### Fixed
- **Service Worker breaks dev server** — SW registration is now skipped on
  localhost. Any previously registered SW is automatically unregistered to
  prevent stale cache from intercepting HMR and module requests.

## [0.26.2] - 2026-04-11

### Security
- **Update Vite to 6.4.2** — fixes CVE-2026-39363 (high: arbitrary file read
  via dev server WebSocket) and CVE-2026-39365 (medium: path traversal in
  optimized deps `.map` handling). Both affect dev server only, not production
  builds, but patching regardless.

## [0.26.1] - 2026-04-10

### Fixed
- Fix unhandled promise rejection leak in wallet connect timeout — timer is
  now cleared via `.finally()` when `networkReady` resolves first.
- Resolve `networkReady` with mainnet fallback when L2 node is unreachable at
  startup, preventing infinite hang on wallet connect.
- Gate `window.__ogmaraRepair` DevTools helper behind `import.meta.env.DEV` —
  no longer exposed in production builds.
- Revert `last_anchor_age_seconds` interpretation to duration (seconds since
  last anchor), matching the L2 node implementation. The PR #2 change
  incorrectly treated it as a Unix timestamp.
- Fix double signal evaluation in `isConnected()` — use `!= null` (single call).
- Clamp anchor age display to `Math.max(0, ...)` to handle clock skew gracefully.
- Remove dead `.status-indicator.disconnected` CSS rule (class never applied).

## [0.26.0] - 2026-04-06

### Added
- **Design style system** — four selectable visual themes: Glassmorphism (default),
  Elevated Cards, Clean Minimal, and Classic (original). Each style changes the
  visual language (border-radius, shadows, effects, depth) independently from
  the light/dark color theme.
- **Glassmorphism style** — frosted glass panels with `backdrop-filter: blur()`,
  animated gradient background blobs, glow accents on buttons and badges.
- **Elevated Cards style** — layered drop shadows for depth hierarchy, bold
  gradient buttons, cards lift on hover, accent left-border on active sidebar items.
- **Clean Minimal style** — pill-shaped navigation and badges, asymmetric message
  bubble corners (Signal/Telegram-inspired), date separators as centered pills,
  round send button, thinner scrollbars.
- **Classic style** — preserves the original flat design for users who prefer it.
- Design style picker in Settings with visual preview thumbnails for each style.
- Light theme adjustments for all design styles.
- i18n translations for design style names in all 7 languages.

## [0.25.1] - 2026-04-06

### Fixed
- New users no longer see all public channels on first load — only the default
  "ogmara" channel is shown. Other channels appear after joining via Search.
- Anonymous users can now join and view public channels without connecting a
  wallet. Only private channels require authentication.

## [0.25.0] - 2026-04-05

### Changed
- **Device address prefix (`ogd1...`)** — delegated device keys now use the
  `ogd` bech32 prefix in auth headers and identity resolution, distinguishing
  them from wallet addresses (`klv1...`). Built-in wallet mode is unchanged.
- `addressToPubkeyHex()` now accepts both `klv1...` and `ogd1...` addresses
- Session restore uses `signer.deviceAddress` (ogd1) for extension/K5 flows
- Device registration cache keys updated to use ogd1 format

## [0.24.2] - 2026-04-05

### Fixed
- **Message deduplication** — three related bugs causing duplicate messages
  and stale polling:
  1. Optimistic messages were not removed when the WebSocket delivered the
     real message (only checked against initial API load, not local messages).
     Now the WS handler removes matching optimistic messages on arrival.
  2. Poll `after` cursor could use an optimistic `local-*` msg_id, which the
     server doesn't recognize, causing all subsequent polls to return nothing.
     Now skips optimistic messages when selecting the cursor.
  3. Poll results were appended to localMessages without dedup, causing
     duplicate entries when WS and poll delivered the same message.

## [0.24.1] - 2026-04-05

### Fixed
- **Send error feedback** — ChatView and DmConversationView now display a
  visible error banner when message sending fails instead of silently swallowing
  errors. Banner auto-clears after 6 seconds or on tap/click.

## [0.24.0] - 2026-04-05

### Added
- **Tiered access for unverified wallets** — users with vault-created wallets
  (no on-chain registration) can now chat, post news, react, and use basic
  features. Advanced features (editing, deleting, channel creation) show a
  verification-required prompt directing users to the wallet page for on-chain
  registration.
- `checkRegistrationStatus()` in auth module — queries the L2 node user profile
  on auth init to determine if the wallet is on-chain verified (`registered_at > 0`)
- `isRegistered` gate on edit/delete actions in ChatView, DmConversationView,
  NewsDetailView, ComposeView (edit mode), and ChannelCreateView
- New i18n keys `verification_required` and `verification_go_to_wallet` in all
  7 locales (EN/DE/ES/PT/JA/ZH/RU)

## [0.23.5] - 2026-04-05

### Added
- **Unread messages divider** — when opening a channel with unread messages,
  a "New messages" divider line appears before the first unread message and the
  view scrolls to it instead of jumping to the bottom. Styled with accent color
  and translated in all 7 locales (EN/DE/ES/PT/JA/ZH/RU).

## [0.23.4] - 2026-04-05

### Changed
- **Incremental channel message polling** — poll now fetches only new messages
  since the latest known msg_id using the `after` parameter instead of
  re-fetching the entire channel history every 15 seconds. Preserves scroll
  position when reading older messages.
- Initial channel message load increased from 50 to 200 messages

### Fixed
- Emoji hover bar on own messages no longer gets clipped behind the sidebar —
  bar now positions to the left on right-aligned messages
- Messages with reactions now have a minimum width to prevent badge overflow
- Scroll position no longer resets to bottom on poll refetch — auto-scroll only
  triggers when the user is already near the bottom of the chat

## [0.23.3] - 2026-04-04

### Added
- Notification unread badge on sidebar — polls for unseen notifications every
  30 seconds, shows count badge next to 🔔, clears when navigating to the
  Notifications page (same pattern as DM unread badge)

## [0.23.2] - 2026-04-04

### Fixed
- Chat messages now include `mentions` array when sending — extracts `@klv1...`
  addresses from message text and passes them to the SDK. Without this, the L2
  node's notification engine had no mentions to match against, so no notifications
  were ever stored or pushed for chat mentions.

## [0.23.1] - 2026-04-04

### Fixed
- Push toggle no longer crashes after async permission request — uses signal
  to revert checkbox state instead of `e.currentTarget` (null after `await`)
- Removed nonexistent `getClient().baseUrl` in push URL derivation

## [0.23.0] - 2026-04-04

### Added

- **File and media attachments** in channel chats and DMs — upload images, videos, audio, PDFs, and text files (max 10 MB) via the attach button below the input area
- **Inline video rendering** — MP4, WebM, OGG videos play directly in message bubbles with native controls
- **Media autoload setting** — choose between "Show images and videos inline" (default) or "Show as download links only" under Settings > Theme > Media
- **Blocked file types** — executable files (.exe, .bat, .sh, .apk, etc.) are blocked from upload for security

### Changed

- Channel messages and DMs now extract and display attachments from received messages
- DM send handler updated to pass attachments through SDK's `buildDirectMessage`

## [0.22.8] - 2026-04-04

### Changed

- **Message actions redesigned** — reply, edit, delete moved to right-click context menu; inline action buttons removed from message headers
- **Floating emoji bar** — appears on message hover (top-right), replaces the click-to-open reaction picker
- Continuation messages no longer have a hidden time/action row — zero extra vertical space
- Context menu now shows message actions (reply, edit, delete) at the top, followed by user/moderation actions

## [0.22.7] - 2026-04-04

### Changed

- Continuation messages stack tighter — removed border gap, reduced padding to 2px
- Own message bubble color darkened (accent mix reduced from 35% to 15%) for subtler contrast with other users' bubbles
- Own message border color softened to blend better with the darker background

## [0.22.6] - 2026-04-04

### Changed

- **Message grouping** — consecutive messages from the same author within 2 minutes are visually combined: continuation messages hide the avatar/name header, show only the timestamp on hover, and stack tightly with reduced spacing. Grouping breaks on date separators, replies, or deleted messages.

## [0.22.5] - 2026-04-04

### Added

- **DM unread badge** on Messages sidebar item — shows total unread DM count, polled every 30s alongside channel unreads

### Fixed

- Private channel member list now sorted: owners first, then moderators, then named users, then wallet addresses — alphabetically within each group
- Member list re-sorts as profiles resolve (display names load asynchronously)

## [0.22.4] - 2026-04-04

### Fixed

- Internal app links in messages/DMs now navigate within the same window instead of opening a new tab — detects same-origin and `ogmara.org/app/#/` URLs and uses in-app routing

## [0.22.3] - 2026-04-04

### Fixed

- Join page now works for private channels — shows channel name, description, member count, and join button instead of "Loading..." forever
- Join page shows "Channel not found" with navigation button when channel doesn't exist (instead of infinite loading)
- Private channels display lock icon on join page

## [0.22.2] - 2026-04-04

### Added

- **Member context menu** in sidebar — right-click any member in a private channel's member list for moderation actions
- Kick and ban actions for moderators and owners (with confirmation prompts)
- Promote/demote moderator actions for channel owners
- Member list auto-refreshes after moderation actions
- Permission gating: cannot kick/ban/demote the channel owner, cannot act on yourself

## [0.22.1] - 2026-04-04

### Added

- **Private channel member list** in sidebar — collapsible "Members" submenu under each private channel (🔒), lazy-loads on expand, shows display names with role indicators (green dot = owner, purple dot = moderator)
- Private channels now show 🔒 icon instead of # in sidebar

## [0.22.0] - 2026-04-04

### Added
- **Web Push notification support** — full integration with the push gateway
- Push notification toggle in Settings (under Notifications section), with
  browser permission handling and error feedback
- New `src/lib/push.ts` module: VAPID key fetch, PushManager subscription,
  gateway registration/unregistration lifecycle
- Service worker push event handler (`sw.js`) — decrypts and displays OS
  notifications with app icon and deduplication by message ID
- Notification click handler — navigates to the relevant channel or DM
- `pushGatewayUrl` and `pushEnabled` settings with auto-derivation from node URL
- i18n strings for push errors (denied/unsupported/error) in all 7 locales

## [0.21.0] - 2026-04-04

### Added

- Followers/Following list page (`#/user/:address/followers`, `#/user/:address/following`) with profile resolution, follow/unfollow buttons, and tab switching
- Clickable follower/following counts on user profiles navigate to list pages

### Fixed

- Following count now displays correctly using `follower_count`/`following_count` from L2 node v0.11.6 profile response
- Follow/Unfollow button state now persists across page loads by checking current user's following list on profile view
- Follow/unfollow actions refresh follower counts immediately

## [0.20.9] - 2026-04-04

### Fixed

- Chat toolbar link now navigates to the last opened channel instead of showing an empty page
- Compact layout setting now actually applies — overrides spacing and font-size design tokens via `html.compact` CSS class
- Compact layout moved from Notifications section to Theme section in settings where it belongs

## [0.20.8] - 2026-04-04

### Fixed

- Invite link now includes `/app/` path prefix (`ogmara.org/app/#/join/...` instead of `ogmara.org/#/join/...`)

## [0.20.7] - 2026-04-04

### Fixed

- Cursor focus now returns to chat input after sending a message (was failing because textarea was still disabled during focus)
- Active channel marked as read on every incoming WS message, preventing unread badges while viewing the channel
- Settings download updated to use new response format from L2 node v0.11.4

## [0.20.6] - 2026-04-04

### Fixed

- Settings sync encryption now uses correct field names (`encrypted_settings`/`nonce`/`key_epoch`) matching L2 node's `SettingsSyncPayload`

## [0.20.5] - 2026-04-04

### Fixed

- Message delete, edit, and reactions now work correctly — optimistic updates take priority in dedup so changes appear immediately
- Reactions show instant feedback with optimistic count increment instead of waiting for next poll
- Pin message restricted to channel owner and moderators only
- Message context menu (pin, report) now triggers on right-clicking the message bubble instead of the author name
- Silent error swallowing replaced with console warnings for delete, edit, and react failures

### Changed

- Native browser right-click menu disabled globally (except on text inputs) so only in-app context menus appear

## [0.20.4] - 2026-04-02

### Fixed

- Device registration now auto-re-registers on session restore when the `deviceRegistered` cache key is missing (fixes "wallet identity required" errors after clearing localStorage)
- Leave channel error no longer silently swallowed — shows alert with error message

## [0.20.3] - 2026-04-02

### Fixed

- Private channels now auto-added to sidebar when L2 API returns them (the API only returns private channels the user is a member of)
- Joined channel tracking is now a reactive SolidJS signal — leave/join immediately updates the sidebar without needing a full refetch
- Search results no longer show private channels (filtered by channel_type)

## [0.20.2] - 2026-04-02

### Fixed

- Existing users lost all sidebar channels after v0.20.1 upgrade because `ogmara_joined_channels` key didn't exist yet — now auto-seeds from current channel list on first authenticated load

## [0.20.1] - 2026-04-02

### Fixed

- Sidebar now only shows joined channels + default "ogmara" channel (was showing all public channels)
- Channel join/create/leave/delete properly tracks membership in localStorage
- ChannelSettingsView now displays channel details (name, description, owner, member count) for all users
- Renamed "Channel Settings" to "Channel Details" for non-admin/non-moderator users
- Hardcoded "Delete channel" text now uses i18n key

### Added

- `channel_details` and `channel_delete` i18n keys in all 7 locales
- Exported `addJoinedChannel` / `removeJoinedChannel` helpers from Sidebar for cross-component use

## [0.20.0] - 2026-04-02

### Added

- **Message rendering**: deleted (placeholder), edited (indicator with tooltip), muted (dimmed, click-to-expand) message states in chat, DMs, and news
- **Chat actions**: edit (pencil, 30 min window), delete (trash, confirm), reactions (inline emoji picker with 7 emojis) on channel messages
- **DM actions**: edit, delete, reactions on direct messages with same patterns as chat
- **News edit/delete**: edit button (own posts, 30 min, registered users), delete with confirmation, ComposeView edit mode via `?edit=<msgId>` route parameter
- **Notifications page**: new `/notifications` route with type icons (mention, reply, follow, DM), 30s polling, click-to-navigate
- **Moderation**: report button in chat context menu and news detail, trust score display on user profiles
- **Settings sync**: encrypted upload/download of user preferences (theme, lang, sounds, compact, fontSize) using HKDF + AES-256-GCM
- **Data export**: download account data as JSON file from settings
- **i18n**: 38 new translation keys across all 7 locales (EN, DE, ES, PT, JA, ZH, RU)
- WebSocket handling for ChatEdit and ChatDelete events with optimistic local updates
- Reaction badges display below messages showing emoji + count

### Changed

- Chat messages now show hover action buttons (reply, react, edit, delete) instead of just reply
- Sidebar now includes Notifications nav item for authenticated users
- ComposeView supports edit mode with pre-filled fields from existing post

## [0.19.13] - 2026-04-02

### Removed
- **Debug diagnostics from Settings** — removed L2 device address display,
  device mapping failure warning, and error detail text that were added during
  K5 device mapping debugging. Cleaned up unused imports and CSS classes.

## [0.19.9] - 2026-04-02

### Fixed
- **Admin dashboard hidden for channel owner** — `isOwner()` relied on finding the
  user in the members list with role `"creator"`, but channels created via chain
  scanner never added the creator as a member. Now uses `channel.creator` field
  from channel detail response instead.
- **Missing `nav_back` i18n key** — added "Back" translation across all 7 locales.

## [0.19.12] - 2026-04-02

### Fixed
- **K5 device registration: device-signed fallback** — when `signMessage`
  fails (K5 mobile browser doesn't support it), the device key now signs the
  claim itself. The L2 node accepts device-signed claims if the wallet is a
  registered on-chain user. Combined with the server-side fallback in v0.9.6,
  this enables full cross-device sync on K5 mobile.

## [0.19.11] - 2026-04-02

### Fixed
- **K5 mobile wallet device registration failing** — `signMessage` was called
  on `window.kleverWeb` but the Klever wallet provider API exposes it on
  `window.klever` instead. K5's browser injects `window.klever` for wallet
  operations. Now tries `window.klever.signMessage()` first, falls back to
  `window.kleverWeb.signMessage()`. This fixes device→wallet registration,
  which fixes private channel sync, DM sync, and bookmark sync on K5 mobile.
- Extension detection now checks both `window.kleverWeb` and `window.klever`.
- Added device mapping status and L2 address display in Settings for debugging.

## [0.19.8] - 2026-04-02

### Fixed
- **Sidebar flickering on auto-refresh** — channel list no longer flashes a loading
  state during background polling. Loading fallback only shows on initial load.
- **Channel delete confirm not i18n'd** — replaced hardcoded English string with
  `channel_delete_confirm` translation key across all 7 locales.

## [0.18.1] - 2026-04-02

### Changed
- **Compact reaction picker** — reactions no longer show all 4 buttons by default.
  Shows a single greyed-out thumbs-up; clicking opens a popup to select a reaction.
  Only reactions with counts > 0 are displayed. Saves row space on news posts.
  Extracted shared `ReactionPicker` component used in both feed and detail views.

## [0.18.0] - 2026-04-01

### Fixed
- **DM send handler** — now uses `buildDirectMessage` to create a proper signed
  envelope instead of passing raw text to `sendDm`. Messages are correctly
  serialized as DirectMessage envelopes with conversation_id.
- **DM conversation list** — field names aligned with SDK types (`conv.peer`
  instead of `conv.peer_address`). Typed with `DmConversation` instead of `any`.
- **Mark-as-read on conversation open** — calls `client.markDmRead()` when
  entering a DM conversation to clear unread badges.

## [0.17.0] - 2026-04-01

### Added
- **Unread message badges** on sidebar channels. Polls server every 30s
  for per-channel unread counts. Total unread shown on collapsed channels
  heading. Channels marked as read when entering the chat view.
  Synced across devices via L2 node read-state storage.

## [0.16.0] - 2026-04-01

### Added
- **Chat improvements:**
  - 3-line textarea instead of single-line input (Enter sends, Shift+Enter newline)
  - Cursor focus returns to input after sending
  - Emoji picker (😊 button) with categorized standard emojis, inserts at cursor position
  - Messages show author avatar + display name + verified badge instead of wallet address
  - Optimistic local message display — sent messages appear instantly before server confirmation
- `media_hint` i18n key showing allowed file types and max size below attach button.

## [0.15.0] - 2026-04-01

### Added
- **Media attachment rendering** — images display inline in news posts,
  thread view, and comments. Non-image attachments show as download links.
  Thumbnails used when available. Images clickable to open full size.
- Payload decoder now extracts `attachments` array from MessagePack payloads.

### Fixed
- Payload decoding optimized — single decode per post/comment instead of
  5 separate decodes for title/content/tags/attachments.

## [0.14.0] - 2026-04-01

### Changed
- **Sidebar reorganized** — now contains: News, Channels (collapsible,
  default collapsed), Messages, Bookmarks, Search, Settings. Active view
  is highlighted.
- **Toolbar simplified** — removed search/bookmarks/settings icons. Profile
  shows avatar + display name + verified badge instead of wallet address.
- **Channels collapsible** — click the arrow to expand/collapse the channel
  list. Default collapsed to save space.

## [0.13.1] - 2026-04-01

### Added
- **Mobile responsive** — sidebar auto-collapses on screens ≤768px, opens as
  overlay below toolbar with shadow, auto-closes after navigation. Toolbar
  hides brand and shrinks nav/buttons on mobile. News action buttons wrap to
  second line. Profile address uses `overflow-wrap: anywhere`.

## [0.13.0] - 2026-04-01

### Changed
- **Dark theme is now the default** — `:root` uses dark colors, preventing
  flash of light theme in browsers that don't report `prefers-color-scheme`.
- **Profile cache with TTL** — populated profiles expire after 5 min, empty
  (not-found) profiles after 30 sec. Prevents stale profile data display.
- **Removed K5 wallet connect** — only Klever Extension connect remains,
  renamed to generic "Connect Wallet".

## [0.12.2] - 2026-04-01

### Fixed
- **Reverted toolbar/sidebar redesign** that broke desktop and mobile layouts.
  Restored v0.11.0 toolbar (nav tabs + wallet button) and sidebar (channels +
  DMs). Kept dark theme as default and profile cache TTL fix.

## [0.12.1] - 2026-04-01

### Fixed
- Mobile layout: removed `min-width: 360px` that caused horizontal overflow,
  added `overflow-x: hidden` and proper padding for all page views on narrow
  screens. Main content area now has `min-width: 0` to prevent flex overflow.

## [0.12.0] - 2026-04-01

### Changed
- **Toolbar redesign** — stripped down to hamburger menu + app name + profile
  avatar/name/checkmark. All navigation moved to sidebar.
- **Sidebar restructured** — now contains: News, Channels (collapsible),
  Messages, Bookmarks, Search, Settings. Channels section can be collapsed
  to save space when there are many.
- **Dark theme is now the default** — `:root` defaults to dark instead of
  light, preventing flash of light theme in browsers that don't report
  `prefers-color-scheme` (e.g., in-app wallet browsers).
- **Removed K5 wallet connect** — only Klever Extension connect remains,
  renamed to generic "Connect Wallet".
- **Profile cache with TTL** — cached profiles now expire (5 min for
  populated, 30 sec for not-found) to prevent stale data after profile
  updates.

## [0.11.0] - 2026-04-01

### Added
- **Mobile responsive design** — sidebar auto-collapses on screens ≤768px,
  opens as overlay with shadow. Toolbar hides brand text and shrinks on
  mobile. News action buttons wrap instead of overflowing. Profile address
  wraps correctly instead of breaking character-by-character.
- Sidebar auto-closes after navigation on mobile.

## [0.10.2] - 2026-04-01

### Changed
- Profile page simplified — all data fetched by wallet address (L2 node
  resolves identity server-side). Removed dual device-key/wallet-address
  profile fetching logic.

## [0.10.1] - 2026-04-01

### Fixed
- Profile posts now match both wallet address and L2 device key, so posts
  show up correctly for Klever Extension users.

## [0.10.0] - 2026-04-01

### Added
- **Media attachments** — new `MediaUpload` component enables file uploads
  (images, video, audio, documents up to 10 MB) for both news posts and
  thread comments. Files are uploaded to IPFS via the L2 node and attached
  as `Attachment` objects in the envelope payload.
- Client-side self-repost prevention with clear error message ("You cannot
  repost your own post") instead of relying on the server-side rejection.

### Changed
- Action error messages (reactions, reposts, bookmarks) are now displayed
  as a visible banner with a left border accent instead of tiny text.

## [0.9.1] - 2026-04-01

### Changed
- Comments button on news cards is now visually muted when a post has no
  comments, highlighted when it does.
- Removed 😂 (Funny) reaction from the predefined reaction set.

## [0.9.0] - 2026-04-01

### Added
- **News thread view** — new `NewsDetailView` page at `#/news/:msgId` showing
  the full post with all comments in a threaded layout. Authenticated users can
  post comments and reply to specific comments with a reply-to indicator.
- **Comment count on news feed** — each news card now shows a comment count
  button that links directly to the thread view. Post titles are also clickable.
- **Bookmarks show full content** — bookmarks page now decodes and displays
  actual post title, content, and author profile instead of placeholder text.
  Cards are clickable and navigate to the post's thread view. Added remove
  bookmark button.
- Shared utility modules (`lib/profile.ts`, `lib/news-utils.ts`) for profile
  caching with in-flight deduplication and common news helpers, eliminating
  code duplication across views.
- i18n keys for thread/comment UI across all 7 languages (en, de, es, pt,
  ja, zh, ru).

### Fixed
- Bookmarks and comment posting now use SolidJS `refetch()` instead of
  `window.location.reload()`, preserving client-side state.
- Profile signal type in `NewsCard` now includes `verified` field.

## [0.8.0] - 2026-04-01

### Added
- **Device-to-wallet identity mapping** — when connecting via Klever Extension,
  the web app now registers the local device key on the L2 node under the
  wallet address. All messages/data from this device are indexed under the
  wallet identity. Uses wallet-signed claim via `window.kleverWeb.signMessage()`.
  Registration is cached in localStorage to avoid re-registration on page reload.
  Falls back gracefully if the node is unreachable.
- `signer.walletAddress` is restored on app startup for extension/K5 sessions.

## [0.7.5] - 2026-04-01

### Added
- **Wallet section in Settings** — shows connected wallet address and source,
  with links to "My Profile" and "Wallet Settings" (where disconnect lives).
  Shows "Connect Wallet" button when not connected.

## [0.7.7] - 2026-04-01

### Fixed
- **On-chain registration used wrong public key** — was passing the device
  key's public key to the SC register endpoint instead of the Klever Extension
  wallet's public key. Now decodes the bech32 wallet address to extract the
  actual 32-byte Ed25519 public key for registration.

## [0.7.6] - 2026-04-01

### Fixed
- **Wallet source not restored on reload** — `walletSource` was missing from
  the Settings interface, causing `getSetting('walletSource')` to always return
  undefined. Added to settings schema.
- **CSS selector injection** — `scrollToMessage` now uses `CSS.escape()` to
  sanitize msg_id before interpolating into querySelector
- **Chat auto-scroll** — only scrolls to bottom when user is near the bottom
  or on first load, no longer interrupts reading history
- **WalletButton race** — null-safe address check prevents navigate to `/user/null`
- **Performance** — `allMessages` and `msgById` wrapped in `createMemo` to avoid
  redundant dedup/sort/map-building on every render access

## [0.7.5] - 2026-04-01

### Fixed
- **CRITICAL: Auth signatures broken** — Vite was resolving `@noble/ed25519`
  v1.7.5 from `~/node_modules/` instead of v2.3.0 that the SDK was built with.
  v1.x produces incompatible signatures, causing all authenticated API calls
  (messages, profile, bookmarks, reactions) to fail with 401. Fixed by adding
  `@noble/ed25519` v2.3.0 as a direct dependency and aliasing in vite.config.ts.
- Wallet disconnect now redirects to news, prevents null address crash
- Settings page shows wallet section with profile/wallet links

## [0.7.4] - 2026-04-01

### Fixed
- **Profile data mismatch with Klever Extension** — profile updates were stored
  under the device key address but the profile page fetched from the extension
  address. Added `l2Address` signal tracking the device signing key. Profile
  page now fetches L2 data from the device key address when using the extension.
  Shows "L2 signing key" hint when addresses differ.

## [0.7.3] - 2026-04-01

### Fixed
- Avatar upload error now shows the actual API error detail instead of a
  generic "not available" message, for better debugging

## [0.7.2] - 2026-04-01

### Fixed
- **Wallet address persistence** — Klever Extension address was lost on page
  reload (initAuth restored the built-in device key address instead). Now
  persists walletSource and walletAddress to localStorage and restores them
  on startup. Fixes wrong address on profile, missing verified badge, and
  verify button still showing after successful registration.
- **SC register call format** — base64-encoded txData, hex-encoded public key
  string for the ManagedBuffer(64) check in the smart contract

## [0.7.1] - 2026-04-01

### Added
- **On-chain verified badge** — purple checkmark shown next to usernames on
  profiles and news posts when the user has registered on the Klever blockchain
  (public_key present in user record from chain scanner)
- **Verify On-Chain button** — own profile shows "Verify On-Chain" button when
  Klever Extension is available and user isn't registered yet. Calls registerUser
  SC endpoint (requires deployed smart contract).
- **Clickable bio URLs** — URLs in profile bios are now rendered as links that
  open in a new tab
- **Chat auto-scroll** — chat view auto-scrolls to the latest message when
  messages load or new messages arrive

## [0.7.0] - 2026-04-01

### Added
- **PWA Support** — manifest.json, service worker (cache-first for app shell,
  network-first for API), apple-mobile-web-app meta tags. App can now be
  installed as a standalone web app on mobile and desktop.
- **Concept-3 logo** — official Ogmara monogram used as favicon (SVG) and
  PWA icon (512px PNG)
- **Profile Editing** — connected users can edit their display name, bio, and
  upload a profile image from their own profile page
- **My Profile navigation** — clicking the wallet button in the toolbar now
  navigates to your own profile page (instead of wallet settings)

### Fixed
- **Search auto-execute** — navigating to search with a query param (e.g. from
  clicking a hashtag) now automatically runs the search
- **Search filtering** — all searches now filter client-side on post content,
  title, author, and tags. Hashtag searches match against decoded payload tags
  and content. Previously the L2 node ignored the tag param and returned all posts.

## [0.6.3] - 2026-04-01

### Changed
- **Tipping uses direct KLV transfer** — tip now sends KLV directly from the
  user's wallet to the recipient (type 0 Transfer) instead of going through
  the smart contract. Note is sent as a base64-encoded memo. Can be upgraded
  to SC-based tip with on-chain attribution when the contract is deployed.

## [0.6.2] - 2026-04-01

### Fixed
- **Klever Extension TX format** — smart contract invocations now use the
  correct `{ type: 63, payload: { address, scType, data, callValue } }` format
  matching the actual Klever Extension API. Was using a wrong proto-based format
  that caused 400 Bad Request on transaction send.
- `broadcastTransaction` (singular) instead of `broadcastTransactions` (plural)
- `callValue.KLV` now passed as string (extension expects string, not number)

## [0.6.1] - 2026-04-01

### Added
- **Smart contract address from node** — fetches `contract_address` from
  `/api/v1/network/stats` on startup, eliminating the need for env vars.
  Tipping, registration, and other on-chain operations now work automatically
  when the L2 node has `klever.contract_address` configured.

### Fixed
- Reply quote blocks now resolve from MessagePack payload `reply_to` field
  (Uint8Array handling was broken — `Array.isArray` returns false for typed arrays)
- Reply previews show even when original message is not in loaded batch
- Chat input auto-focuses on channel switch, after send, and on reply click
- Wallet address no longer wraps to two lines
- DM conversations 405 error eliminated (endpoint call disabled until L2 node
  implements it)

## [0.6.0] - 2026-04-01

### Added

- **User Profiles in News Feed** — news posts now show username + small avatar
  instead of raw wallet address; fetched from L2 node with in-memory cache
- **Clickable Hashtags** — hashtags in message content and news posts are now
  clickable, navigating to search results filtered by that tag
- **News Post Tags** — decoded tags from payload shown as clickable badges
  below post content
- **Date Separators in Chat** — messages grouped by day with "Today",
  "Yesterday", or full date labels between message groups
- **Chat Auto-Refresh** — 15-second polling fallback alongside WebSocket for
  reliable message delivery
- **Testnet/Mainnet Indicator** — status bar shows network badge (yellow for
  testnet, green for mainnet) from node stats API; also shown in node info dialog
- **Action Error Feedback** — bookmark, repost, and reaction failures now show
  inline error messages instead of failing silently

### Changed

- **Default View** — app now opens to News feed instead of Chat on first load
- **Responsive Layout** — on screens wider than 1440px, app caps at 80% width
  and centers; minimum width of 360px prevents layout breakage on small screens
- **Text Formatting** — newlines in news posts and chat messages now render as
  line breaks (were previously collapsed to single line)
- **Timestamps** — all timestamps (news, chat, search) now use the user's local
  timezone; chat shows time only, news shows date + time for older posts
- **Search** — now does client-side text filtering on post content, title, and
  author; hashtag queries (#tag) use server-side tag filtering for efficiency
- **Chat Message Ordering** — messages sorted chronologically (oldest first)
  with deduplication
- **Reactions** — now initialize from server-provided reaction_counts and show
  active state when count > 0

### Fixed

- Search returning all posts regardless of query (was passing free text to
  tag-only API parameter)
- News post content displayed as single line (newlines not rendered)
- Chat messages not in chronological order

## [0.5.0] - 2026-03-31

### Added

- **Wallet Management** — full browser wallet with IndexedDB + SubtleCrypto vault
  - Create new wallet (Ed25519 keypair generation)
  - Import wallet from hex private key
  - AES-256-GCM encrypted key storage with PBKDF2 passphrase derivation
  - Private key reveal with security warning
  - Wallet disconnect and wipe
- **Klever Extension Integration** — on-chain features via browser extension
  - Auto-detection with polling on page load
  - User registration on Ogmara smart contract (~4.4 KLV)
  - On-chain channel creation (~4.8 KLV)
  - KLV tipping to message/post authors
  - Device delegation and revocation
  - Governance voting
  - Smart contract TX builder (type 63 InvokeContract)
- **K5 Mobile Wallet** — deep link flow for mobile browser delegation
  - Device keypair generation + klever:// deep link
  - Delegation callback handling
  - Mobile browser detection
- **Authentication System** — reactive Solid.js auth state
  - Module-level signals for global auth state
  - Automatic signer attachment to API client
  - Auth guards on all write operations (chat, news, reactions, DMs)
  - Three wallet sources: built-in, Klever Extension, K5 delegation
- **Hash-Based URL Router** — proper URL routing replaces state-based nav
  - All views are now linkable (#/chat, #/news, #/dm, #/user, etc.)
  - Route parameters for channels, users, conversations
  - Query parameter support for search
  - Browser back/forward navigation
- **WebSocket Real-Time Updates** — live message delivery
  - Channel message subscription with auto-reconnect
  - DM real-time updates
  - Event handler registration with cleanup
- **Chat Messaging** — fully functional message sending
  - Send messages with auth (signed envelopes via SDK)
  - Reply-to support with preview
  - Real-time message append via WebSocket
  - Auth prompt for unauthenticated users
- **News Posting** — create and publish news posts
  - ComposeView with title, content, tags
  - Auth-gated publishing
  - Redirect to feed after posting
- **Direct Messages** — full DM system
  - DmListView with conversation list and unread badges
  - DmConversationView with real-time messaging
  - New conversation by entering klv1 address
  - Own/peer message styling (left/right bubbles)
- **User Profiles** — view any user's profile
  - Avatar, display name, bio, address display
  - Post listing (filtered from news feed)
  - Follower/following counts
  - Follow/unfollow with auth guard
  - DM and tip action buttons
- **Search** — multi-type search
  - Search posts by tag via API
  - Search channels by name/slug (client-side filter)
  - Navigate to user profile by entering klv1 address
  - Mixed results display (channels + posts)
- **Toolbar Updates** — route-based navigation with active indicators
  - Chat, News, Messages tabs with active state highlighting
  - WalletButton component shows connection status
  - Search and bookmarks quick-access buttons
- **Sidebar Updates** — DM conversations + channel creation
  - DM conversation list with unread badges
  - Channel creation shortcut
  - Connect wallet prompt for unauthenticated users
- **Russian Language** — 7th language added to all apps
  - Full translation of all 130+ keys for web and mobile
  - Language selector updated with Русский option
- **Tip Button** — KLV tipping on news posts (via Klever Extension)
- **Clickable Authors** — all author addresses link to user profiles

### Changed

- App.tsx rewritten with Switch/Match routing (replaces Show-based view switching)
- Toolbar uses route-based navigation instead of callback props
- Sidebar uses route-based navigation, shows DM conversations when authenticated
- ChatView wired to SDK sendMessage with auth guard and real-time updates
- NewsView reactions/bookmarks/reposts now require auth (redirect to wallet if not connected)
- index.tsx initializes auth, WebSocket, Klever detection, and K5 detection on startup

## [0.4.0] - 2026-03-30

### Added

- **Node Anchor Verification Badges** — green checkmark SVG badge for nodes
  that anchor L2 state on-chain
- `AnchorBadge` component — reusable inline badge with tooltip, renders
  checkmark for `active`/`verified` levels, nothing for `none`
- Anchor badges shown in NodeSelector dropdown next to each node
- Anchor badge shown in StatusBar connection indicator
- **Node Info Dialog** — click the connection indicator in the status bar to
  view detailed node information (status, verification level, anchoring since,
  last anchor age, peers, version)
- 17 new i18n keys across all 6 languages for anchor and node info labels

## [0.3.0] - 2026-03-30

### Added
- **Message Rendering**
  - FormattedText component — renders **bold**, *italic*, __underline__, `code`, ~~strikethrough~~
  - Auto-detected URLs rendered as clickable links (open in new tab)
  - Inline image display for IPFS attachments (png, jpg, gif, webp, svg)
  - Non-image attachments shown as downloadable file links
- **Node Selector**
  - NodeSelector dropdown in status bar with discovered nodes and ping times
  - Manual "Add custom node" input for when auto-discovery is unavailable
  - Auto-sorts by latency, persists user selection
- **Default Node**
  - Changed from localhost:41721 to node.ogmara.org

## [0.2.0] - 2026-03-30

### Added
- **News Engagement UI**
  - Reaction buttons on news cards (👍 👎 ❤️ 🔥 😂) with live counts
  - Repost button with visual feedback
  - Bookmark/save button with toggle state
  - NewsCard component extracted for reusability
- **Bookmarks View**
  - New BookmarksView page with saved post list
  - Added 'bookmarks' to app navigation
- **Chat Enhancements**
  - Reply preview in message list (reply_to_preview rendering)
  - Reply-to indicator above input with cancel button
  - Per-message reply button (appears on hover)
  - Pinned messages bar at top of channel
- **i18n**
  - Added 15+ new translation keys for engagement and channel admin features

## [0.1.0] - 2026-03-29

### Added
- SolidJS PWA with Vite build system
- Three-panel layout: sidebar (channels/DMs), main content, toolbar + status bar
- Responsive design: sidebar collapses < 768px, detail panel hides < 1024px
- Dark/light/system theme with CSS custom properties (design tokens per spec)
  - Theme applied before first paint (no flash)
  - Listens to OS theme changes in system mode
- Internationalization with i18next (6 languages at launch)
  - English, German, Spanish, Portuguese, Japanese, Chinese (Simplified)
  - Auto-detection from browser locale with fallback chain
  - 65+ translation keys per language
- Chat view with message list and input (Ogmara SDK integration)
- News feed view with card-based layout
- Settings view: language, theme, notifications, compact layout, node URL
- Sidebar: channel list from API, DM section placeholder
- Status bar with connection indicator and app version
- Local settings persistence via localStorage (per spec 06-frontend.md 4.1)
- Ogmara SDK client integration (shared instance via lib/api.ts)
- WCAG 2.1 AA focus indicators, reduced motion support
- Keyboard accessible UI elements with ARIA labels
