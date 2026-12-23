// What the server refuses before it does anything. Pure, so it can be tested.
import type { IncomingMessage } from "node:http";
import { isIP, isIPv6 } from "node:net";
import { scValToNative } from "@stellar/stellar-sdk";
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
  const name = nameOf(header);
  return name === "localhost" || name === own || isIP(name) !== 0;
};
const nameOf = (header: string) => header.replace(/:\d+$/, "").replace(/^\[(.*)\]$/, "$1");
/**
 * Whether a sign-in with a key made for this address was made for this server. One for any other address was asked for
 * by another server, which now passes it on. `here` is where the connection came in.
 */
export const isOwnHost = (header = "", own: string, here: { address?: string; port?: number }) => {
  const name = nameOf(header), address = here.address?.replace(/^::ffff:/, "") ?? "";
  // On this computer the port can be another one, for example in front of a container.
  return ["localhost", "127.0.0.1", "::1", own].includes(name) || (name === address && header.endsWith(`:${here.port}`));
};

/**
 * Who asks, to count wrong passwords. Of an IPv6 address only the network, because whoever has one has all of that.
 * Behind a proxy it is the last address in the list: that one is the proxy's own word, and the rest can be made up.
 */
export function caller(req: Pick<IncomingMessage, "headers" | "socket">, isProxied: boolean): string {
  const said = isProxied ? String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim() : "";
  const address = (said || req.socket.remoteAddress!).replace(/^::ffff:/, "");
  if (!isIPv6(address)) return address;
  const [start, end] = address.split("::").map((half) => half.split(":").filter(Boolean));
  return [...start, ...(end ? Array(8 - start.length - end.length).fill("0") : []), ...(end ?? [])].slice(0, 4).join(":");
}

const OWNER_CALLS = ["set_policy", "set_destination", "set_frozen", "record_return", "set_agent", "set_owner", "withdraw_all"];
const PURSE_CALLS = ["set_limits", "set_payee", "take_back"];
/** Why this server passes `call` on to nobody, neither to the signer app nor to the network. Undefined when it does. */
export function refusal(call: Call, treasury: string, usdc: string, purse?: string): string | undefined {
  const isWithdrawal = call.contract === usdc && call.fn === "transfer";
  if (!isWithdrawal && !(call.contract === treasury ? OWNER_CALLS : call.contract === purse ? PURSE_CALLS : []).includes(call.fn))
    return "only owner actions and USDC withdrawals are relayed";
  const [first, second, third] = call.args.map((x) => scValToNative(x));
  if (isWithdrawal && (first !== treasury || !(third > 0n))) return "a withdrawal moves the treasury's own money, and more than nothing";
  const to = isWithdrawal ? second : call.fn === "withdraw_all" ? first : undefined;
  if (to === treasury) return "This sends the money to the treasury itself, so nothing would move.";
  if (to === usdc) return "This sends the money to the USDC contract, where it would be lost.";
}
