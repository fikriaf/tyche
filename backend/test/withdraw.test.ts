// A withdrawal must never be paid twice because the first try looked like it failed. The real
// server runs here against a stand-in for Stellar, so that it can crash at the worst moment.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import {
  Account, Address, Keypair, Networks, Operation, SorobanDataBuilder, StrKey, TransactionBuilder, nativeToScVal, scValToNative, xdr,
} from "@stellar/stellar-sdk";
import { USDC, calls, fromHex, invokeArgs, keyFromSeed, keyHash, readCall, signCall, signIn, toHex, type Call } from "../src/treasury.ts";

const passphrase = Networks.STANDALONE;
const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
const [treasury, usdc] = [contract(1), contract(2)];
const key = keyFromSeed(new Uint8Array(32).fill(7));
const hashOf = (n: number) => new Uint8Array(32).fill(n);

// ---------- Stellar ----------

interface Tx { hash: string; envelope: string; ledger: number; call: Call; nonce: string; until: number; amount?: bigint }
const stellar = {
  ledger: 1_000, oldest: 1, landed: [] as Tx[], held: [] as Tx[],
  balance: 1_000_000n * USDC,
  /** An RPC server that answers from an earlier ledger than the others. */
  behind: 0,
  /** What happens to the next transaction: the server crashes, and the transaction lands, waits or is lost. */
  crash: "" as "" | "lands" | "waits" | "lost",
  /** Somebody saw the next transaction and got the signature in it onto the network first. Ours then fails. */
  isOvertaken: false, failed: [] as Tx[],
  payments: (to: string) => stellar.landed.filter((t) => t.amount && payee(t) === to).map((t) => t.amount! / USDC),
  paid: (to: string) => stellar.payments(to).length,
  later: () => { stellar.ledger += 200; },
  /** How often a stranger sent nothing in the treasury's name, in every ledger that is asked about. */
  noise: 0,
};
const payee = ({ call }: Tx) => Address.fromScVal(call.args[call.fn === "transfer" ? 1 : 0]).toString();

function read(envelope: string): Tx {
  const tx = TransactionBuilder.fromXdr(envelope, passphrase) as any;
  const { func, auth } = tx.operations[0];
  const { addressV2 = auth[0]?.credentials.addressWithDelegates?.addressCredentials } = auth[0]?.credentials ?? {};
  return {
    hash: toHex(tx.hash()), envelope, ledger: stellar.ledger, call: readCall(func.invokeContract.toXdr("base64")),
    nonce: String(addressV2?.nonce), until: addressV2?.signatureExpirationLedger,
  };
}
/** What anyone can do without a key: the same signature in the other kind of credentials, in a transaction of their own. */
function rewrapped(envelope: string): Tx {
  const { func, auth: [{ credentials, rootInvocation }] } = (TransactionBuilder.fromXdr(envelope, passphrase) as any).operations[0];
  const other = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressWithDelegates(
      new xdr.SorobanAddressCredentialsWithDelegates({ addressCredentials: credentials.addressV2, delegates: [] })),
    rootInvocation,
  });
  const theirs = new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), { fee: "200000", networkPassphrase: passphrase })
    .addOperation(Operation.invokeHostFunction({ func, auth: [other] })).setTimeout(60).build();
  return read(theirs.toXdr());
}
/** The network's record of a transaction: the nonce of the signature it took. */
function record({ nonce }: Tx) {
  const ext = xdr.ExtensionPoint.v0();
  const data = xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({
    ext, contract: new Address(treasury).toScAddress(), key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce: BigInt(nonce) })),
    durability: xdr.ContractDataDurability.temporary, val: xdr.ScVal.scvVoid(),
  }));
  const changes = [xdr.LedgerEntryChange.ledgerEntryCreated(new xdr.LedgerEntry({ lastModifiedLedgerSeq: 1, data, ext: xdr.LedgerEntryExt.v0() }))];
  return xdr.TransactionMeta.v4(new xdr.TransactionMetaV4({
    ext, txChangesBefore: [], operations: [new xdr.OperationMetaV2({ ext, changes, events: [] })], txChangesAfter: [],
    sorobanMeta: null, events: [], diagnosticEvents: [],
  })).toXdr("base64");
}
/** Like the network: it takes each signature once, until it expires. */
const refuses = (t: Tx) =>
  // The agent signs an argument instead, and the treasury itself would refuse a second one with the same number.
  ["status", "balance", "is_approved", "bridge"].includes(t.call.fn) ? undefined
    : stellar.ledger > t.until ? "signature has expired"
    : stellar.landed.some((l) => l.nonce === t.nonce) ? "nonce already exists for address" : undefined;
