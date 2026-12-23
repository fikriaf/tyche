// What the server refuses before it does anything. Pure, so it can be tested.
import { Address, type xdr } from "@stellar/stellar-sdk";
import type { Call } from "./treasury.ts";

/** Null when the browser sent something that is not a path, such as `//`. */
export const pathOf = (url = "/") => URL.parse(url, "http://x")?.pathname ?? null;

/** A page on another name that points at this computer (DNS rebinding) sends its own name. */
export const knownHost = (host: string | undefined, own: { host: string; port: number }) =>
  ["127.0.0.1", "localhost", "[::1]", own.host].some((name) => host === `${name}:${own.port}`);

/** False when no address signed: then the fee payer's own signature would authorize the call. */
export function signedFor(entry: xdr.SorobanAuthorizationEntry, treasury: string) {
  const by = entry.credentials.value;
  return Boolean(by && "address" in by && Address.fromScAddress(by.address).toString() === treasury);
}

const OWNER_CALLS = ["set_policy", "set_destination", "set_frozen", "record_return", "set_agent", "set_owner"];
export const ownerMay = (call: Call, treasury: string, usdc: string) =>
  call.contract === treasury ? OWNER_CALLS.includes(call.fn) : call.contract === usdc && call.fn === "transfer";
