/**
 * Klever Extension bridge — detection, connection, and smart contract
 * transaction building for on-chain operations.
 *
 * Supports both Klever Browser Extension (desktop) and handles
 * the TypeScript interface for window.klever injection.
 *
 * On-chain operations: user registration, channel creation, tipping,
 * device delegation, governance voting.
 */

import { encodeTransferNote } from './transferNote';
import { ex } from './klever-explorer-links';
import { createTxGuard, type ChainTx } from './txGuard';
import { findChannel, readChannelType, registerChannel } from './channelOnChain';
import { t } from '../i18n/init';
import { createSignal } from 'solid-js';
import { DEVICE_PERMISSIONS_ALL, verifyDeviceDelegation, type DeviceDelegationProof } from '@ogmara/sdk';
import { publicKeyArg } from './contractKeyArg';
import { activeKeySpelling, isUnrevokedDelegation, waitForTransaction } from './contractTx';
import { getSetting } from './settings';
import { vaultGetSigner } from './vault';

// --- TypeScript declarations for Klever Extension ---

interface KleverProvider {
  api: string;
  node: string;
}

interface KleverWeb {
  /** Get the connected wallet address. */
  getWalletAddress(): Promise<string>;
  /** Sign a Klever transaction object. */
  signTransaction(tx: unknown): Promise<unknown>;
  /** Broadcast signed transactions to the network. */
  broadcastTransactions(txs: unknown[]): Promise<{ data?: { txsHashes?: string[] } }>;
  /** Broadcast a single signed transaction (older extension versions). */
  broadcastTransaction?(tx: unknown): Promise<{ txHash: string }>;
  /** Build a transaction from contract specs. */
  buildTransaction(contracts: unknown[], txData?: unknown[]): Promise<unknown>;
  /** Sign an arbitrary message. */
  signMessage(message: string): Promise<string>;
  /** Initialize the extension. */
  initialize(): Promise<void>;
  /** Network provider (must be set before initialize). */
  provider?: KleverProvider;
}

/** Klever wallet provider (injected by extension and K5 browser). */
interface KleverWallet {
  /** Sign an arbitrary message. Returns hex-encoded signature. */
  signMessage(message: string): Promise<string>;
  /** Validate a signed message. */
  validateSignature?(message: string, signature: string, address: string): Promise<boolean>;
}

declare global {
  interface Window {
    kleverWeb?: KleverWeb;
    klever?: KleverWallet;
  }
}

/**
 * Klever network provider URLs.
 * Set from L2 node stats (testnet or mainnet). Defaults to mainnet.
 */
// Initialize from the last-known network (persisted) so cold-load SC node
// discovery targets the right registry BEFORE we've reached any node to read
// its networkStats. Defaults to mainnet (the production registry).
let currentNetwork = getSetting('kleverNetwork') === 'testnet' ? 'testnet' : 'mainnet';
let kleverProvider: KleverProvider = currentNetwork === 'testnet'
  ? { api: 'https://api.testnet.klever.org', node: 'https://node.testnet.klever.org' }
  : { api: 'https://api.mainnet.klever.org', node: 'https://node.mainnet.klever.org' };

/**
 * Resolves once the network has been detected from the L2 node's
 * networkStats() at startup. Anything that needs the correct provider
 * URLs (e.g. connectExtension) should `await networkReady`.
 */
let resolveNetworkReady!: () => void;
export const networkReady: Promise<void> = new Promise((resolve) => {
  resolveNetworkReady = resolve;
});

/** Resolve networkReady with mainnet defaults when the L2 node is unreachable. */
export function resolveNetworkReadyFallback(): void {
  resolveNetworkReady();
}

/** Set the Klever network provider URLs (called after fetching node stats). */
export function setKleverNetwork(network: string): void {
  currentNetwork = network;
  // Persisting is NOT done here (web 0.88.0): the configured network is
  // pinned by `decideNodeNetwork` (clientNetwork.ts) and never follows a node.
  if (network === 'testnet') {
    kleverProvider = {
      api: 'https://api.testnet.klever.org',
      node: 'https://node.testnet.klever.org',
    };
  } else {
    kleverProvider = {
      api: 'https://api.mainnet.klever.org',
      node: 'https://node.mainnet.klever.org',
    };
  }
  // Re-pin the contract for the new network. This runs AFTER
  // `setContractAddress` at startup (index.tsx sets the address first, then
  // the network), so without it the client would hold the pin for whatever
  // network it defaulted to rather than the one the node is actually on.
  repinContractForNetwork();
  resolveNetworkReady();
}

