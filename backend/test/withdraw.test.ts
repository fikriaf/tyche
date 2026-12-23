// A withdrawal must never be paid twice because the first try looked like it failed. The real
// server runs here against a stand-in for Stellar, so that it can crash at the worst moment.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { Address, Keypair, Networks, SorobanDataBuilder, StrKey, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { USDC, calls, invokeArgs, keyFromSeed, keyHash, readCall, signCall, toHex, type Call } from "../src/treasury.ts";

const passphrase = Networks.STANDALONE;
const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
const [treasury, usdc] = [contract(1), contract(2)];
const key = keyFromSeed(new Uint8Array(32).fill(7));
const hashOf = (n: number) => new Uint8Array(32).fill(n);

// ---------- Stellar ----------

interface Tx { hash: string; envelope: string; ledger: number; call: Call; nonce: string; until: number }
const stellar = {
  ledger: 1_000, oldest: 1, landed: [] as Tx[], held: [] as Tx[],
  /** An RPC server that answers from an earlier ledger than the others. */
  behind: 0,
  /** What happens to the next transaction: the server crashes, and the transaction lands, waits or is lost. */
  crash: "" as "" | "lands" | "waits" | "lost",
  paid: (to: string) => stellar.landed.filter((t) => t.call.contract === usdc && readTo(t) === to).length,
  later: () => { stellar.ledger += 200; },
};
const readTo = (t: Tx) => Address.fromScVal(t.call.args[1]).toString();

function read(envelope: string): Tx {
  const tx = TransactionBuilder.fromXdr(envelope, passphrase) as any;
  const { func, auth } = tx.operations[0];
  const { addressV2 } = auth[0]?.credentials ?? {};
  return {
    hash: toHex(tx.hash()), envelope, ledger: stellar.ledger, call: readCall(func.invokeContract.toXdr("base64")),
    nonce: String(addressV2?.nonce), until: addressV2?.signatureExpirationLedger,
  };
}
/** Like the network: it takes each signature once, until it expires. */
const refuses = (t: Tx) =>
  t.call.fn === "status" ? undefined
    : stellar.ledger > t.until ? "signature has expired"
    : stellar.landed.some((l) => l.nonce === t.nonce) ? "nonce already exists for address" : undefined;
function land(t: Tx) {
  if (!refuses(t)) stellar.landed.push({ ...t, ledger: ++stellar.ledger });
}

