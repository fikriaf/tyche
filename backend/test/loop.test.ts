// The real server and its loop, against stand-ins for Stellar's RPC, two EVM chains and Circle's API: what hangs or
// refuses somewhere must not reach what has nothing to do with it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { Address, Keypair, Networks, SorobanDataBuilder, StrKey, TransactionBuilder, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { USDC, calls, fromHex, invokeArgs, keyFromSeed, keyHash, readCall, signCall, signIn, toHex } from "../src/treasury.ts";

const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
const [treasury, usdc, messenger, purse] = [1, 2, 3, 4].map(contract);
const owner = keyFromSeed(new Uint8Array(32).fill(7)), agent = keyFromSeed(new Uint8Array(32));
const zeros = (n: number) => Buffer.alloc(n).toString("base64");
/** The fee payer, as the network keeps it. */
const account = "AAAAAAAAAAAyfhQkzVjUmAgGBCyYWgkd3noTeZLWHlXNOHxi+UV4mQAAABdIbolmAAArrwAAAAgAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAADAAAAAAAALA4AAAAAaytp2g==";
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const [ETHEREUM, BASE] = [0, 6];

/** Answers with JSON, or never when `answer` returns nothing. */
const json = (answer: (body: any) => unknown) => createServer(async (req, res) => {
  let body = "";
  for await (const part of req) body += part;
  const out = answer(body && JSON.parse(body));
  if (out !== undefined) res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
});
const listen = (server: ReturnType<typeof createServer>) =>
  new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));