// --- Signals ---

const [kleverAvailable, setKleverAvailable] = createSignal(false);
const [kleverConnecting, setKleverConnecting] = createSignal(false);

export { kleverAvailable, kleverConnecting };

/**
 * Set by auth.ts whenever the active wallet source changes. When true, all
 * on-chain SC calls below sign directly with the vault's WalletSigner via
 * the Klever node's public REST API (same approach as desktop/mobile) rather
 * than routing through window.kleverWeb — a built-in wallet is its own
 * signer and must never depend on the browser extension being installed.
 */
let builtinWalletActive = false;
export function setBuiltinWalletActive(active: boolean): void {
  builtinWalletActive = active;
}

// --- Detection ---

/** Detect the Klever Extension or K5 wallet browser. Polls for up to 3 seconds. */
export function detectKleverExtension(): void {
  if (window.kleverWeb || window.klever) {
    setKleverAvailable(true);
    return;
  }
  // Extension may inject after DOMContentLoaded — poll briefly
  let attempts = 0;
  const interval = setInterval(() => {
    if (window.kleverWeb || window.klever) {
      setKleverAvailable(true);
      clearInterval(interval);
    } else if (++attempts >= 6) {
      clearInterval(interval);
    }
  }, 500);
}

// --- Connection ---

/** Connect to the Klever Extension. Returns the wallet address. */
export async function connectExtension(): Promise<string> {
  if (!window.kleverWeb) {
    throw new Error('Klever Extension not available');
  }
  setKleverConnecting(true);
  try {
    // Wait for the L2 node's network detection to complete before talking to
    // the extension. Otherwise we race against the startup networkStats()
    // call and may initialize the extension with mainnet provider URLs while
    // the L2 node is on testnet — the resulting wallet signatures are then
    // rejected by the L2 node and device registration fails with 500.
    let timeoutId: ReturnType<typeof setTimeout>;
    await Promise.race([
      networkReady,
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('Network detection timed out — L2 node may be unreachable')), 10_000);
      }),
    ]).finally(() => clearTimeout(timeoutId!));
    window.kleverWeb.provider = kleverProvider;
    await window.kleverWeb.initialize();
    return await window.kleverWeb.getWalletAddress();
  } finally {
    setKleverConnecting(false);
  }
}

// --- Smart Contract Transactions ---

/**
 * The canonical Ogmara KApp address per network, PINNED in the client.
 *
 * These must never be taken on the connected node's word. The node is chosen
 * by the user and anyone may run one, so trusting it to name the contract lets
 * a hostile operator point `register` at a contract they control — and since
 * that call now carries a real KLV payment, the fee would go to them with no
 * refund. Before the fee existed the worst case was a failed zero-value call,
 * which is why the node's value was accepted unconditionally until now.
 */
const PINNED_CONTRACTS: Record<string, string> = {
  testnet: 'klv1qqqqqqqqqqqqqpgq0ja2j7xwz843ryfsk9vlz6xzsaak590h6pgq7nwr02',
  mainnet: 'klv1qqqqqqqqqqqqqpgq8c9yag9vuc2pe64fwvqsq9e8ul8w5zuglf5qfgh7z3',
};

/**
 * Ogmara KApp smart contract address. An explicit env override wins (for
 * local/dev contracts); otherwise the pin for the current network.
 */
let scAddress =
  (import.meta as any).env?.VITE_OGMARA_CONTRACT_ADDRESS ||
  PINNED_CONTRACTS[currentNetwork] ||
  '';

/** True when `scAddress` is a client-pinned address rather than node-supplied. */
let scAddressPinned = Boolean(scAddress);

/**
 * Record the contract address the connected node reports.
 *
 * ADVISORY ONLY when a pin exists: a mismatch is refused and the pin is kept,
 * because the node does not get to choose where the user's money goes. The
 * node's value is adopted only when no pin and no env override apply at all
 * (an unknown/dev network), and in that case payable calls are blocked
 * outright — see `invokeContract`.
 */
