// What the dashboard knows and can do, without any screen: the server's state,
// the owner key in this browser, and the calls that key signs.
import { Address } from "@stellar/stellar-sdk";
import {
  calls, fromHex, invokeArgs, keyFromSeed, keyHash, signCall, toBytes32, toHex, usd, type Call, type Key, type Policy,
  type PurseLimits,
} from "../../backend/src/treasury.ts";
import type { Fallback } from "../../backend/src/rule.ts";
import { change } from "./settings.ts";

/** Amounts arrive as strings because JSON has no big integers. */
export interface State {
  network: string;
  passphrase: string;
  ledger: number;
  wallets: Wallet[];
  ai: string | null;
  /** How the model did when it was last asked for an amount. */
  aiStatus?: { at: number; by: "ai" | "rule"; fallbackReason?: Fallback; latencyMs: number; modelCalls: number; toolCalls: number };
  thought: string;
  transfers: Transfer[];
  treasury?: string;
  status?: {
    owner: string;
    agent: string;
    usdc: string;
    frozen: boolean;
    policy: Record<keyof Policy, string>;
    usage: { sent_today: string; exposure: string; returned: string; transfers: string };
  };
  balance?: string;
  /** Earlier wallets the treasury would still pay. */
  oldWallets?: Pick<Wallet, "domain" | "account">[];
  /** What the agent may spend on the web. Null while it can't be read. */
  purse?: Purse | null;
  /** What the signer app was asked to sign, and how that ended. */
  request?: { call: string; answer?: string };
}
/** One that the agent keeps topped up. The optional parts are there once a treasury exists. */
export interface Wallet {
  /** Circle's number for the chain. */
  domain: number;
  name: string;
  address: string;
  /** Where its USDC is, and what the owner approves. On Solana this is another address. */
  account: string;
  floor: string;
  target: string;
  /** Null while the chain can't be read. */
  balance?: string | null;
  onTheWay?: string;
  approved?: boolean;
  /** Why nothing can arrive there now. */
  trouble?: string;
  thought?: string;
}
export type Transfer = { hash: string; amount: string; why: string; by: string; at: number; status: string; domain: number };
export interface Purse {
  address: string;
  balance: string;
  limits: Record<keyof PurseLimits, string>;
  paidToday: string;
  payees: string[];
  payments: { url: string; payTo: string; amount: string; at: number; status: string; delivered: boolean; hash?: string }[];
  /** A service on the local network that sells test data. */
  demo?: { payTo: string; urls: string[] };
}
/** The state once a treasury exists. */
export type Live = State & Required<Pick<State, "treasury" | "status">>;
export const isLive = (state: State): state is Live => Boolean(state.treasury && state.status);

// ---------- the owner key stays in this browser ----------

export const SEED = "owner-seed";
let owner: Key | null = null;
let ownerHash = "";
let ownerSeed = "";
function openSeed(hex: string) {
  const seed = fromHex(hex);
  if (seed.length !== 32) throw new Error("This is not a key backup from this app.");
  owner = keyFromSeed(seed);
  ownerHash = toHex(keyHash(owner.publicKey));
  ownerSeed = hex;
}
/** Keeps the key without a password, in place of whatever was here. */
function useSeed(hex: string) {
  openSeed(hex);
  try {
    localStorage.setItem(SEED, hex);
  } catch {
    forget(); // A key that is gone after a reload must not own a treasury.
    throw new Error("This browser blocks saved data for this site, so it can't keep your key. Allow it, or use the signer app.");
  }
  localStorage.removeItem(LOCK);
}
function forget() {
  owner = null;
  ownerHash = ownerSeed = "";
}

/** Whether this browser can sign for the treasury right now. */
export const holdsKey = (state: Live) => owner !== null && ownerHash === state.status.owner;

// With a password the browser keeps only an encrypted key, so moving money takes both.

export const LOCK = "owner-locked";
type Lock = { salt: string; iv: string; data: string; owner: string };
function readLock(): Lock | null {
  try {
    return JSON.parse(localStorage.getItem(LOCK) ?? "null");
  } catch {
    return null; // Damaged, so no password opens it. The backup file still brings the key back.
  }
}
export const hasPassword = () => readLock() !== null;
/** A key with a password is here and nobody has opened it yet. */
export const needsPassword = () => !owner && hasPassword();
/** The key is here but still needs the password. */
export const isLocked = (state: Live) => !owner && readLock()?.owner === state.status.owner;