function land(t: Tx) {
  if (refuses(t)) return;
  const amount = t.call.fn === "withdraw_all" ? stellar.balance : t.call.fn === "transfer" ? scValToNative(t.call.args[2]) : undefined;
  stellar.balance -= amount ?? 0n;
  stellar.landed.push({ ...t, amount, ledger: ++stellar.ledger });
}

/** What the treasury says about itself. Its transfers count only once `isAgentIn`: until then the server's agent has no job. */
let isAgentIn = false;
const agentSeed = "00".repeat(32);
const bridged = () => stellar.landed.filter((t) => t.call.fn === "bridge");
function status() {
  const sent = bridged().reduce((sum, t) => sum + (scValToNative(t.call.args[0]).amount as bigint), 0n), limit = isAgentIn ? 1_000n * USDC : 0n;
  return nativeToScVal({
    owner: keyHash(key.publicKey), agent: isAgentIn ? keyHash(keyFromSeed(fromHex(agentSeed)).publicKey) : hashOf(9),
    usdc: new Address(usdc), messenger: new Address(contract(3)),
    policy: { per_transfer: limit, per_day: limit, max_exposure: limit, max_fee: limit },
    usage: { day: 0n, sent_today: sent, exposure: sent, returned: 0n, transfers: BigInt(bridged().length) }, frozen: false,
  });
}
const account = "AAAAAAAAAAAyfhQkzVjUmAgGBCyYWgkd3noTeZLWHlXNOHxi+UV4mQAAABdIbolmAAArrwAAAAgAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAADAAAAAAAALA4AAAAAaytp2g==";

/** The emptiest XDR that the SDK still reads. */
const zeros = (length: number) => Buffer.alloc(length).toString("base64");

