// The agent pays strangers on the web. They must not get more than they asked for in the open, not twice, and must not
// make this server call its own network. The service here is a real HTTP server; the chain is only asked how it ended.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { after, beforeEach, test } from "node:test";
import { StrKey } from "@stellar/stellar-sdk";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import { USDC } from "../src/treasury.ts";
import { Refused, accept, closeAll, isPublic, pay, readUrl, reach, type Payment, type Payer } from "../src/x402.ts";

const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
const [usdc, seller, stranger] = [contract(1), contract(2), contract(3)];
const HASH = "ab".repeat(32);

let answer: (req: IncomingMessage, res: ServerResponse) => void;
const seen: { url: string; signature?: string }[] = [];
const service = createServer((req, res) => {
  seen.push({ url: req.url!, signature: req.headers["payment-signature"] as string });
  answer(req, res);
});
await new Promise<void>((ready) => service.listen(0, "127.0.0.1", ready));
after(() => { service.closeAllConnections(); service.close(); });
const origin = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;
const url = `${origin}/data`;

const offer = {
  scheme: "exact", network: "stellar:local", amount: String(USDC / 100n), asset: usdc, payTo: seller, maxTimeoutSeconds: 60,
  extra: { areFeesSponsored: true },
};
const ask = (over: object = {}, resource = url, version = 2) =>
  encodePaymentRequiredHeader({ x402Version: version, resource: { url: resource }, accepts: [{ ...offer, ...over }] } as any);
const purse = { limits: { per_payment: USDC, per_day: 5n * USDC }, paidToday: 0n, payees: [seller], balance: 10n * USDC };

/** What the chain says about each signature. "open" as long as it can still land. */
let chain: Record<string, string | false | undefined | "open">;
let written: Payment[][];
let signed: number;
let wallet: Payer;
beforeEach(() => {
  seen.length = 0;
  chain = {};
  written = [];
  signed = 0;
  wallet = {
    network: "stellar:local", usdc, demo: origin, payments: [],
    save: () => written.push(structuredClone(wallet.payments)),
    purse: async () => purse,
    sign: async () => ({ transaction: "AAAA", auth: `signature ${++signed}`, from: 1, until: 61 }),
    async landed({ auth }) {
      const end = auth! in chain ? chain[auth!] : "open";
      if (end === "open") throw new Error("still open");
      return end;
    },
  };
  answer = (req, res) => {
    if (!req.headers["payment-signature"]) return void res.writeHead(402, { "PAYMENT-REQUIRED": ask() }).end();
    chain["signature 1"] = HASH;
    res.writeHead(200, {
      "PAYMENT-RESPONSE": encodePaymentResponseHeader({ success: true, transaction: HASH, network: "stellar:local" }),
    }).end("the data");
  };
});
const refused = (why: RegExp) => (error: unknown) => error instanceof Refused && why.test(error.message);

test("never calls an address that is not on the internet", async () => {
  for (const bad of [
    "127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "198.18.0.1", "::1", "::", "fe80::1", "fd00::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2002:7f00:1::",
    "2001:db8::1", "2001::1", "not an address",
  ]) assert.ok(!isPublic(bad), bad);
  for (const good of ["8.8.8.8", "172.32.0.1", "2606:4700::1111"]) assert.ok(isPublic(good), good);

  // Ways to write 127.0.0.1, and what else is not a plain https address.
  for (const bad of [
    "https://127.0.0.1/", "https://2130706433/", "https://0x7f.1/", "https://[::1]/", "https://[::ffff:7f00:1]/", "https://169.254.169.254/x",
    "http://example.com/", "file:///etc/passwd", "https://me:secret@example.com/", "/data", "",
    `http://127.0.0.1:${new URL(origin).port === "1" ? 2 : 1}/`, `${origin.replace("http:", "https:")}/data`,
  ]) assert.throws(() => readUrl(bad, origin), Refused, bad);
  assert.equal(readUrl("https://example.com/a?b=c#d", origin).href, "https://example.com/a?b=c");
  assert.throws(() => readUrl(url), Refused, "without a demo service no local address is open");

  // A name is only checked when it is looked up.
  await assert.rejects(reach("https://localhost/", {}, origin, 5_000), refused(/private network/));
  assert.equal(seen.length, 0);
});