async function cipher(password: string, salt: Uint8Array<ArrayBuffer>) {
  if (!crypto.subtle) throw new Error("This browser only allows a password on a secure address (https or localhost).");
  const typed = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  // Slow on purpose: every guess costs this much too. OWASP's number for SHA-256.
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 600_000 }, typed, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
}
async function decrypt(password: string) {
  const { salt, iv, data } = readLock()!;
  const key = await cipher(password, new Uint8Array(fromHex(salt)));
  try {
    const seed = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(fromHex(iv)) }, key, new Uint8Array(fromHex(data)));
    return new TextDecoder().decode(seed);
  } catch {
    throw new Error("That is not the password.");
  }
}
export async function setPassword(password: string) {
  const seed = ownerSeed;
  if (!seed) throw new Error("This browser does not hold the owner key.");
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await cipher(password, salt); // says so when this address allows no encryption
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(seed));
  localStorage.setItem(LOCK, JSON.stringify({ salt: toHex(salt), iv: toHex(iv), data: toHex(new Uint8Array(data)), owner: ownerHash }));
  // The open copy goes only after the locked one has proved that it opens.
  if ((await decrypt(password)) !== seed) throw new Error("The password was not saved. Try again.");
  localStorage.removeItem(SEED);
}
export const unlock = async (password: string) => openSeed(await decrypt(password));
export const lock = forget;
export const removePassword = async (password: string) => useSeed(await decrypt(password));

try {
  const stored = localStorage.getItem(SEED);
  if (stored) openSeed(stored);
} catch {} // Blocked or damaged. The page works without a key, and the backup file brings it back.

export function downloadBackup(name = "treasury-owner-key.json") {
  const seed = ownerSeed;
  if (!seed) return;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify({ ownerSeed: seed })], { type: "application/json" }));
  link.download = name;
  link.click();
  change({ backup: { key: ownerHash, at: Date.now() } });
  // Some browsers start the download a moment later, and this file may be the only copy.
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

/** The key in a backup file, if it is the one that controls this treasury. */
async function readBackup(file: File, state: Live) {
  let seed: string, hash: string;
  try {
    seed = JSON.parse(await file.text()).ownerSeed;
    hash = toHex(keyHash(keyFromSeed(fromHex(seed)).publicKey));
  } catch {
    throw new Error("This is not a key backup from this app.");
  }
  if (hash !== state.status.owner) throw new Error("This key belongs to another treasury. Nothing changed.");
  return seed;
}
/** The key of another treasury may be here, maybe the only copy. It is saved to a file before this one takes its place. */
export async function restoreBackup(file: File, state: Live) {
  const seed = await readBackup(file, state);
  if (needsPassword() && !isLocked(state))
    throw new Error("This browser holds the locked key of another treasury, and this one would erase it. Use another browser, or clear this site's data first.");
  if (owner && !holdsKey(state)) downloadBackup(`other-treasury-owner-key-${ownerHash.slice(0, 8)}.json`);
  useSeed(seed);
  change({ backup: { key: ownerHash, at: Date.now() } });
}
/** Forgets the key, but only after the file shows that it can come back. */
export async function removeKey(file: File, state: Live) {
  await readBackup(file, state);
  localStorage.removeItem(SEED);
  localStorage.removeItem(LOCK);
  forget();
}

// ---------- server ----------

let touched = Date.now();
for (const event of ["pointerdown", "keydown"]) globalThis.addEventListener?.(event, () => (touched = Date.now()), true);
/** Without this the page's own questions would keep the session open after the person has left. */
const isIdle = () => Date.now() - touched > 60_000;

export type Role = "admin" | "viewer";
/** With a role there is a session. The owner's key has no name. */
export interface Account { exists: boolean; team: boolean; name?: string; role?: Role }