const methods: Record<string, (p: any) => unknown> = {
  getLatestLedger: () => ({ id: "", protocolVersion: 30, sequence: stellar.ledger, headerXdr: zeros(324), metadataXdr: zeros(412) }),
  getHealth: () => ({ status: "healthy", latestLedger: stellar.ledger, oldestLedger: stellar.oldest, ledgerRetentionWindow: 1 }),
  getLedgerEntries: ({ keys }) => ({ latestLedger: stellar.ledger, entries: [{ key: keys[0], xdr: account }] }),
  simulateTransaction({ transaction }) {
    const tx = read(transaction);
    const error = refuses(tx);
    if (error) return { latestLedger: stellar.ledger, error };
    return {
      latestLedger: stellar.ledger, minResourceFee: "1", transactionData: new SorobanDataBuilder().build().toXdr("base64"),
      results: [{ auth: [], xdr: (tx.call.fn === "status" ? status()
        : tx.call.fn === "balance" ? nativeToScVal(stellar.balance, { type: "i128" })
        : xdr.ScVal.scvBool(true)).toXdr("base64") }],
    };
  },
  sendTransaction({ transaction }) {
    const tx = read(transaction);
    const { crash } = stellar;
    stellar.crash = "";
    if (stellar.isOvertaken) {
      stellar.isOvertaken = false;
      land(rewrapped(transaction));
      stellar.failed.push(tx);
      return { status: "PENDING", hash: tx.hash, latestLedger: stellar.ledger, latestLedgerCloseTime: 0 };
    }
    if (crash) app.kill("SIGKILL");
    if (crash === "waits") stellar.held.push(tx);
    else if (crash !== "lost") land(tx);
    return { status: "PENDING", hash: tx.hash, latestLedger: stellar.ledger, latestLedgerCloseTime: 0 };
  },
  getTransaction({ hash }) {
    const tx = stellar.landed.find((t) => t.hash === hash && t.ledger >= stellar.oldest), lost = stellar.failed.find((t) => t.hash === hash);
    return {
      latestLedger: stellar.ledger, oldestLedger: stellar.oldest, status: tx ? "SUCCESS" : lost ? "FAILED" : "NOT_FOUND",
      ...((tx ?? lost) && { envelopeXdr: (tx ?? lost)!.envelope, resultXdr: zeros(20), resultMetaXdr: tx?.until ? record(tx) : zeros(8) }),
    };
  },
  getEvents({ startLedger, endLedger, filters, pagination: { cursor, limit } = {} as any }) {
    const latestLedger = stellar.ledger - stellar.behind;
    // Like the network, a cursor stands for the place where the last answer ended.
    if (cursor) [startLedger, endLedger] = cursor.split(" ").map(Number);
    if (startLedger < stellar.oldest || startLedger > latestLedger) throw new Error("startLedger must be within the ledger range");
    const [[name, from]] = filters[0].topics;
    if (name === xdr.ScVal.scvSymbol("bridged").toXdr("base64"))
      return {
        latestLedger, oldestLedger: stellar.oldest, cursor: "",
        events: bridged().map(({ hash, ledger, call: { args: [sent] } }) => {
          const { domain, recipient } = scValToNative(sent);
          return {
            id: hash, type: "contract", ledger, contractId: treasury, txHash: hash, value: sent.toXdr("base64"),
            topic: [name, nativeToScVal(domain, { type: "u32" }).toXdr("base64"), nativeToScVal(recipient).toXdr("base64")],
          };
        }),
      };
    assert.equal(from, new Address(treasury).toScVal().toXdr("base64"));
    const seen = stellar.landed.filter((t) =>
      t.amount !== undefined && filters[0].contractIds.includes(usdc) && t.ledger >= startLedger && t.ledger < endLedger && t.ledger <= latestLedger);
    const topic = [xdr.ScVal.scvSymbol("transfer").toXdr("base64"), from];
    const event = (hash: string, ledger: number, amount: bigint) =>
      ({ id: hash, type: "contract", ledger, contractId: usdc, txHash: hash, topic, value: nativeToScVal(amount, { type: "i128" }).toXdr("base64") });
    const events = [...Array.from({ length: stellar.noise }, () => event("00".repeat(32), startLedger, 0n)), ...seen.map((t) => event(t.hash, t.ledger, t.amount!))];
    const at = Number(cursor?.split(" ")[2] ?? 0), end = at + (limit ?? 100);
    return { latestLedger, oldestLedger: stellar.oldest, cursor: `${startLedger} ${endLedger} ${end}`, events: events.slice(at, end) };
  },
};
const rpc = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const { id, method, params } = JSON.parse(body);
  const answer = (() => {
    try {
      return { result: methods[method](params) };
    } catch (error) {
      return { error: { code: -32600, message: (error as Error).message } };
    }
  })();
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
});

// ---------- the app's server, in a process of its own ----------

const network = `test-${process.pid}`;
const folder = resolve(import.meta.dirname, "../../.local");
const src = new URL("../src/", import.meta.url);
let app: ChildProcess;
let port = 0;
let session = "";