export function setContractAddress(address: string): void {
  if (!address) return;
  const pin = (import.meta as any).env?.VITE_OGMARA_CONTRACT_ADDRESS || PINNED_CONTRACTS[currentNetwork];
  if (pin) {
    if (address !== pin) {
      console.warn(
        '[Klever SC] node reported a different contract address than the pinned one; ignoring it.',
        { reported: address, pinned: pin },
      );
    }
    scAddress = pin;
    scAddressPinned = true;
    return;
  }
  scAddress = address;
  scAddressPinned = false;
}

/** Whether the active contract address is client-pinned. */
export function isContractAddressPinned(): boolean {
  return scAddressPinned;
}

/**
 * Re-resolve the pinned contract after the network changes. An explicit env
 * override always wins; otherwise the pin for the now-current network.
 */
function repinContractForNetwork(): void {
  const pin =
    (import.meta as any).env?.VITE_OGMARA_CONTRACT_ADDRESS || PINNED_CONTRACTS[currentNetwork];
  if (pin) {
    scAddress = pin;
    scAddressPinned = true;
  }
}

/** Broadcast a signed TX — handles both extension API versions. */
async function broadcast(signedTx: unknown): Promise<string> {
  const kw = window.kleverWeb!;
  if (kw.broadcastTransactions) {
    const result = await kw.broadcastTransactions([signedTx]);
    return result?.data?.txsHashes?.[0] ?? '';
  }
  if (kw.broadcastTransaction) {
    const result = await kw.broadcastTransaction(signedTx);
    return result.txHash;
  }
  throw new Error('No broadcast method available on Klever Extension');
}

interface ScInvokeParams {
  functionName: string;
  args: string[];
  /** KLV amount to send in atomic units (1 KLV = 1_000_000). */
  value?: number;
  /** The wallet connected in the app: only it may sign and pay. */
  wallet: string;
}

// --- Vault-based transaction building (built-in wallet, no extension) ---

function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  // Not cleared: it bounds reading the body too. Aborting a finished request does nothing.
  setTimeout(() => controller.abort(), 15_000);
  return fetch(url, { ...init, signal: controller.signal });
}

/** Minimum 2 seconds between TX submissions. */
let lastTxTime = 0;
function checkTxRateLimit(): void {
  const now = Date.now();
  if (now - lastTxTime < 2000) {
    throw new Error('Please wait a moment before sending another transaction');
  }
  lastTxTime = now;
}

/** One transaction at a time: a second one would get the same nonce. */
let txInFlight = false;

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error('Invalid hex string');
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}

/** Parse Klever node error responses into user-friendly messages. */
function parseKleverError(rawText: string, status: number): string {
  const lower = rawText.toLowerCase();
  if (lower.includes('insufficient') || lower.includes('balance') || lower.includes('not enough')) {
    return 'Insufficient KLV balance for this transaction';
  }
  if (
    lower.includes('nil address')
    || lower.includes('getexistingaccount')
    || lower.includes('account not found')
    || lower.includes('account was not found')
    || status === 404
  ) {
    return 'Account not found on-chain. Send KLV to this address first.';
  }
  if (lower.includes('nonce')) {
    return 'Nonce mismatch — try again in a few seconds';
  }
  if (lower.includes('signature')) {
    return 'Signature verification failed';
  }
  try {
    const parsed = JSON.parse(rawText);
    const msg = parsed?.error || parsed?.data?.error || parsed?.message;
    if (msg) return String(msg).slice(0, 200);
  } catch { /* not JSON */ }
  return rawText.slice(0, 200) || `Transaction failed (HTTP ${status})`;
}

/** Locally-tracked nonces so consecutive TXs in the same session don't collide
 *  with the API's ~4s indexing lag. */
const nonceCache: Record<string, { nonce: number; ts: number }> = {};

async function getAccountNonce(address: string): Promise<number> {
  const resp = await fetchWithTimeout(`${kleverProvider.api}/v1.0/address/${address}`);
  if (resp.status === 404) return 0;
  if (!resp.ok) throw new Error(`Failed to fetch account nonce (HTTP ${resp.status})`);
  const rawBody = await resp.text();
  let data: any;
  try { data = JSON.parse(rawBody); } catch { data = null; }
  const apiNonce: number = data?.data?.account?.nonce ?? data?.data?.account?.Nonce ?? 0;

  const cached = nonceCache[address];
  if (cached && cached.ts > Date.now() - 30_000) {
    return Math.max(apiNonce, cached.nonce + 1);
  }
  return apiNonce;
}

function recordUsedNonce(address: string, nonce: number): void {
  nonceCache[address] = { nonce, ts: Date.now() };
}