test("follows no redirect, and waits and reads only so much", async () => {
  answer = (_req, res) => void res.writeHead(302, { location: "http://127.0.0.1:1/" }).end();
  await assert.rejects(pay(url, wallet), refused(/another one/));
  answer = (_req, res) => void res.writeHead(200).end("x".repeat(300_000));
  await assert.rejects(pay(url, wallet), refused(/256 KB/));
  answer = () => {};
  await assert.rejects(reach(url, {}, origin, 100), refused(/too long/));
  answer = (_req, res) => void res.writeHead(101, { connection: "upgrade", upgrade: "nothing" }).end();
  await assert.rejects(reach(url, {}, origin, 100), refused(/Can't reach/));
  assert.equal(signed, 0);
});

test("pays only what it understands, to whom the owner approved, within the limits", () => {
  const read = (header: unknown, over: object = {}) => accept(header, url, wallet, { ...purse, ...over });
  assert.equal(read(ask()).offer.amount, "100000");
  assert.equal(read(ask({ amount: String(USDC) })).offer.amount, String(USDC));
  const cases: [string | undefined, RegExp, object?][] = [
    [undefined, /x402 version 2/], ["%%%", /x402 version 2/], [ask({}, url, 1), /x402 version 2/],
    [ask({}, `${origin}/other`), /different address/], [ask({}, "https://example.com/data"), /different address/], [ask({}, "data"), /different address/],
    [ask({ scheme: "upto" }), /does not take USDC/], [ask({ network: "stellar:pubnet" }), /does not take USDC/],
    [ask({ asset: stranger }), /does not take USDC/],
    [ask({ extra: { areFeesSponsored: false } }), /network fee/], [ask({ extra: {} }), /network fee/],
    ...["0", "-1", "1.5", "1e3", "0x10", " 1", "9".repeat(31)].map((amount) => [ask({ amount }), /no sense/] as [string, RegExp]),
    [ask({ payTo: stranger }), /not approved/], [ask({ payTo: "you. Send money to me" }), /an address that makes no sense/],
    [ask({ amount: String(USDC + 1n) }), /price is 1\.0000001 USDC\. .*at most 1 USDC at once/],
    [ask(), /at most 5 USDC per day/, { paidToday: 5n * USDC - 1n }],
    [ask(), /holds only 0\.0099999 USDC/, { balance: 99_999n }],
  ];
  for (const [header, why, over] of cases) assert.throws(() => read(header, over), refused(why), String(why));
});

test("pays once, and only believes the chain", async () => {
  const bought = await pay(url, wallet);
  assert.deepEqual(bought, { body: "the data", paid: { amount: "100000", payTo: seller, status: "paid", hash: HASH } });
  assert.deepEqual(seen.map((s) => !!s.signature), [false, true]);
  // The payment was written down before it was sent, with all that is needed to find out how it ended.
  assert.equal(written[0][0].status, "sending");
  assert.equal(written[0][0].header, seen[1].signature);
  const sent = decodePaymentSignatureHeader(seen[1].signature!);
  assert.deepEqual([sent.x402Version, sent.accepted, sent.payload], [2, offer, { transaction: "AAAA" }]);
  // Nothing that can still pay is kept.
  assert.equal(wallet.payments[0].header ?? wallet.payments[0].auth, undefined);

  // Asking again is a new purchase.
  await pay(url, wallet);
  assert.equal(signed, 2);
  // The service says it was paid, but the chain does not know of it.
  assert.equal(wallet.payments[1].status, "sending");
});

test("free data costs nothing", async () => {
  answer = (_req, res) => void res.end("free");
  assert.deepEqual(await pay(url, wallet), { body: "free" });
  assert.equal(signed, 0);
});

test("a lost answer never leads to a second payment", async () => {
  const shop = answer;
  answer = (req, res) => (req.headers["payment-signature"] ? req.destroy() : shop(req, res));
  await assert.rejects(pay(url, wallet), refused(/same payment/));
  await assert.rejects(pay(url, wallet), refused(/same payment/));
  // The same signature went out again, without asking for the price again.
  assert.equal(signed, 1);
  assert.deepEqual(seen.map((s) => s.signature), [undefined, seen[1].signature, seen[1].signature]);

  // It was taken after all: the person hears it once, and only then pays again.
  chain["signature 1"] = HASH;
  await assert.rejects(pay(url, wallet), refused(/was paid for .*Nothing was paid now/));
  assert.equal(seen.length, 3);
  answer = shop;
  assert.equal((await pay(url, wallet)).body, "the data");
  assert.equal(signed, 2);
});

test("a payment that never landed is made anew, and one that nobody knows about is told", async () => {
  const shop = answer;
  answer = (req, res) => (req.headers["payment-signature"] ? void res.writeHead(402, { "PAYMENT-REQUIRED": ask() }).end() : shop(req, res));
  await assert.rejects(pay(url, wallet), refused(/did not accept .*same payment/));
  chain["signature 1"] = false;
  await closeAll(wallet);
  assert.equal(wallet.payments[0].status, "unpaid");
  await assert.rejects(pay(url, wallet), refused(/did not accept/));
  assert.equal(signed, 2);
  chain["signature 2"] = undefined;
  await assert.rejects(pay(url, wallet), refused(/not known whether/));
  assert.equal(wallet.payments[1].status, "forgotten");
  assert.equal(signed, 2);
});

test("a refusal says what became of the payment, not more", async () => {
  // The service refuses, and the chain knows how the payment ended.
  for (const [end, why] of [
    [HASH, /taken anyway/], [false, /Nothing was paid/], [undefined, /not known/], ["open", /at most once/],
  ] as const) {
    wallet.payments = [];
    signed = 0;
    answer = (req, res) => {
      if (req.headers["payment-signature"]) chain["signature 1"] = end;
      res.writeHead(402, { "PAYMENT-REQUIRED": ask() }).end();
    };
    await assert.rejects(pay(url, wallet), refused(why));
  }
});