interface Options { ethereum?: bigint; base?: bigint; refused?: number; purse?: "broken"; saved?: object }
async function world(o: Options = {}) {
  const w = { owner, transfers: 0n, exposure: 0n, frozenAt: 0, sentTo: [] as number[], isHanging: false, asked: 0 };
  const landed = new Map<string, string>();
  const ledger = 1000;
  const read = (envelope: string) => {
    const tx = TransactionBuilder.fromXdr(envelope, Networks.STANDALONE) as any;
    return { hash: toHex(tx.hash()), call: readCall(tx.operations[0].func.invokeContract.toXdr("base64")) };
  };
  const methods: Record<string, (params: any) => unknown> = {
    getLatestLedger: () => ({ id: "", protocolVersion: 30, sequence: ledger, headerXdr: zeros(324), metadataXdr: zeros(412) }),
    getHealth: () => ({ status: "healthy", latestLedger: ledger, oldestLedger: 1, ledgerRetentionWindow: 1 }),
    getLedgerEntries: ({ keys }) => ({ latestLedger: ledger, entries: [{ key: keys[0], xdr: account }] }),
    getEvents: () => ({ latestLedger: ledger, oldestLedger: 1, cursor: "", events: [] }),
    simulateTransaction({ transaction }) {
      const { call } = read(transaction);
      const refuse = (error: string) => ({ latestLedger: ledger, error });
      let value: xdr.ScVal = xdr.ScVal.scvBool(true);
      if (call.contract === purse) return refuse("HostError: Error(Storage, MissingValue)");
      if (call.fn === "status") {
        w.asked++;
        value = nativeToScVal({
          owner: keyHash(w.owner.publicKey), agent: keyHash(agent.publicKey), usdc: new Address(usdc), messenger: new Address(messenger),
          policy: { per_transfer: 100n * USDC, per_day: 250n * USDC, max_exposure: 400n * USDC, max_fee: USDC },
          usage: { day: 0n, sent_today: 0n, exposure: w.exposure, returned: 0n, transfers: w.transfers }, frozen: Boolean(w.frozenAt),
        });
      } else if (call.fn === "balance") value = nativeToScVal(1_000n * USDC, { type: "i128" });
      else if (call.fn === "bridge" && scValToNative(call.args[0]).domain === o.refused) return refuse("paused");
      return {
        latestLedger: ledger, minResourceFee: "1", transactionData: new SorobanDataBuilder().build().toXdr("base64"),
        results: [{ auth: [], xdr: value.toXdr("base64") }],
      };
    },
    sendTransaction({ transaction }) {
      const { hash, call } = read(transaction);
      if (call.fn === "freeze") w.frozenAt = Date.now();
      if (call.fn === "bridge") w.sentTo.push(scValToNative(call.args[0]).domain);
      landed.set(hash, transaction);
      return { status: "PENDING", hash, latestLedger: ledger, latestLedgerCloseTime: 0 };
    },
    getTransaction: ({ hash }) => ({
      latestLedger: ledger, oldestLedger: 1, status: landed.has(hash) ? "SUCCESS" : "NOT_FOUND",
      ...(landed.has(hash) && { envelopeXdr: landed.get(hash), resultXdr: zeros(20), resultMetaXdr: zeros(8) }),
    }),
  };
  const evm = (balance: bigint, canHang = false) => json(({ id, method }) => canHang && w.isHanging ? undefined
    : { jsonrpc: "2.0", id, result: method === "eth_blockNumber" ? "0x100" : `0x${balance.toString(16).padStart(64, "0")}` });
  const servers = [
    json(({ id, method, params }) => ({ jsonrpc: "2.0", id, result: methods[method](params) })),
    evm(o.base ?? 100_000_000n), evm(o.ethereum ?? 100_000_000n, true),
    json(() => [{ finalityThreshold: 2000, minimumFee: 0, forwardFee: { med: 20_000 } }]),
  ];
  const [rpc, base, ethereum, iris] = (await Promise.all(servers.map(listen))).map((port) => `http://127.0.0.1:${port}`);

  const folder = resolve(import.meta.dirname, "../../.local"), network = `loop-test-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const file = join(folder, `${network}.json`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, JSON.stringify({
    sponsor: Keypair.random().secret(), agentSeed: "00".repeat(32), wallets: [], transfers: [], treasury, ...(o.purse && { purse }), ...o.saved,
  }));
  const free = createServer(), port = await listen(free);
  await new Promise((done) => free.close(done));
  const src = new URL("../src/", import.meta.url);
  const app = spawn(process.execPath, ["--input-type=module", "-e", `
    const { config } = await import("${src}config.ts");
    Object.assign(config, { rpcUrl: "${rpc}", port: ${port}, network: "${network}", everyMs: 200 });
    Object.assign(config.rpc, { ${BASE}: "${base}", ${ETHEREUM}: "${ethereum}" });
    config.circle.iris = "${iris}";
    config.ai.key = undefined;
    await import("${src}chain.ts");
    config.local = false; // there is no network to set up
    await import("${src}server.ts");`], { env: { ...process.env, STELLAR_NETWORK: "local" }, stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  for (const out of [app.stdout, app.stderr]) out.on("data", (text) => (said += text));
  while (!said.includes("on http://")) {
    if (app.exitCode !== null) throw new Error(said);
    await sleep(20);
  }

  const send = (path: string, body?: object, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}/api/${path}`, body
    ? { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) } : { headers });
  const { challenge } = await (await send("account/challenge")).json();
  const opened = await send("account/key", signIn(owner, `127.0.0.1:${port}`, challenge));
  const cookie = opened.headers.getSetCookie()[0].split(";")[0];
  return {
    w, send, cookie,
    state: async () => (await send("state", undefined, { cookie })).json(),
    saved: () => JSON.parse(readFileSync(file, "utf8")),
    async until(what: () => unknown, ms: number) {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (what()) return true;
      return false;
    },
    async [Symbol.asyncDispose]() {
      const gone = new Promise((done) => app.once("exit", done));
      app.kill("SIGKILL");
      await gone;
      for (const server of servers) server.close().closeAllConnections();
      rmSync(file, { force: true });
    },
  };
}

