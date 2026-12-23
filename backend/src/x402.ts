// Pays for things on the web with x402 (version 2, scheme "exact" on Stellar): a service answers 402 and names its
// price, this signs one USDC transfer out of the agent's purse, and the service hands it to a facilitator, which
// sends it. The purse contract has the last word on payee and limits. Services are strangers: nothing they say is
// trusted, and they can't make this server call its own network.
import { lookup as resolve } from "node:dns";
import * as http from "node:http";
import * as https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { StrKey } from "@stellar/stellar-sdk";
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from "@x402/core/http";
import { PaymentRequiredV2Schema, type PaymentRequiredV2 } from "@x402/core/schemas";
import { exact, type PurseLimits } from "./treasury.ts";

/** Why nothing more was done, in words for the person. */
export class Refused extends Error {}

type Offer = PaymentRequiredV2["accepts"][number];

/** One payment. Its signature works at most once, until ledger `until`. */
export interface Payment {
  url: string;
  payTo: string;
  amount: string;
  at: number;
  /** sending: it can still land. unpaid: it never can. forgotten: nobody here can tell any more. */
  status: "sending" | "paid" | "unpaid" | "forgotten";
  /** The service gave what it was asked for. */
  delivered: boolean;
  /** The person heard that it was paid for but not delivered. */
  told?: boolean;
  hash?: string;
  /** What is sent to the service, and the signature in it. Gone once it is known how it ended. */
  header?: string;
  auth?: string;
  from: number;
  until: number;
}

/** What this needs from the server. */
export interface Payer {
  /** The network's name in x402, and the USDC contract there. */
  network: string;
  usdc: string;
  /** Origin of our own demo service, the only one that may be on this computer. */
  demo?: string;
  payments: Payment[];
  save(): void;
  purse(): Promise<{ limits: PurseLimits; paidToday: bigint; payees: string[]; balance: bigint }>;
  sign(payTo: string, amount: bigint, seconds: number): Promise<{ transaction: string; auth: string; from: number; until: number }>;
  /** Hash of the transaction that took the payment, false when it can't land any more, undefined when nobody can tell. Throws while it is open. */
  landed(payment: Payment, hint?: string): Promise<string | false | undefined>;
}

// ---------- talking to strangers ----------

/** Everything that is not a public address: this computer, its network, and what the internet reserves. */
const closed = new BlockList();
for (const net of [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24",
  "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3",
]) closed.addSubnet(net.split("/")[0], Number(net.split("/")[1]));
// IPv6 that carries an IPv4 address or is not routed.
for (const net of ["2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20"])
  closed.addSubnet(net.split("/")[0], Number(net.split("/")[1]), "ipv6");
const open6 = new BlockList();
open6.addSubnet("2000::", 3, "ipv6");
export const isPublic = (address: string) =>
  isIP(address) === 4 ? !closed.check(address) : isIP(address) === 6 && open6.check(address, "ipv6") && !closed.check(address, "ipv6");

const INSIDE = "This address is on a private network. The agent only pays services on the internet.";

/** Checks the address at the moment it is used, so a name can't change to another one in between. */
const lookup: LookupFunction = (name, options, done) =>
  resolve(name, { ...options, all: true }, (error, found) => {
    if (error) return done(error, "");
    if (!found.length || !found.every(({ address }) => isPublic(address))) return done(new Refused(INSIDE), "");
    if (options.all) done(null, found);
    else done(null, found[0].address, found[0].family);
  });

export function readUrl(address: string, demo?: string): URL {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Refused("Enter a web address like https://example.com/data.");
  }
  url.hash = "";
  if (url.username || url.password) throw new Refused("Leave the name and password out of the address.");
  if (demo && url.origin === demo) return url;
  if (url.protocol !== "https:") throw new Refused("Enter an address that starts with https://.");
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  if (isIP(host) && !isPublic(host)) throw new Refused(INSIDE);
  return url;
}