/** Looks a transaction up by hash; null only when the chain index says it does not have it. */
async function lookupTx(txHash: string): Promise<ChainTx | null> {
  const resp = await fetchWithTimeout(`${kleverProvider.api}/v1.0/transaction/${txHash}`);
  if (resp.status === 404) return null;
  const tx = resp.ok ? (await resp.json())?.data?.transaction : null;
  if (!tx) throw new Error(`transaction lookup failed (HTTP ${resp.status})`);
  return tx;
}

/** The message with the transaction's explorer page, so it can be checked. */
function withTxLink(text: string, txHash: string): string {
  return `${text}\n${ex.tx(txHash)}${currentNetwork === 'testnet' ? '&network=testnet' : ''}`;
}

const txGuard = createTxGuard({
  lookup: lookupTx,
  unknownText: (hash) => withTxLink(t('tx_unknown'), hash),
  earlierText: (hash) => withTxLink(t('tx_earlier_done'), hash),
  store: localStorage,
});

function requireVaultSigner() {
  const signer = vaultGetSigner();
  if (!signer) throw new Error('Wallet not available — unlock your vault first');
  return signer;
}

/**
 * Build, sign, and broadcast a transaction directly via the Klever node's
 * public REST API, signed with the built-in vault's Ed25519 key. Mirrors
 * desktop/mobile's standalone signer — no browser extension involved.
 *
 * Flow: POST /transaction/send (unsigned TX) -> /transaction/decode (hash)
 * -> Ed25519-sign the hash -> POST /transaction/broadcast.
 */
async function buildSignBroadcastViaVault(
  contracts: Array<{ type: number; payload: Record<string, unknown> }>,
  data?: string[],
): Promise<string> {
  if (txInFlight) throw new Error('A transaction is already in progress');
  checkTxRateLimit();
  txInFlight = true;
  try {
    return await broadcastViaVault(contracts, data);
  } finally {
    txInFlight = false;
  }
}