test("a chain that Circle refuses does not keep money from the others", async () => {
  // Ethereum is the emptiest, so it comes first.
  await using a = await world({ ethereum: 0n, base: 40_000_000n, refused: ETHEREUM });
  assert.ok(await a.until(() => a.w.sentTo.length, 8_000), "nothing was sent to Base");
  assert.equal(a.w.sentTo[0], BASE);
  const { wallets } = await a.state();
  assert.match(wallets.find((x: any) => x.name === "Ethereum").thought, /Can't send to Ethereum: paused/);
});

test("a chain that hangs delays neither the alarm nor the dashboard", async () => {
  await using a = await world();
  assert.ok(await a.until(() => a.saved().seen, 5_000));
  a.w.isHanging = true;
  await sleep(500);
  a.w.transfers++;
  a.w.exposure += 100n * USDC;
  assert.ok(await a.until(() => a.w.frozenAt, 3_000), "a theft was not noticed in time");
  const from = Date.now();
  const { wallets, balance } = await a.state();
  assert.ok(Date.now() - from < 6_000, `the dashboard waited ${Date.now() - from} ms`);
  assert.equal(balance, String(1_000n * USDC));
  assert.equal(wallets.find((x: any) => x.name === "Ethereum").balance, null);
});

test("only a key that this server has becomes the agent's, and a theft voids the request for it", async () => {
  await using a = await world();
  const say = { cookie: a.cookie }, stranger = keyFromSeed(new Uint8Array(32).fill(9));
  const order = async (hash: Uint8Array) => {
    const call = calls.setAgent(treasury, hash);
    return { call: invokeArgs(call).toXdr("base64"), auth: (await signCall(owner, treasury, call, { passphrase: Networks.STANDALONE, ledger: 1000 })).toXdr("base64") };
  };
  // With a key from elsewhere, the server could not tell the agent's transfers from a thief's.
  const foreign = await order(keyHash(stranger.publicKey));
  for (const path of ["request", "owner"]) assert.equal((await a.send(path, foreign, say)).status, 409, path);

  const prepare = async () => (await (await a.send("agent-key", {}, say)).json()).agent as string;
  const first = await prepare(), good = await order(fromHex(first));
  assert.equal((await a.send("request", good, say)).status, 200);
  assert.equal((await a.state()).request.call, good.call);
  // Whoever has read the agent's key may have read the next one too.
  assert.ok(await a.until(() => a.saved().seen, 5_000));
  a.w.transfers++;
  a.w.exposure += 100n * USDC;
  assert.ok(await a.until(() => a.w.frozenAt, 3_000));
  assert.equal((await a.state()).request, undefined, "the page still offers the key that was thrown away");
  assert.equal((await a.send("owner", good, say)).status, 409);
  const second = await prepare();
  assert.notEqual(second, first);
  assert.equal((await a.send("owner", await order(fromHex(second)), say)).status, 200);
});

test("a session ends with the owner's key that opened it", async () => {
  await using a = await world();
  const look = async () => (await a.send("state", undefined, { cookie: a.cookie })).status;
  assert.equal(await look(), 200);
  a.w.owner = keyFromSeed(new Uint8Array(32).fill(8));
  await sleep(1_000);
  assert.equal(await look(), 401);
});

test("a purse that can't be read hides nothing else", async () => {
  await using a = await world({ purse: "broken" });
  const state = await a.state();
  assert.equal(state.treasury, treasury);
  assert.equal(state.purse, null);
});

test("strangers can't use up the questions that Stellar answers", async () => {
  await using a = await world();
  const call = calls.setFrozen(treasury, true);
  const auth = (await signCall(agent, treasury, call, { passphrase: Networks.STANDALONE, ledger: 1000 })).toXdr("base64");
  const freeze = { call: invokeArgs(call).toXdr("base64"), auth };
  const { challenge } = await (await a.send("account/challenge")).json();
  const before = a.w.asked, from = Date.now();
  for (let i = 0; i < 40; i++) {
    assert.equal((await a.send("owner", freeze)).status, 401);
    assert.equal((await a.send("account/key", signIn(agent, new URL((await a.send("account")).url).host, challenge))).status, 403);
  }
  // The loop asks too, five times a second.
  const loop = (Date.now() - from) / 200;
  assert.ok(a.w.asked - before < loop + 5, `${a.w.asked - before} questions`);
});

test("withdrawals that an older version wrote down are still known", async () => {
  const [to, amount] = [contract(9), 5n * USDC];
  const call = invokeArgs(calls.withdraw(treasury, usdc, to, amount)).toXdr("base64");
  const old = { auth: "AAAA", from: 990, until: 1010, at: 1, landed: true, told: 0 };
  await using a = await world({ saved: { withdrawals: { [call]: old } } });
  await a.until(() => a.saved().seen, 5_000);
  assert.deepEqual(a.saved().withdrawals, { [`${amount} to ${to}`]: { ...old, call } });
});