const status = nativeToScVal({
  owner: keyHash(key.publicKey), agent: hashOf(9), usdc: new Address(usdc), messenger: new Address(contract(3)),
  policy: { per_transfer: 0n, per_day: 0n, max_exposure: 0n, max_fee: 0n },
  usage: { day: 0n, sent_today: 0n, exposure: 0n, returned: 0n, transfers: 0n }, frozen: false,
});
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
      results: [{ auth: [], xdr: (tx.call.fn === "status" ? status : xdr.ScVal.scvVoid()).toXdr("base64") }],
    };
  },
  sendTransaction({ transaction }) {
    const tx = read(transaction);
    const { crash } = stellar;
    stellar.crash = "";
    if (crash) app.kill("SIGKILL");
    if (crash === "waits") stellar.held.push(tx);
    else if (crash !== "lost") land(tx);
    return { status: "PENDING", hash: tx.hash, latestLedger: stellar.ledger, latestLedgerCloseTime: 0 };
  },
  getTransaction({ hash }) {
    const tx = stellar.landed.find((t) => t.hash === hash && t.ledger >= stellar.oldest);
    return {
      latestLedger: stellar.ledger, oldestLedger: stellar.oldest, status: tx ? "SUCCESS" : "NOT_FOUND",
      ...(tx && { envelopeXdr: tx.envelope, resultXdr: zeros(20), resultMetaXdr: zeros(8) }),
    };
  },
  getEvents({ startLedger, endLedger, filters }) {
    const latestLedger = stellar.ledger - stellar.behind;
    if (startLedger < stellar.oldest || startLedger > latestLedger) throw new Error("startLedger must be within the ledger range");
    const [[, from]] = filters[0].topics;
    assert.equal(from, new Address(treasury).toScVal().toXdr("base64"));
    const seen = stellar.landed.filter((t) =>
      filters[0].contractIds.includes(t.call.contract) && t.ledger >= startLedger && t.ledger < endLedger && t.ledger <= latestLedger);
    return {
      latestLedger, oldestLedger: stellar.oldest, cursor: "",
      events: seen.map((t) => ({
        id: t.hash, type: "contract", ledger: t.ledger, contractId: t.call.contract, txHash: t.hash,
        topic: [xdr.ScVal.scvSymbol("transfer").toXdr("base64"), from], value: t.call.args[2].toXdr("base64"),
      })),
    };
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

const api = async (path: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${port}/api/${path}`, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { ok: res.ok, code: res.status, ...(await res.json()) };
};
async function start() {
  const rpcUrl = `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`;
  app = spawn(process.execPath, ["--input-type=module", "-e", `
    const { config } = await import("${src}config.ts");
    Object.assign(config, { rpcUrl: "${rpcUrl}", port: ${port}, network: "${network}", everyMs: 1e9 });
    await import("${src}chain.ts"); // the last to need config.local, for plain http
    config.local = false;
    await import("${src}server.ts");
  `], { env: { ...process.env, STELLAR_NETWORK: "local", OPENROUTER_API_KEY: "" }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((ready, fail) => {
    app.stdout!.once("data", () => ready());
    app.once("exit", (code) => fail(new Error(`the server stopped: ${code}`)));
  });
}
/** Ends the server that crashed, or this one, and starts it again. */
async function restart() {
  if (app.exitCode === null && app.signalCode === null) {
    app.kill("SIGKILL");
    await new Promise((done) => app.once("exit", done));
  }
  await start();
}

before(async () => {
  await new Promise<void>((done) => rpc.listen(0, "127.0.0.1", done));
  const free = createServer();
  await new Promise<void>((done) => free.listen(0, "127.0.0.1", done));
  port = (free.address() as AddressInfo).port;
  await new Promise((done) => free.close(done));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${network}.json`), JSON.stringify({
    sponsor: Keypair.random().secret(), agentSeed: "00".repeat(32), wallets: [], transfers: [], treasury,
  }));
  await start();
});
after(() => {
  app.kill("SIGKILL");
  rpc.close();
  rmSync(join(folder, `${network}.json`));
});

/** Always a new signature, like the dashboard and like an app that was restarted. */
const sign = async (to: string) => {
  const call = calls.withdraw(treasury, usdc, to, 5n * USDC);
  const auth = await signCall(key, treasury, call, { passphrase, ledger: stellar.ledger });
  return { call: invokeArgs(call).toXdr("base64"), auth: auth.toXdr("base64") };
};
const withdraw = async (to: string) => api("owner", await sign(to));
/** The first try: the owner sees an error, and the server has to be started again. */
async function crashed(to: string, how: typeof stellar.crash, request?: { call: string; auth: string }) {
  request ??= await sign(to);
  stellar.crash = how;
  await assert.rejects(api("owner", request), /fetch failed/);
  await restart();
}
/** Nothing was sent, and the owner reads why. */
function held(reply: any, why: RegExp) {
  assert.equal(reply.code, 409, JSON.stringify(reply));
  assert.match(reply.error, why);
  assert.match(reply.error, /Nothing was sent now/);
}
let next = 100;
const address = () => contract(next++);

// ---------- the ways to pay twice ----------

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

test("state reports AI as disabled without a key", async () => {
  const state = await api("state");
  assert.equal(state.ai, null);
  assert.equal(state.aiStatus.configured, false);
  assert.equal(state.aiStatus.state, "disabled");
  assert.equal(state.aiStatus.last, null);
  assert.match(state.aiStatus.model, /deepseek/);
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
  const call = calls.withdraw(treasury, usdc, address(), 5n * USDC);
  const auth = await signCall(key, treasury, call, { passphrase, ledger: stellar.ledger + 5_000 });
  assert.equal((await api("owner", { call: invokeArgs(call).toXdr("base64"), auth: auth.toXdr("base64") })).code, 400);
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