async function broadcastViaVault(
  contracts: Array<{ type: number; payload: Record<string, unknown> }>,
  data?: string[],
): Promise<string> {
  const signer = requireVaultSigner();
  const nodeBase = kleverProvider.node;

  const kleverContracts = contracts.map((c) => ({
    ...c.payload,
    contractType: c.type,
  }));
  const senderAddr = signer.walletAddress || signer.address;
  const guardKey = `${kleverProvider.api}|${senderAddr}`;
  const usedNonce = await txGuard.nonceFor(guardKey, () => getAccountNonce(senderAddr));
  const sendBody: Record<string, unknown> = {
    type: contracts[0].type,
    sender: senderAddr,
    nonce: usedNonce,
    contracts: kleverContracts,
  };
  if (data && data.length > 0) {
    sendBody.data = data;
  }

  const sendResp = await fetchWithTimeout(`${nodeBase}/transaction/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(sendBody),
  });
  const sendText = await sendResp.text().catch(() => '');
  let sendData: any;
  try { sendData = JSON.parse(sendText); } catch { sendData = null; }

  const rawTx = sendData?.data?.result;
  // A refused call comes back as HTTP 400 WITH a transaction that has no fees.
  // Signing that one only hides the contract's reason behind a fee error.
  if (!sendResp.ok || (!rawTx?.RawData && !rawTx?.rawData)) {
    if (!sendResp.ok || sendData?.error) {
      // Only the reason: the transaction next to it contains words like "Nonce".
      const reason = sendData?.error ? JSON.stringify({ error: sendData.error }) : sendText;
      throw new Error(parseKleverError(reason, sendResp.status));
    }
    throw new Error('Node did not return a transaction to sign');
  }

  let txHash = sendData?.data?.txHash || '';
  if (!txHash) {
    const decodeResp = await fetchWithTimeout(`${nodeBase}/transaction/decode`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rawTx),
    });
    if (decodeResp.ok) {
      const decodeData = await decodeResp.json();
      txHash = decodeData?.data?.tx?.hash || '';
    }
  }
  if (!txHash) {
    throw new Error('Could not obtain TX hash for signing');
  }

  const hashRawBytes = hexToBytes(txHash);
  const sigBytes = await signer.signRawHash(hashRawBytes);
  const sigBase64 = btoa(String.fromCharCode(...sigBytes));

  rawTx.Signature = [sigBase64];
  // The answer can get lost although the transaction was accepted: see txGuard.ts.
  const broadcastHash = await txGuard.broadcast(
    guardKey,
    usedNonce,
    txHash,
    async () => {
      const resp = await fetchWithTimeout(`${nodeBase}/transaction/broadcast`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tx: rawTx }),
      });
      return { ok: resp.ok, status: resp.status, text: await resp.text() };
    },
    (text, status) => new Error(parseKleverError(text, status)),
  );

  // Track the nonce we used so consecutive TXs don't collide
  recordUsedNonce(senderAddr, usedNonce);
  return broadcastHash;
}

async function invokeContractViaVault(params: ScInvokeParams): Promise<string> {
  if (!scAddress) {
    throw new Error('Smart contract address not configured');
  }
  requireBuiltinWallet(params.wallet);
  const callData = [params.functionName, ...params.args].join('@');
  const payload: Record<string, unknown> = {
    scType: 0, // InvokeContract
    address: scAddress,
    // MUST be a JSON number. The Klever node refuses a string at JSON decode
    // ("cannot unmarshal string into Go struct field
    // SmartContractRequest.callValue of type int64") — verified against live
    // testnet on BOTH the extension and direct-RPC signing paths. An empty
    // `{}` is correct when no value is attached, which is why this went
    // unnoticed: no payable SC call had ever shipped (`sendTip` builds a
    // type-0 transfer, not an invoke), so `value` was never set.
    callValue: params.value ? { KLV: params.value } : {},
  };
  return buildSignBroadcastViaVault([{ type: 63, payload }], [btoa(callData)]);
}

/** Refuse if the built-in wallet that would sign is not `wallet` (account switched meanwhile). */
function requireBuiltinWallet(wallet: string): void {
  const signer = requireVaultSigner();
  if ((signer.walletAddress || signer.address) !== wallet) {
    throw new Error('The active wallet changed; nothing was sent');
  }
}

/**
 * Make the extension ready to sign for `wallet`, or refuse. It signs with the
 * account selected in IT, which can differ from the one connected here: that
 * account would pay, and own what the transaction creates.
 */
async function requireExtensionWallet(wallet: string): Promise<KleverWeb> {
  const extension = window.kleverWeb;
  if (!extension) throw new Error('Klever Extension not available');
  // Set network provider and initialize before building TXs
  extension.provider = kleverProvider;
  await extension.initialize();
  if ((await extension.getWalletAddress()) !== wallet) {
    throw new Error('Another account is selected in the Klever Extension');
  }
  return extension;
}

/** Refuse a transaction that `wallet` does not send and pay (`RawData.Sender`: its public key, base64). */
function requireSender(tx: any, wallet: string): void {
  const sender = tx?.RawData?.Sender;
  let hex = '';
  try {
    hex = Array.from(atob(sender), (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  } catch { /* no readable sender: refused below */ }
  if (hex !== addressToPubkeyHex(wallet)) {
    throw new Error('Another account is selected in the Klever Extension');
  }
}

/**
 * Build, sign and broadcast through the extension, paid by `wallet` or not at
 * all. The transaction itself is checked, once before signing and once right
 * before it is sent, so this does not rely on which account the extension reports.
 */
async function sendViaExtension(wallet: string, contracts: unknown[], data?: unknown[]): Promise<string> {
  const extension = await requireExtensionWallet(wallet);
  const unsignedTx = await extension.buildTransaction(contracts, data);
  requireSender(unsignedTx, wallet);
  const signedTx = await extension.signTransaction(unsignedTx);
  requireSender(signedTx, wallet);
  return broadcast(signedTx);
}

/**
 * Build, sign, and broadcast a smart contract invocation via Klever Extension.
 * Returns the transaction hash.
 */
async function invokeContractViaExtension(params: ScInvokeParams): Promise<string> {
  if (!scAddress) {
    throw new Error('Smart contract address not configured');
  }

  // Encode function call: "functionName@hexArg1@hexArg2..." then base64
  const callData = [params.functionName, ...params.args].join('@');

  const payload: Record<string, unknown> = {
    scType: 0, // InvokeContract
    address: scAddress,
    // MUST be a JSON number. The Klever node refuses a string at JSON decode
    // ("cannot unmarshal string into Go struct field
    // SmartContractRequest.callValue of type int64") — verified against live
    // testnet on BOTH the extension and direct-RPC signing paths. An empty
    // `{}` is correct when no value is attached, which is why this went
    // unnoticed: no payable SC call had ever shipped (`sendTip` builds a
    // type-0 transfer, not an invoke), so `value` was never set.
    callValue: params.value ? { KLV: params.value } : {},
  };

  try {
    return await sendViaExtension(params.wallet, [{
      type: 63, // SmartContract
      payload,
    }], [btoa(callData)]);
  } catch (err: any) {
    const detail = err?.data?.error || err?.message || String(err);
    console.error('[Klever SC]', { scAddress, callData, payload, error: detail });
    throw new Error(detail);
  }
}

/**
 * Build, sign, and broadcast a smart contract invocation.
 * Routes to the vault's own signer for built-in wallets (no extension
 * required), or the Klever Extension when that's the active wallet source.
 */
async function invokeContract(params: ScInvokeParams): Promise<string> {
  // Never send money to a contract address the client did not pin. Reaching
  // here with an unpinned address means the node named the contract, and a
  // hostile node would simply name its own.
  if (params.value && !scAddressPinned) {
    throw new Error(
      'Refusing to send a payment to a contract address supplied by the node. ' +
        'No pinned Ogmara contract is configured for this network.',
    );
  }
  return builtinWalletActive
    ? invokeContractViaVault(params)
    : invokeContractViaExtension(params);
}

/** Decode a bech32 address (klv1... or ogd1...) to its 32-byte public key as hex. */
export function addressToPubkeyHex(address: string): string {
  // Verifies the bech32 CHECKSUM and the 32-byte length, not just the charset.
  // This decodes a node-supplied `operator_address` straight into calldata, so
  // a malformed value would otherwise be appended as a wrong-length argument
  // and revert the invoke on-chain — burning the user's network fee on every
  // attempt with nothing pointing at the node as the cause.
  const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  const lower = address.toLowerCase();
  const sep = lower.lastIndexOf('1');
  if (sep < 1) throw new Error('Invalid address: no separator');
  const hrp = lower.slice(0, sep);
  const dataPart = lower.slice(sep + 1);
  const values: number[] = [];
  for (const ch of dataPart) {
    const v = CHARSET.indexOf(ch);
    if (v === -1) throw new Error('Invalid address: bad character');
    values.push(v);
  }
  // polymod over hrp-expansion + data (checksum included)
  const expanded: number[] = [];
  for (const c of hrp) expanded.push(c.charCodeAt(0) >> 5);
  expanded.push(0);
  for (const c of hrp) expanded.push(c.charCodeAt(0) & 31);
  let chk = 1;
  for (const v of expanded.concat(values)) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GEN[i];
  }
  if (chk !== 1) throw new Error('Invalid address: bad checksum');

  // Drop the 6-symbol checksum, then regroup 5-bit values into bytes.
  const payload = values.slice(0, -6);
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  for (const v of payload) {
    acc = (acc << 5) | v;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  if (out.length !== 32) throw new Error('Invalid address: expected 32 bytes');
  return out.map((b) => b.toString(16).padStart(2, '0')).join('');
}

function stringToHex(str: string): string {
  return Array.from(new TextEncoder().encode(str))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function numberToHex(n: number): string {
  if (n === 0) return '00';
  const hex = n.toString(16);
  return hex.length % 2 === 0 ? hex : '0' + hex;
}

// --- On-Chain Operations ---

/** Options for {@link registerUser}. */
export interface RegisterOptions {
  /**
   * The on-chain registration fee in atomic units, as read live from
   * `GET /api/v1/registration/info`. Omit or pass 0 when registration is free.
   *
   * Never hard-code this: the fee is node-governance controlled and changes
   * with no client release.
   */
  feeAtomic?: number;
  /**
   * The node operator's wallet (`operator_address` from the same response).
   * That operator is credited a share of the fee for onboarding this user.
   *
   * Omit when the node reports `null` — the contract then routes the whole
   * fee to the protocol treasury. An ineligible address is NOT an error
   * on-chain either; it simply falls back to the treasury.
   */
  viaNode?: string;
}

/**
 * Register ("verify") a wallet on the Ogmara smart contract.
 *
 * Costs the Klever network fee (~11 KLV in kAppFee + bandwidth) PLUS the
 * on-chain registration fee, if governance has set one. Read the latter from
 * the connected node rather than assuming a value.
 *
 * @param wallet - The klv1 address that registers. Its own key is what gets
 *   stored; with an external wallet the app's signer is only a device key.
 */
export async function registerUser(
  wallet: string,
  opts: RegisterOptions = {},
): Promise<string> {
  // The SC expects a ManagedBuffer containing the 64-char hex string.
  // The VM's @ encoding decodes hex to raw bytes, so we hex-encode the
  // ASCII string so it arrives as 64 bytes (the hex chars themselves).
  const args = [stringToHex(addressToPubkeyHex(wallet))];
  // `via_node` is an OptionalValue tail argument, encoded by PRESENCE: append
  // it to credit a node, omit it entirely for the treasury. Sending an empty
  // argument would be a different value, not an absent one.
  if (opts.viaNode) args.push(addressToPubkeyHex(opts.viaNode));
  return invokeContract({
    functionName: 'register',
    args,
    wallet,
    // `|| undefined` so a 0 fee sends no callValue at all.
    value: opts.feeAtomic || undefined,
  });
}

/** Asks a view of the contract with one argument. Network and contract are read once, at the start. */
function contractView(): (funcName: string, argHex: string) => Promise<any> {
  const { node } = kleverProvider;
  const contract = scAddress;
  return async (funcName: string, argHex: string) => {
    const resp = await fetchWithTimeout(`${node}/vm/hex`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scAddress: contract, funcName, args: [argHex] }),
    });
    return resp.json();
  };
}

/** Who registered a channel slug, for the form's live check; null = nobody. Throws without a clear answer. */
export async function lookupChannelSlug(slug: string, wallet: string): Promise<{ id: number; mine: boolean } | null> {
  const found = await findChannel(stringToHex(slug), contractView());
  return found && { id: found.id, mine: found.creator === addressToPubkeyHex(wallet) };
}

export interface RegisteredChannel {
  id: number;
  /** Set when this wallet had registered the name before, and nothing was paid now. */
  registeredType?: 0 | 1;
}

/**
 * Register a public channel on chain, paid by `wallet`, and return its ID;
 * null when the account changed before anything was paid. The contract itself is asked for
 * the ID: a node can answer with another channel of the same name. See
 * channelOnChain.ts.
 */
export async function registerChannelOnChain(
  slug: string,
  channelType: number,
  wallet: string,
  sameAccount: () => boolean,
  onWaiting: () => void,
): Promise<RegisteredChannel | null> {
  const view = contractView();
  let paid = false;
  const id = await registerChannel({
    owner: addressToPubkeyHex(wallet),
    find: () => findChannel(stringToHex(slug), view),
    sameAccount,
    create: () => {
      paid = true;
      return invokeContract({
        functionName: 'createChannel',
        args: [stringToHex(slug), numberToHex(channelType)],
        wallet,
      });
    },
    wait: waitForTxResult,
    takenText: () => t('channel_name_taken'),
    pendingText: () => t('channel_not_confirmed'),
    onWaiting,
  });
  if (id === null || paid) return id === null ? null : { id };
  return { id, registeredType: readChannelType(await view('getChannelInfo', numberToHex(id))) };
}

/**
 * Send a KLV tip as a direct transfer to the recipient.
 * Uses type 0 (Transfer) — no smart contract needed.
 * When the SC is deployed, this can be upgraded to an SC call for on-chain attribution.
 * @param recipient - klv1... address of the recipient
 * @param _msgIdHex - unused for now (will be used for SC-based tip attribution)
 * @param _channelId - unused for now
 * @param note - Optional note (encoded as memo)
 * @param amountKlv - Tip amount in KLV
 * @param wallet - The connected wallet: it pays the tip
 */
export async function sendTip(
  recipient: string,
  _msgIdHex: string,
  _channelId: number,
  note: string,
  amountKlv: number,
  wallet: string,
): Promise<string> {
  const amountAtomic = Math.round(amountKlv * 1_000_000); // KLV has 6 decimal places
  const txData = note ? [encodeTransferNote(note)] : undefined;

  if (builtinWalletActive) {
    requireBuiltinWallet(wallet);
    return buildSignBroadcastViaVault(
      [{ type: 0, payload: { receiver: recipient, amount: amountAtomic, kda: 'KLV' } }],
      txData,
    );
  }

  // Build a direct KLV transfer (type 0)
  try {
    return await sendViaExtension(wallet, [{
      type: 0, // Transfer
      payload: {
        receiver: recipient,
        amount: amountAtomic,
        kda: 'KLV',
      },
    }], txData);
  } catch (err: any) {
    const detail = err?.data?.error || err?.message || String(err);
    console.error('[Klever Tip]', { recipient, amountAtomic, error: detail });
    throw new Error(detail);
  }
}

/**
 * Delegate signing authority to a device key on-chain: always every
 * permission and no expiry. A linked device acts with the wallet's full
 * identity on L2, and nodes (l2-node 0.158.0+) do not link a device whose
 * delegation is limited, so there is nothing narrower to offer.
 * @param proof - the device's own signature (contract 0.13.0). It is checked
 *   here first: the contract would refuse a bad one, but the fee is gone then.
 * @param wallet - The connected wallet the device is linked to
 * @throws DeviceProofError for a proof the contract would refuse
 */
export async function delegateDevice(proof: DeviceDelegationProof, wallet: string): Promise<string> {
  const check = await verifyDeviceDelegation(proof, { contract: scAddress, wallet });
  if (check !== 'ok') throw new DeviceProofError(check);
  return invokeContract({
    functionName: 'delegateDevice',
    args: [
      publicKeyArg(proof.devicePubkeyHex), numberToHex(DEVICE_PERMISSIONS_ALL), numberToHex(0),
      numberToHex(proof.signedAt), proof.signatureHex,
    ],
    wallet,
  });
}

/** A device's proof the contract would refuse: `expired`, or not made for this wallet and network. */
export class DeviceProofError extends Error {
  readonly reason: 'expired' | 'invalid';
  constructor(reason: 'expired' | 'invalid') {
    super(`device proof ${reason}`);
    this.name = 'DeviceProofError';
    this.reason = reason;
  }
}

/** The contract transactions go to: what a device's proof must name. */
export function contractAddress(): string {
  return scAddress;
}

/** Whether `wallet` has an unrevoked on-chain delegation under exactly this spelling. */
async function hasUnrevokedDelegation(wallet: string, key: string): Promise<boolean> {
  const resp = await fetchWithTimeout(`${kleverProvider.node}/vm/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scAddress,
      funcName: 'getDelegation',
      args: [addressToPubkeyHex(wallet), publicKeyArg(key)],
    }),
  });
  if (!resp.ok) throw new Error(`vm/query HTTP ${resp.status}`);
  const body = await resp.json();
  // "Delegation not found" is a contract error, without return data.
  return isUnrevokedDelegation(body?.data?.data?.returnData?.[0]);
}