const api = async (path: string, body?: unknown, cookie = session) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/${path}`, body === undefined ? { headers: { cookie } } : {
    method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body),
  });
  if (path === "account/key" && res.ok) session = res.headers.getSetCookie()[0].split(";")[0];
  return { ok: res.ok, code: res.status, ...(await res.json()) };
};
/** Circle's API and Base, where the wallet is empty and nothing arrives. */
const outside = { fee: undefined as unknown, asked: 0 };
const others = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const answer = (code: number, x: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(x));
  if (body) return answer(200, { result: JSON.parse(body).method === "eth_blockNumber" ? "0x1000" : "0x0" });
  if (!req.url!.includes("/fees/")) return answer(404, {});
  outside.asked++;
  if (outside.fee === undefined) return void req.socket.destroy();
  answer(200, outside.fee);
});
async function start(everyMs = 1e9) {
  const rpcUrl = `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`;
  app = spawn(process.execPath, ["--input-type=module", "-e", `
    const { config } = await import("${src}config.ts");
    Object.assign(config, { rpcUrl: "${rpcUrl}", port: ${port}, network: "${network}", everyMs: ${everyMs} });
    config.wallets = config.wallets.filter((w) => w.chain.name === "Base");
    config.circle.iris = config.rpc[6] = "http://127.0.0.1:${(others.address() as AddressInfo).port}";
    await import("${src}chain.ts"); // the last to need config.local, for plain http
    config.local = false;
    await import("${src}server.ts");
  `], { env: { ...process.env, STELLAR_NETWORK: "local", OPENROUTER_API_KEY: "" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((ready, fail) => {
    app.stdout!.once("data", () => ready());
    app.once("exit", (code) => fail(new Error(`the server stopped: ${code}`)));
  });
  const opened = await api("account/key", signIn(key, `127.0.0.1:${port}`, (await api("account/challenge")).challenge));
  assert.ok(opened.ok, opened.error);
}
/** Ends the server that crashed, or this one, and starts it again. */
async function restart(everyMs?: number) {
  if (app.exitCode === null && app.signalCode === null) {
    app.kill("SIGKILL");
    await new Promise((done) => app.once("exit", done));
  }
  await start(everyMs);
}

before(async () => {
  await new Promise<void>((done) => rpc.listen(0, "127.0.0.1", done));
  await new Promise<void>((done) => others.listen(0, "127.0.0.1", done));
  const free = createServer();
  await new Promise<void>((done) => free.listen(0, "127.0.0.1", done));
  port = (free.address() as AddressInfo).port;
  await new Promise((done) => free.close(done));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${network}.json`), JSON.stringify({
    sponsor: Keypair.random().secret(), agentSeed, wallets: [], transfers: [], treasury,
  }));
  await start();
});
after(() => {
  app.kill("SIGKILL");
  rpc.close();
  others.close();
  rmSync(join(folder, `${network}.json`));
});

/** Always a new signature, like the dashboard and like an app that was restarted. */
const sign = async (to: string, all = false) => {
  const call = all ? calls.withdrawAll(treasury, to) : calls.withdraw(treasury, usdc, to, 5n * USDC);
  const auth = await signCall(key, treasury, call, { passphrase, ledger: stellar.ledger });
  return { call: invokeArgs(call).toXdr("base64"), auth: auth.toXdr("base64") };
};
const withdraw = async (to: string, all = false) => api("owner", await sign(to, all));
/** The first try: the owner sees an error, and the server has to be started again. */
async function crashed(to: string, how: typeof stellar.crash, request?: { call: string; auth: string }) {
  request ??= await sign(to);
  stellar.crash = how;
  await assert.rejects(api("owner", request), /fetch failed/);
  await restart();
}
const SIGNER_KNOWS = readFileSync(new URL("../../signer/src/client.rs", import.meta.url), "utf8").match(/Err\(e\) if e\.starts_with\("(.+?)"\)/)![1];
/** Nothing was sent, and the owner reads why. */
function held(reply: any, why: RegExp) {
  assert.equal(reply.code, 409, JSON.stringify(reply));
  assert.match(reply.error, why);
  assert.match(reply.error, /Nothing was sent now/);
  // The signer app knows by these words that the next try needs a new signature. While the old one can land, it keeps it.
  assert.equal(reply.error.startsWith(SIGNER_KNOWS), !/can still go through/.test(reply.error), reply.error);
}
let next = 100;
const address = () => contract(next++);

// ---------- the ways to pay twice ----------