export async function api<T = unknown>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/${path}${body !== undefined || !isIdle() ? "" : path.includes("?") ? "&idle" : "?idle"}`, body === undefined ? { signal: AbortSignal.timeout(30_000) } : {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new Error("The server did not answer.");
  });
  const data = await res.json().catch(() => {
    throw Object.assign(new Error("The server sent an answer this page can't read."), { status: res.status });
  });
  if (!res.ok) throw Object.assign(new Error(REASONS[data.error] ?? data.error), { status: res.status });
  return data;
}

const REASONS: Record<string, string> = {
  UnknownSigner: "This key may not sign for that.",
  StaleTransfer: "This signature was already used or has expired.",
  Frozen: "Transfers are frozen.",
  InvalidAmount: "The treasury is empty, or this total is already saved or more than what went out.",
  DestinationNotApproved: "The owner never approved this wallet.",
  FeeTooHigh: "The bridge fee is over the limit.",
  OverTransferLimit: "This is more than one transfer may move.",
  OverDailyLimit: "This is more than one day may move.",
  OverExposureLimit: "Too much money would be outside.",
  InvalidPolicy: "Limits cannot be negative.",
  InvalidSignature: "The ML-DSA signature is not valid.",
  KeysMustDiffer: "The agent and the owner need different keys.",
  AllowanceInUse: "Circle's contract still has an allowance that the owner gave it.",
  NotAPayment: "The agent may only make USDC payments.",
  PayeeNotApproved: "The owner never approved this payee.",
  OverPaymentLimit: "This is more than one payment may be.",
  InvalidLimits: "Limits cannot be negative.",
  InvalidPayee: "This address can't be a payee.",
  TooManyPayees: "The purse can't hold more payees. Remove one first.",
  "nonce already exists for address": "The earlier try did go through. Nothing was done twice.",
};

export async function createTreasury() {
  try {
    if (needsPassword()) throw new Error("This browser holds a key with a password. Unlock it first.");
    if (!owner) useSeed(toHex(crypto.getRandomValues(new Uint8Array(32))));
    downloadBackup();
    await api("setup", { owner: toHex(owner!.publicKey) });
  } catch (error) {
    throw new Error(`The treasury was not created. ${(error as Error).message}`);
  }
}

/** The call went to the owner's signer app instead. Nothing has happened yet. */
export const ASKED = "asked";
let front = 0;
globalThis.addEventListener?.("focus", () => void (front = Date.now()));
/**
 * Whether a click may sign. A hostile site can lie on top, ask for a double click and vanish after the first one, so
 * that the second lands here. The signer app waits like this too.
 */
export const isMeant = (now = Date.now()) => now - front > 700;
/** Signs the call here and lets the server pay the fee. Without the owner key here, the signer app is asked to. */
async function send(state: Live, call: Call, isUrgent = false): Promise<typeof ASKED | void> {
  if (isLocked(state)) throw new Error("Your key is locked. Unlock it first.");
  const body = { call: invokeArgs(call).toXdr("base64") };
  if (!holdsKey(state)) {
    await api("request", body);
    return ASKED;
  }
  if (!isUrgent && !isMeant()) throw new Error("Nothing was signed: this window had only just come to the front. If you meant it, press again.");
  const auth = await signCall(owner!, state.treasury, call, state);
  await api("owner", { ...body, auth: auth.toXdr("base64") }).catch(({ message, status }) => {
    // 409 is about an earlier try of the same withdrawal, and says so itself.
    const said = status === 409 ? message : status < 500 ? `Refused. ${message}`
      : `Not confirmed. It may still go through for about five minutes, so check the numbers before you try again. (${message})`;
    throw Object.assign(new Error(said), { isSettled: status < 500 });
  });
}
export const setApproved = (state: Live, approved: boolean, { domain, account }: Pick<Wallet, "domain" | "account">) =>
  send(state, calls.setDestination(state.treasury, domain, toBytes32(domain, account), approved));
/** The server makes the key. It works only once the owner has signed for it. */
export const renewAgent = async (state: Live) =>
  send(state, calls.setAgent(state.treasury, fromHex((await api<{ agent: string }>("agent-key", {})).agent)));
export const setFrozen = (state: Live, frozen: boolean) => send(state, calls.setFrozen(state.treasury, frozen), frozen);
export const setLimits = (state: Live, limits: Omit<Policy, "max_fee">) =>
  send(state, calls.setPolicy(state.treasury, { ...limits, max_fee: BigInt(state.status.policy.max_fee) }));
const recordReturn = (state: Live, total: bigint) => send(state, calls.recordReturn(state.treasury, total));
/** Whether the server included an authoritative `onTheWay` total for every wallet. */
export const pendingKnown = ({ wallets }: { wallets?: readonly Pick<Wallet, "onTheWay">[] }) =>
  Boolean(wallets?.length && wallets.every((w) => w.onTheWay != null));
/**
 * Refills that left Stellar, or may have, and have not arrived yet. The list has every open one, also to a wallet that
 * was replaced since. The wallets' own sums leave those out.
 */
export const onItsWay = ({ wallets = [], transfers = [] }: { wallets?: Pick<Wallet, "onTheWay">[]; transfers?: Pick<Transfer, "status" | "amount">[] }) => {
  const sum = (amounts: (string | undefined)[]) => amounts.reduce((a, b) => a + units(b), 0n);
  const known = sum(wallets.map((w) => w.onTheWay));
  const open = sum(transfers.filter((t) => ["sending", "burned", "undelivered"].includes(t.status)).map((t) => t.amount));
  return open > known ? open : known;
};
type Wallets = Pick<State, "wallets">;
/** What the wallets hold together. Null while one of them can't be read. */
export const inWallets = ({ wallets }: Wallets) =>
  wallets.some((w) => w.balance == null) ? null : wallets.reduce((sum, w) => sum + units(w.balance), 0n);
export const hasApproved = ({ wallets }: Wallets) => wallets.some((w) => w.approved);
/** To follow "your" or "the". */
export const walletWords = ({ wallets }: Wallets) => (wallets.length === 1 ? `${wallets[0].name} wallet` : "wallets");
/** Estimate only. A balance difference does not prove what happened on destination chains. */
export function spent({ status, wallets, transfers }: Pick<Live, "status" | "wallets" | "transfers">) {
  const held = inWallets({ wallets });
  if (held === null || !pendingKnown({ wallets })) return 0n;
  const gone = units(status.usage.exposure) - held - onItsWay({ wallets, transfers });
  return gone > 0n ? gone : 0n;
}
/** Whether Overview should invite reviewing estimated spending on destination chains. */
export const shouldPromptSpent = (
  state: Pick<Live, "wallets">,
  gone: bigint,
  stoppedByOutside: boolean,
) => inWallets(state) !== null && pendingKnown(state) && gone >= (stoppedByOutside ? 1n : 10_000_000n);
let unclear: { amount: bigint; total: bigint } | undefined;
/** What the owner signs to record `amount` more. */
export const totalWith = (state: Live, amount: bigint) =>
  unclear?.amount === amount ? unclear.total : units(state.status.usage.returned) + amount;
/**
 * The contract keeps a running total, so sending the same total twice changes nothing the second time. A try that
 * seemed to fail may have landed and raised the total, so trying again must not add to the new one.
 */
export async function recordSpent(state: Live, amount: bigint) {
  const total = totalWith(state, amount);
  try {
    const result = await recordReturn(state, total);
    unclear = undefined;
    return result;
  } catch (error) {
    unclear = (error as { isSettled?: boolean }).isSettled ? undefined : { amount, total };
    throw error;
  }
}
/** Whether an address is whole: its last characters check the ones before. */
export const isAddress = (value: string) => {
  try {
    return Boolean(new Address(value));
  } catch {
    return false;
  }
};
/** Anyone may ask for a purse. It is empty, and only the owner's signature does anything with it. */
export const createPurse = () => api("purse", {});
export const setPurseLimits = (state: Live, limits: PurseLimits) => send(state, calls.setPurseLimits(state.purse!.address, limits));
export function setPayee(state: Live, payee: string, approved: boolean) {
  if (!/^[GC]/.test(payee) || !isAddress(payee)) throw new Error("This is not a Stellar address. Check it for missing or wrong characters.");
  return send(state, calls.setPayee(state.purse!.address, payee, approved));
}
export const takeBack = (state: Live) => send(state, calls.takeBack(state.purse!.address));
/** Not signed by the owner: the agent pays with its own key, inside the purse's limits. */
export const buy = (url: string) => api<{ body: string; paid?: { amount: string; payTo: string } }>("pay", { url });
/** Throws, in words for the person, when money can't or shouldn't go to `to`. */
export const withdrawal = (state: Live, to: string, amount: bigint) => {
  if (!/^[GC]/.test(to) || !isAddress(to)) throw new Error("This is not a Stellar address. Check it for missing or wrong characters.");
  if (to === state.treasury) throw new Error("This is the treasury's own address. Enter the address of your wallet.");
  if (to === state.status.usdc) throw new Error("This is the USDC contract. Money sent there is lost.");
  // A refill can leave in between, so everything must not be a fixed amount.
  const call = amount === units(state.balance) ? calls.withdrawAll(state.treasury, to)
    : calls.withdraw(state.treasury, state.status.usdc, to, amount);
  return () => send(state, call);
};

// ---------- amounts ----------

/** One USDC on Stellar has 7 decimals. */
export const units = (value: string | null | undefined) => BigInt(value ?? 0);
export const plain = (value: bigint | string) => {
  const digits = String(value).padStart(8, "0");
  return `${digits.slice(0, -7)}.${digits.slice(-7)}`.replace(/\.?0+$/, "");
};
/** Cents, unless that would hide part of the amount. */
export const exact = (value: bigint) =>
  value % 100_000n ? `${plain(value).replace(/^\d+/, (whole) => BigInt(whole).toLocaleString("en-US"))} USDC` : usd(value);
export const amount = (value: bigint) => usd(value).replace(" USDC", "");