/**
 * Revoke a device delegation, under the spelling the key was delegated with
 * (see `activeKeySpelling`).
 * @param devicePubKeyHex - 64-char hex Ed25519 public key to revoke
 * @param wallet - The connected wallet the device is linked to
 */
export async function revokeDevice(devicePubKeyHex: string, wallet: string): Promise<string> {
  const key = await activeKeySpelling(devicePubKeyHex, (k) => hasUnrevokedDelegation(wallet, k));
  return invokeContract({
    functionName: 'revokeDevice',
    args: [publicKeyArg(key)],
    wallet,
  });
}

/**
 * Wait for a transaction's on-chain result: `true` = succeeded, `false` = no
 * result yet after about 40 seconds. Throws with the reason if it failed.
 */
export function waitForTxResult(txHash: string): Promise<boolean> {
  return waitForTransaction(async () => {
    const resp = await fetchWithTimeout(`${kleverProvider.api}/v1.0/transaction/${txHash}`);
    return resp.ok ? ((await resp.json())?.data?.transaction ?? null) : null;
  });
}

/**
 * Update the user's public key on-chain (key rotation).
 * @param newPublicKeyHex - 64-char hex of the new public key
 * @param wallet - The connected wallet
 */
export async function updatePublicKey(newPublicKeyHex: string, wallet: string): Promise<string> {
  return invokeContract({
    functionName: 'updatePublicKey',
    args: [publicKeyArg(newPublicKeyHex.toLowerCase())],
    wallet,
  });
}

/**
 * Sign an arbitrary message via the Klever Extension.
 * Used for verifying ownership of the extension wallet.
 */
export async function signMessage(message: string): Promise<string> {
  // Try window.klever first (wallet provider API — works in K5 mobile browser)
  if (window.klever?.signMessage) {
    return window.klever.signMessage(message);
  }
  // Fall back to window.kleverWeb (desktop extension may expose it here)
  if (window.kleverWeb?.signMessage) {
    return window.kleverWeb.signMessage(message);
  }
  throw new Error('Klever signMessage not available');
}