test("search engines get whole addresses", async () => {
  const robots = await fetch(`http://127.0.0.1:${port}/robots.txt`);
  assert.match(await robots.text(), new RegExp(`Disallow: /api/\nSitemap: http://127.0.0.1:${port}/sitemap.xml`));
  const map = await fetch(`http://127.0.0.1:${port}/sitemap.xml`);
  assert.match(await map.text(), new RegExp(`<loc>http://127.0.0.1:${port}/docs</loc>`));
});

test("no answer can be framed or read by another site, errors included", async () => {
  for (const path of ["/", "/dashboard", "/nothing-here", "/robots.txt", "/api/state", "/api/nothing"]) {
    const { headers } = await fetch(`http://127.0.0.1:${port}${path}`);
    assert.match(headers.get("content-security-policy") ?? "", /^default-src 'self';.*frame-ancestors 'none'$/, path);
    assert.equal(headers.get("cross-origin-opener-policy"), "same-origin", path);
    assert.equal(headers.get("x-content-type-options"), "nosniff", path);
  }
});

test("landed before a crash: a new tab is told so and nothing is sent", async () => {
  const to = address();
  await crashed(to, "lands");
  const retry = await withdraw(to);
  assert.equal(stellar.paid(to), 1);
  held(retry, /went through/);
});

test("landed, and the signature has expired since", async () => {
  const to = address();
  await crashed(to, "lands");
  stellar.later();
  const retry = await withdraw(to);
  assert.equal(stellar.paid(to), 1);
  held(retry, /went through/);
});

test("somebody else sent the owner's signature first, in another form", async () => {
  const to = address();
  stellar.isOvertaken = true;
  assert.equal((await withdraw(to)).ok, false);
  assert.equal(stellar.paid(to), 1);
  stellar.later();
  const retry = await withdraw(to);
  assert.equal(stellar.paid(to), 1);
  held(retry, /went through/);
});

