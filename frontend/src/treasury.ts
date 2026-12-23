// What the dashboard knows and can do, without any screen: the server's state,
// the owner key in this browser, and the calls that key signs.
import {
  calls, evmToBytes32, fromHex, invokeArgs, keyFromSeed, keyHash, signCall, toHex, type Call, type Key, type Policy,
} from "../../backend/src/treasury.ts";

/** Amounts arrive as strings because JSON has no big integers. */
export interface State {
  network: string;
  passphrase: string;
  ledger: number;
  baseWallet: string;
  floor: string;
  target: string;
  ai: string | null;
  thought: string;
  transfers: Transfer[];
  treasury?: string;
  status?: {
    owner: string;
    usdc: string;
    frozen: boolean;
    policy: Record<keyof Policy, string>;
    usage: { sent_today: string; exposure: string; returned: string };
  };
  balance?: string;
  remote?: string | null;
  approved?: boolean;
}
export type Transfer = { hash: string; amount: string; why: string; by: string; at: number; status: string };
/** The state once a treasury exists. */
export type Live = State & Required<Pick<State, "treasury" | "status">>;
export const isLive = (state: State): state is Live => Boolean(state.treasury && state.status);

// ---------- the owner key stays in this browser ----------

const SEED = "owner-seed";
let owner: Key | null = null;
let ownerHash = "";
function useSeed(hex: string) {
  const seed = fromHex(hex);
  if (seed.length !== 32) throw new Error("This is not a key backup from this app.");
  owner = keyFromSeed(seed);
  ownerHash = toHex(keyHash(owner.publicKey));
  localStorage.setItem(SEED, hex);
}
const stored = localStorage.getItem(SEED);
if (stored) useSeed(stored);

/** Whether this browser holds the key that controls the treasury. */
export const holdsKey = (state: Live) => owner !== null && ownerHash === state.status.owner;

export function downloadBackup() {
  const seed = localStorage.getItem(SEED);
  if (!seed) return;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify({ ownerSeed: seed })], { type: "application/json" }));
  link.download = "treasury-owner-key.json";
  link.click();
  URL.revokeObjectURL(link.href);
}

export async function restoreBackup(file: File, state: Live) {
  let seed: string, hash: string;
  try {
    seed = JSON.parse(await file.text()).ownerSeed;
    hash = toHex(keyHash(keyFromSeed(fromHex(seed)).publicKey));
  } catch {
    throw new Error("This is not a key backup from this app.");
  }
  // Loading it would overwrite the key that is here, maybe the only copy.
  if (hash !== state.status.owner) throw new Error("This key belongs to another treasury. Nothing changed.");
  useSeed(seed);
}

// ---------- server ----------

export async function api<T = unknown>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/${path}`, body === undefined ? {} : {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(REASONS[data.error] ?? data.error), { refused: res.status < 500 });
  return data;
}

const REASONS: Record<string, string> = {
  UnknownSigner: "This key may not sign for that.",
  StaleTransfer: "This signature was already used or has expired.",
  Frozen: "Transfers are frozen.",
  InvalidAmount: "This total is already saved, or it is more than what went out.",
  DestinationNotApproved: "The owner never approved this wallet.",
  FeeTooHigh: "The bridge fee is over the limit.",
  OverTransferLimit: "This is more than one transfer may move.",
  OverDailyLimit: "This is more than one day may move.",
  OverExposureLimit: "Too much money would be outside.",
  InvalidPolicy: "Limits cannot be negative.",
  InvalidSignature: "The ML-DSA signature is not valid.",
};

export async function createTreasury() {
  try {
    if (!owner) useSeed(toHex(crypto.getRandomValues(new Uint8Array(32))));
    downloadBackup();
    await api("setup", { owner: toHex(owner!.publicKey) });
  } catch (error) {
    throw new Error(`The treasury was not created. ${(error as Error).message}`);
  }
}

/** Signs the call here and lets the server pay the fee. */
async function send(state: Live, call: Call) {
  const auth = await signCall(owner!, state.treasury, call, state);
  await api("owner", { call: invokeArgs(call).toXdr("base64"), auth: auth.toXdr("base64") }).catch((error) => {
    throw new Error(error.refused
      ? `Refused. ${error.message}`
      : `Not confirmed. It may still go through for about five minutes, so check the numbers before you try again. (${error.message})`);
  });
}
export const setApproved = (state: Live, approved: boolean) =>
  send(state, calls.setDestination(state.treasury, evmToBytes32(state.baseWallet), approved));
export const setFrozen = (state: Live, frozen: boolean) => send(state, calls.setFrozen(state.treasury, frozen));
export const setLimits = (state: Live, limits: Omit<Policy, "max_fee">) =>
  send(state, calls.setPolicy(state.treasury, { ...limits, max_fee: BigInt(state.status.policy.max_fee) }));
const recordReturn = (state: Live, total: bigint) => send(state, calls.recordReturn(state.treasury, total));
/** Refills that left Stellar, or may have, and are not on Base yet. */
export const onItsWay = ({ transfers }: Pick<State, "transfers">) => transfers
  .filter((t) => t.status === "sending" || t.status === "burned")
  .reduce((sum, t) => sum + units(t.amount), 0n);
/** Money that counts as outside but is no longer in the Base wallet: spent, or paid in bridge fees. */
export function spent({ status, remote, transfers }: Pick<Live, "status" | "remote" | "transfers">) {
  if (remote == null) return 0n;
  const gone = units(status.usage.exposure) - units(remote) - onItsWay({ transfers });
  return gone > 0n ? gone : 0n;
}
/** The contract keeps a running total, so sending this twice changes nothing the second time. */
export const recordSpent = (state: Live, amount: bigint) => recordReturn(state, units(state.status.usage.returned) + amount);
/** Throws when `to` is not a Stellar address. */
export const withdrawal = (state: Live, to: string, amount: bigint) => {
  const call = calls.withdraw(state.treasury, state.status.usdc, to, amount);
  return () => send(state, call);
};

// ---------- amounts ----------

/** One USDC on Stellar has 7 decimals. */
export const units = (value: string | null | undefined) => BigInt(value ?? 0);
export function toUnits(value: string) {
  const input = value.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(input)) throw new Error("Enter an amount like 25 or 25.50.");
  const [whole, part = ""] = input.split(".");
  return BigInt(whole + part.padEnd(7, "0"));
}
export const plain = (value: bigint | string) => {
  const digits = String(value).padStart(8, "0");
  return `${digits.slice(0, -7)}.${digits.slice(-7)}`.replace(/\.?0+$/, "");
};
