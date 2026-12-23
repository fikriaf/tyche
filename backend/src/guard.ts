// What the server refuses before it does anything. Pure, so it can be tested.
import { isIP } from "node:net";
import type { Call } from "./treasury.ts";

export class BadRequest extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Any other name could be another site's that now points here (DNS rebinding). An address can't. */
export const knownHost = (header = "", own: string) => {
  const name = header.replace(/:\d+$/, "").replace(/^\[(.*)\]$/, "$1");
  return name === "localhost" || name === own || isIP(name) !== 0;
};

const OWNER_CALLS = ["set_policy", "set_destination", "set_frozen", "record_return", "set_agent", "set_owner", "withdraw_all"];
const PURSE_CALLS = ["set_limits", "set_payee", "take_back"];
export const ownerMay = (call: Call, treasury: string, usdc: string, purse?: string) =>
  call.contract === treasury ? OWNER_CALLS.includes(call.fn)
    : call.contract === purse ? PURSE_CALLS.includes(call.fn)
    : call.contract === usdc && call.fn === "transfer";