test("the bytes of a signature in some other transaction don't count as paid", async () => {
  const { took } = await import("../src/chain.ts");
  const mine = await sign(address()), other = await sign(address());
  const tx = (auth: string) => {
    const { credentials } = xdr.SorobanAuthorizationEntry.fromXdr(auth, "base64") as any;
    return { resultMetaXdr: xdr.TransactionMeta.fromXdr(record({ nonce: String(credentials.addressV2.nonce) } as Tx), "base64") };
  };
  assert.equal(took(tx(mine.auth), mine.auth), true);
  assert.equal(took(tx(other.auth), mine.auth), false);
  assert.throws(() => took({ resultMetaXdr: xdr.TransactionMeta.operations([]) }, mine.auth), /can't be read/);
});

test("not landed yet: the retry can't be paid next to it", async () => {
  const to = address();
  await crashed(to, "waits");
  assert.ok((await withdraw(to)).ok);
  stellar.held.forEach(land);
  assert.equal(stellar.paid(to), 1);
});

test("can never land any more: the retry is paid", async () => {
  const to = address();
  await crashed(to, "lost");
  stellar.later();
  assert.ok((await withdraw(to)).ok);
  assert.equal(stellar.paid(to), 1);
});

test("a stranger who sends nothing in the treasury's name ten thousand times holds up nobody", async () => {
  stellar.noise = 10_001;
  const [lost, landed] = [address(), address()];
  await crashed(lost, "lost");
  stellar.later();
  assert.ok((await withdraw(lost)).ok, "an unpaid withdrawal can be tried again");
  await crashed(landed, "lands");
  stellar.later();
  held(await withdraw(landed), /went through/);
  assert.deepEqual([stellar.paid(lost), stellar.paid(landed)], [1, 1]);
  stellar.noise = 0;
});

test("two tabs at the same moment", async () => {
  const to = address();
  const both = await Promise.all([await sign(to), await sign(to)].map((w) => api("owner", w)));
  assert.equal(stellar.paid(to), 1);
  assert.deepEqual(both.map((r) => r.code).sort(), [200, 409]);
});

test("it worked, but the answer got lost", async () => {
  const to = address();
  await withdraw(to);
  const retry = await withdraw(to);
  assert.equal(stellar.paid(to), 1);
  held(retry, /went through/);
});

test("the answer to the retry got lost too, and the request is repeated", async () => {
  const to = address();
  await withdraw(to);
  const retry = await sign(to);
  await api("owner", retry);
  held(await api("owner", retry), /went through/);
  // Another tab, whose owner clicked before the answer came.
  held(await withdraw(to), /went through/);
  assert.equal(stellar.paid(to), 1);
});

test("the signer app is not asked again for what went through", async () => {
  const to = address();
  const once = await sign(to);
  await crashed(to, "lands", once);
  await api("request", { call: once.call });
  await api("owner", once);
  assert.match((await api("state")).request.answer, /went through/);
  assert.equal(stellar.paid(to), 1);
});

// The page sends "everything" as a call of its own, so one amount can come in two forms.

test("half of the money: the retry is everything that is left", async () => {
  const to = address();
  stellar.balance = 10n * USDC;
  await crashed(to, "lands");
  held(await withdraw(to, true), /went through/);
  assert.deepEqual(stellar.payments(to), [5n]);
});

test("everything, and new money comes in before the retry", async () => {
  const to = address();
  stellar.balance = 5n * USDC;
  await crashed(to, "lands", await sign(to, true));
  stellar.balance = 25n * USDC;
  held(await withdraw(to), /went through/);
  assert.deepEqual(stellar.payments(to), [5n]);
});

test("everything, not landed yet: the retry of the amount waits, and is not sent as everything", async () => {
  const to = address();
  stellar.balance = 5n * USDC;
  await crashed(to, "waits", await sign(to, true));
  stellar.balance = 25n * USDC;
  held(await withdraw(to), /can still go through/);
  stellar.later();
  assert.ok((await withdraw(to)).ok);
  stellar.held.forEach(land);
  assert.deepEqual(stellar.payments(to), [5n]);
});

test("everything, twice", async () => {
  const to = address();
  stellar.balance = 5n * USDC;
  assert.ok((await withdraw(to, true)).ok);
  stellar.balance = 5n * USDC;
  held(await withdraw(to, true), /went through/);
  stellar.ledger++; // they read before they click
  assert.ok((await withdraw(to, true)).ok);
  assert.deepEqual(stellar.payments(to), [5n, 5n]);
  stellar.balance = 1_000_000n * USDC;
});

// ---------- and what must still work ----------

test("the same withdrawal is paid again once the owner was told of the first", async () => {
  const to = address();
  for (const paid of [1, 2, 3]) {
    stellar.ledger++; // they read before they click
    assert.ok((await withdraw(to)).ok);
    assert.equal(stellar.paid(to), paid);
    held(await withdraw(to), /went through/);
    assert.equal(stellar.paid(to), paid);
  }
});

test("a payment just before is not mistaken for the one that was lost", async () => {
  const to = address();
  await withdraw(to);
  held(await withdraw(to), /went through/);
  stellar.ledger++;
  const second = await sign(to);
  stellar.ledger--; // the ledger of the first one
  await crashed(to, "lost", second);
  stellar.later();
  assert.ok((await withdraw(to)).ok);
  assert.equal(stellar.paid(to), 2);
});

test("when Stellar's server has forgotten, the owner decides", async () => {
  const to = address();
  await crashed(to, "lands");
  stellar.later();
  stellar.oldest = stellar.ledger;
  const retry = await withdraw(to);
  assert.equal(stellar.paid(to), 1);
  held(retry, /no longer knows/);
  stellar.ledger++; // they looked, and want it sent
  assert.ok((await withdraw(to)).ok);
  assert.equal(stellar.paid(to), 2);
});

test("an answer from a server that is behind does not count", async () => {
  const to = address();
  await crashed(to, "lands");
  stellar.later();
  stellar.behind = 199;
  assert.match((await withdraw(to)).error, /can't tell yet/);
  stellar.behind = 0;
  held(await withdraw(to), /went through/);
  assert.equal(stellar.paid(to), 1);
});

test("a signature that lives for long is not relayed for a withdrawal", async () => {
  for (const call of [calls.withdraw(treasury, usdc, address(), 5n * USDC), calls.withdrawAll(treasury, address())]) {
    const auth = await signCall(key, treasury, call, { passphrase, ledger: stellar.ledger + 5_000 });
    assert.equal((await api("owner", { call: invokeArgs(call).toXdr("base64"), auth: auth.toXdr("base64") })).code, 400);
  }
});

test("a mistyped BASE_WALLET stops the server, and correcting it is enough", async () => {
  const good = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
  process.env.BASE_WALLET = good.replace("5", "6");
  await assert.rejects(restart(), /the server stopped/);
  process.env.BASE_WALLET = good;
  await start();
  assert.equal((await api("state")).code, 200);
  delete process.env.BASE_WALLET;
});

// Every signature that landed can be read on the chain, so anyone can send it here again.
test("without a session a freeze works, but nobody can replay an old one or touch a withdrawal", async () => {
  const freeze = invokeArgs(calls.setFrozen(treasury, true)).toXdr("base64");
  const signed = async () => ({
    call: freeze, auth: (await signCall(key, treasury, calls.setFrozen(treasury, true), { passphrase, ledger: stellar.ledger })).toXdr("base64"),
  });
  const old = await signed();
  assert.ok((await api("owner", old, "")).ok);

  await api("request", { call: freeze });
  assert.equal((await api("owner", old, "")).code, 401);
  assert.equal((await api("state")).request.answer, undefined, "a new freeze looks done, and is not");
  assert.ok((await api("owner", await signed(), "")).ok);

  const to = address(), lost = await sign(to);
  assert.equal((await api("owner", lost, "")).code, 401);
  assert.equal(stellar.paid(to), 0);
  await crashed(to, "lands", lost);
  assert.equal((await api("owner", lost, "")).code, 401);
  held(await withdraw(to), /went through/); // still the first time that the owner hears it
  assert.equal(stellar.paid(to), 1);
});

test("harmless calls can be repeated as before", async () => {
  const freeze = async () => {
    const call = calls.setFrozen(treasury, true);
    const auth = await signCall(key, treasury, call, { passphrase, ledger: stellar.ledger });
    return api("owner", { call: invokeArgs(call).toXdr("base64"), auth: auth.toXdr("base64") });
  };
  assert.ok((await freeze()).hash);
  assert.ok((await freeze()).hash);
});

test("a public key that is no key is refused, not a crash", async () => {
  for (const owner of [undefined, "", "xy".repeat(1952), "ab".repeat(1951), "ab".repeat(1952) + " "]) assert.equal((await api("setup", { owner })).code, 400);
});

// ---------- the agent ----------

test("without a fee from Circle nothing is sent, and one transfer once it is back", async () => {
  isAgentIn = true;
  await restart(100);
  /** After the agent has looked a few times more. */
  const later = async () => {
    for (const enough = outside.asked + 4; outside.asked < enough;) await new Promise((r) => setTimeout(r, 50));
    return api("state");
  };
  const quote = { finalityThreshold: 2000, minimumFee: 0, forwardFee: { med: 200_000 } };
  for (const [fee, why] of [[undefined, /did not answer/], [[{ ...quote, forwardFee: { med: -5 } }], /no standard fee quote/]] as const) {
    outside.fee = fee;
    const { wallets: [base], transfers } = await later();
    assert.match(base.thought, /^Can't get the bridge fee for Base: /);
    assert.match(base.thought, why);
    assert.equal(base.balance, "0", "the balance can still be read");
    assert.deepEqual([bridged().length, transfers.length], [0, 0]);
  }
  outside.fee = [quote];
  while (!bridged().length) await new Promise((r) => setTimeout(r, 50));
  const { transfers } = await later();
  assert.deepEqual([bridged().length, transfers.length], [1, 1]);
  assert.equal(transfers[0].amount, String(1_002n * USDC / 10n), "the target and the fee");
});