const MOST = 256 * 1024;
export interface Reply { status: number; headers: http.IncomingHttpHeaders; body: string }

/** One GET. Follows no redirect, and ends when the answer is too long or too slow. */
export const reach = (address: string, headers: Record<string, string>, demo: string | undefined, ms: number) =>
  new Promise<Reply>((done, fail) => {
    const url = readUrl(address, demo);
    const isDemo = url.origin === demo;
    const options = { headers: { accept: "*/*", ...headers }, signal: AbortSignal.timeout(ms), agent: false } as const;
    const give = (error: Error) =>
      fail(error instanceof Refused ? error
        : new Refused(error.name === "AbortError" || error.name === "TimeoutError" ? `${url.host} took too long.` : `Can't reach ${url.host}.`));
    const answered = (res: http.IncomingMessage) => {
      const parts: Buffer[] = [];
      let size = 0;
      res.on("data", (part: Buffer) => {
        size += part.length;
        if (size > MOST) return res.destroy(new Refused(`${url.host} sent more than 256 KB.`));
        parts.push(part);
      });
      res.on("error", give);
      res.on("end", () => done({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts).toString("utf8") }));
    };
    (isDemo ? http.get(url, options, answered) : https.get(url, { ...options, lookup }, answered)).on("error", give)
      // An answer that never ends, because Node hands the connection over and nobody takes it.
      .on("upgrade", (_res, socket) => {
        socket.destroy();
        give(new Error("changed the protocol"));
      });
  });

// ---------- what a service asks for ----------

/** The offer this purse can pay. Throws a reason when there is none, before anything is signed. */
export function accept(
  header: unknown, url: string, want: Pick<Payer, "network" | "usdc">, purse: Awaited<ReturnType<Payer["purse"]>>,
): { offer: Offer; resource: PaymentRequiredV2["resource"] } {
  let asked: PaymentRequiredV2;
  try {
    asked = PaymentRequiredV2Schema.parse(decodePaymentRequiredHeader(String(header)));
  } catch {
    throw new Refused("The service wants money, but does not ask for it with x402 version 2.");
  }
  let isSame = false;
  try {
    isSame = new URL(asked.resource.url).href === url;
  } catch {} // not an address
  if (!isSame) throw new Refused("The service wants money for a different address than the one you entered.");
  const offer = asked.accepts.find((o) => o.scheme === "exact" && o.network === want.network && o.asset === want.usdc);
  if (!offer) throw new Refused("The service does not take USDC on this Stellar network.");
  if (offer.extra?.areFeesSponsored !== true) throw new Refused("The service does not pay the network fee, and the purse can't.");
  if (!/^\d{1,30}$/.test(offer.amount) || BigInt(offer.amount) === 0n) throw new Refused("The service asks for an amount that makes no sense.");
  if (!StrKey.isValidEd25519PublicKey(offer.payTo) && !StrKey.isValidContract(offer.payTo))
    throw new Refused("The service asks to be paid at an address that makes no sense.");
  const amount = BigInt(offer.amount), price = `The price is ${exact(amount)} USDC`;
  if (!purse.payees.includes(offer.payTo)) throw new Refused(`${price}, to be paid to ${offer.payTo}. The owner has not approved this payee.`);
  if (amount > purse.limits.per_payment) throw new Refused(`${price}. The purse pays at most ${exact(purse.limits.per_payment)} USDC at once.`);
  if (purse.paidToday + amount > purse.limits.per_day)
    throw new Refused(`${price}. The purse has paid ${exact(purse.paidToday)} USDC today, and at most ${exact(purse.limits.per_day)} USDC per day is allowed.`);
  if (amount > purse.balance) throw new Refused(`${price}. The purse holds only ${exact(purse.balance)} USDC.`);
  return { offer, resource: asked.resource };
}

// ---------- paying ----------

/** Finds out how a payment ended, if it did. The chain decides, not the service. */
async function close(p: Payment, w: Payer, hint?: string) {
  const hash = await w.landed(p, hint);
  p.status = hash ? "paid" : hash === false ? "unpaid" : "forgotten";
  if (hash) p.hash = hash;
  delete p.header;
  delete p.auth;
  w.save();
}
export async function closeAll(w: Payer) {
  // One that is still open throws, and is looked at again later.
  for (const p of w.payments) if (p.status === "sending") await close(p, w).catch(() => {});
}

/** What was bought. `paid` is empty when the service wanted no money. */
export interface Answer { body: string; paid?: Pick<Payment, "amount" | "payTo" | "status" | "hash"> }

/**
 * Gets `address`, and pays when it costs money. Never two payments for one request: a payment is written down before
 * it is sent, the same one goes out again while it can still land, and one that was taken without an answer is told
 * before another is made. Call it one at a time.
 */
export async function pay(address: string, w: Payer): Promise<Answer> {
  const url = readUrl(address, w.demo).href;
  await closeAll(w);
  const last = w.payments.findLast((p) => p.url === url);
  if (last?.status === "sending") return send(last, w);
  if (last && last.status !== "unpaid" && !last.delivered && !last.told) {
    last.told = true;
    w.save();
    throw new Refused(last.status === "paid"
      ? `This was paid for on ${new Date(last.at).toUTCString()}, but the answer got lost. Nothing was paid now. To pay once more, do it again.`
      : `It is not known whether the payment of ${new Date(last.at).toUTCString()} went through. Nothing was paid now. To pay once more, do it again.`);
  }

  const { status, headers, body } = await reach(url, {}, w.demo, 15_000);
  if (status >= 200 && status < 300) return { body };
  if (status >= 300 && status < 400) throw new Refused("This address sends visitors to another one. Enter that one instead.");
  if (status !== 402) throw new Refused(`The service answered with error ${status}.`);
  const { offer, resource } = accept(headers["payment-required"], url, w, await w.purse());
  const { transaction, ...signed } = await w.sign(offer.payTo, BigInt(offer.amount), Math.min(offer.maxTimeoutSeconds, 300));
  const payment: Payment = {
    url, payTo: offer.payTo, amount: offer.amount, at: Date.now(), status: "sending", delivered: false, ...signed,
    header: encodePaymentSignatureHeader({ x402Version: 2, resource, accepted: offer, payload: { transaction } } as Parameters<typeof encodePaymentSignatureHeader>[0]),
  };
  // Written before sending, so that not even a crash forgets it.
  w.payments.push(payment);
  w.save();
  return send(payment, w);
}

const AGAIN = "It may still take the payment for a few minutes. If you try again before that, the same payment goes out, so it is taken at most once.";
const ENDED = {
  sending: AGAIN, paid: "The payment was taken anyway.", unpaid: "Nothing was paid.", forgotten: "It is not known whether the payment was taken.",
};

async function send(p: Payment, w: Payer): Promise<Answer> {
  // A facilitator waits until the payment is in a ledger.
  const { status, headers, body } = await reach(p.url, { "payment-signature": p.header! }, w.demo, 90_000).catch((error) => {
    throw new Refused(`${(error as Error).message} ${AGAIN}`);
  });
  let hint: string | undefined, why = "";
  try {
    const result = decodePaymentResponseHeader(String(headers["payment-response"]));
    if (/^[0-9a-f]{64}$/.test(result.transaction)) hint = result.transaction;
    if (!result.success) why = String(result.errorReason ?? "").replace(/[^\w .-]/g, "").slice(0, 100);
  } catch {} // it says nothing about the payment
  if (status >= 200 && status < 300) {
    p.delivered = true;
    w.save();
  }
  await close(p, w, hint).catch(() => {});
  if (p.delivered) return { body, paid: { amount: p.amount, payTo: p.payTo, status: p.status, hash: p.hash } };
  throw new Refused(`The service did not accept the payment: ${why || `error ${status}`}. ${ENDED[p.status]}`);
}
