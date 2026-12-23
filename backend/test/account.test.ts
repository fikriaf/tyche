// Without a session the server says nothing and does nothing. Real requests against the real server, whose clock
// can be moved. Only Stellar is a stand-in, which knows one treasury.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Address, Keypair, Networks, SorobanDataBuilder, StrKey, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { calls, fromHex, invokeArgs, keyFromSeed, keyHash, signCall, signIn, toHex, type Key } from "../src/treasury.ts";

const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
const treasury = contract(1);
const owner = keyFromSeed(new Uint8Array(32).fill(7)), stranger = keyFromSeed(new Uint8Array(32).fill(8));
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

// ---------- Stellar ----------

const status = nativeToScVal({
  owner: keyHash(owner.publicKey), agent: new Uint8Array(32).fill(9), usdc: new Address(contract(2)), messenger: new Address(contract(3)),
  policy: { per_transfer: 0n, per_day: 0n, max_exposure: 0n, max_fee: 0n },
  usage: { day: 0n, sent_today: 0n, exposure: 0n, returned: 0n, transfers: 0n }, frozen: false,
});
const account = "AAAAAAAAAAAyfhQkzVjUmAgGBCyYWgkd3noTeZLWHlXNOHxi+UV4mQAAABdIbolmAAArrwAAAAgAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAADAAAAAAAALA4AAAAAaytp2g==";
const zeros = (length: number) => Buffer.alloc(length).toString("base64");
const rpc = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const { id, method, params } = JSON.parse(body);
  const isStatus = () => {
    const { func } = (TransactionBuilder.fromXdr(params.transaction, Networks.STANDALONE) as any).operations[0];
    return String(func.invokeContract.functionName) === "status";
  };
  const result = method === "getLedgerEntries" ? { latestLedger: 1_000, entries: [{ key: params.keys[0], xdr: account }] }
    : method === "getLatestLedger" ? { id: "", protocolVersion: 30, sequence: 1_000, headerXdr: zeros(324), metadataXdr: zeros(412) } : {
    latestLedger: 1_000, minResourceFee: "1", transactionData: new SorobanDataBuilder().build().toXdr("base64"),
    results: [{ auth: [], xdr: (method === "simulateTransaction" && isStatus() ? status : xdr.ScVal.scvVoid()).toXdr("base64") }],
  };
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
});

// ---------- the app's server, in a process of its own ----------

const folder = resolve(import.meta.dirname, "../../.local");
const src = new URL("../src/", import.meta.url);
const listen = (server: ReturnType<typeof createServer>) =>
  new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));

type Headers = Record<string, string>;
interface Reply { code: number; body: any; headers: IncomingHttpHeaders }

class App {
  port = 0;
  said = "";
  routes: string[] = [];
  process!: ChildProcess;
  readonly network: string;
  readonly domain?: string;
  constructor(name: string, hasTreasury: boolean, domain?: string) {
    this.domain = domain;
    this.network = `test-${name}-${process.pid}`;
    mkdirSync(folder, { recursive: true });
    writeFileSync(this.file(), JSON.stringify({
      sponsor: Keypair.random().secret(), agentSeed: "00".repeat(32), wallets: [], transfers: [], ...(hasTreasury && { treasury }),
    }));
  }
  file = (end = "") => join(folder, `${this.network}${end}.json`);

  async start() {
    if (!this.port) {
      const free = createServer();
      this.port = await listen(free);
      await new Promise((done) => free.close(done));
    }
    this.said = "";
    this.process = spawn(process.execPath, ["--input-type=module", "-e", `
      const real = Date.now;
      let later = 0;
      Date.now = () => real() + later;
      process.on("message", (ms) => {
        later += ms;
        process.send(process.cpuUsage().user / 1_000);
      });
      const { config } = await import("${src}config.ts");
      Object.assign(config, {
        rpcUrl: "http://127.0.0.1:${(rpc.address() as AddressInfo).port}", port: ${this.port}, network: "${this.network}", everyMs: 1e9,
      });
      await import("${src}chain.ts"); // the last to need config.local, for plain http
      config.local = false;
      const { routes } = await import("${src}server.ts");
      process.send(Object.keys(routes ?? {}));
    `], { env: { ...process.env, STELLAR_NETWORK: "local", DOMAIN: this.domain ?? "" }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    const routes = new Promise<string[]>((done) => this.process.once("message", (list) => done(list as string[])));
    await new Promise<void>((ready, fail) => {
      for (const out of [this.process.stdout!, this.process.stderr!]) out.on("data", (text) => {
        this.said += text;
        if (this.said.includes("on http://")) ready();
      });
      this.process.once("exit", (code) => fail(new Error(`the server stopped: ${code} ${this.said}`)));
    });
    this.routes = await routes;
  }
  async stop() {
    const ended = new Promise((done) => this.process.once("exit", done));
    this.process.kill("SIGKILL");
    await ended;
  }
  /** Moves the server's clock, and tells how many ms it has computed so far. */
  wait = (ms: number) => new Promise<number>((done) => {
    this.process.once("message", (used) => done(used as number));
    this.process.send(ms);
  });
  code = () => this.said.match(/one-time code: ([0-9a-f-]+)/)?.[1];

  ask(route: string, body: unknown = {}, headers: Headers = {}) {
    const [method, path] = route.split(" ");
    return new Promise<Reply>((done, fail) => {
      const call = request({ port: this.port, method, path, headers: { host: host(this), ...(method === "POST" && { "content-type": "application/json" }), ...headers } }, async (res) => {
        let text = "";
        for await (const chunk of res) text += chunk;
        done({ code: res.statusCode!, body: JSON.parse(text), headers: res.headers });
      }).on("error", fail);
      call.end(method === "POST" ? JSON.stringify(body) : undefined);
    });
  }
}

/** What a browser would send back. */
const cookies = (reply: Reply, only = /./): Headers =>
  ({ cookie: (reply.headers["set-cookie"] ?? []).map((c) => c.split(";")[0]).filter((c) => only.test(c)).join("; ") });
const KNOWN = /known/, SESSION = /^(?!.*known)/;
const me = { name: "Ada", password: "correct horse battery" };
const signUp = (app: App, over: object = {}) => app.ask("POST /api/account/sign-up", { ...me, code: app.code(), ...over });
const signInTo = (app: App, over: object = {}, headers?: Headers) => app.ask("POST /api/account/sign-in", { ...me, ...over }, headers);
const isIn = async (app: App, headers: Headers) => (await app.ask("GET /api/state", {}, headers)).code === 200;
const host = (app: App) => `127.0.0.1:${app.port}`;
async function withKey(app: App, key: Key, change: (proof: ReturnType<typeof signIn>) => object = (p) => p, at = host(app)) {
  const { challenge } = (await app.ask("GET /api/account/challenge")).body;
  return app.ask("POST /api/account/key", change(signIn(key, at, challenge)));
}

const empty = new App("new", false), old = new App("old", true), served = new App("served", true, "treasury.example.com");
let session: Headers = {};
before(async () => {
  await listen(rpc);
  await Promise.all([empty.start(), old.start(), served.start()]);
});
after(() => {
  rpc.close();
  for (const app of [empty, old, served]) {
    app.process.kill("SIGKILL");
    for (const end of ["", "-account"]) rmSync(app.file(end), { force: true });
  }
});

// ---------- without a session ----------

const OPEN = ["GET /api/account", "POST /api/account/sign-up", "POST /api/account/sign-in", "GET /api/account/challenge", "POST /api/account/key"];

test("every route asks for a session, except the ones that open it", async () => {
  for (const app of [empty, old]) {
    assert.ok(app.routes.includes("GET /api/state") && app.routes.length > 10);
    for (const route of app.routes) {
      const reply = await app.ask(route);
      if (OPEN.includes(route)) assert.notEqual(reply.code, 401, route);
      else assert.deepEqual([reply.code, reply.body], [401, { error: "Sign in first." }], route);
    }
  }
  assert.deepEqual((await old.ask("GET /api/account")).body, (await empty.ask("GET /api/account")).body);
});

test("a session that was never given out does not count", async () => {
  const name = cookies(await signUp(empty), SESSION).cookie.split("=")[0];
  for (const token of ["", "0", "undefined", "0".repeat(64), "__proto__", "constructor"])
    assert.ok(!(await isIn(empty, { cookie: `${name}=${token}` })), token);
});

test("nothing but the owner's freeze is relayed without a session, and nothing is given away", async () => {
  const network = { passphrase: Networks.STANDALONE, ledger: 1_000 };
  const relay = async (key: Key, call: Parameters<typeof signCall>[2]) => ({
    call: invokeArgs(call).toXdr("base64"), auth: (await signCall(key, treasury, call, network)).toXdr("base64"),
  });
  const freeze = calls.setFrozen(treasury, true);
  const { auth } = await relay(owner, freeze);
  for (const body of [
    await relay(stranger, freeze),
    { ...(await relay(owner, calls.setFrozen(treasury, false))), auth },
    await relay(owner, { ...freeze, contract: contract(5) }),
    await relay(owner, { ...freeze, fn: "status", args: [] }),
    await relay(owner, calls.setFrozen(treasury, false)),
    { call: "junk", auth: "junk" },
  ]) for (const app of [empty, old]) assert.deepEqual((await app.ask("POST /api/owner", body)).body, { error: "Sign in first." });
  // withdraw.test.ts relays real ones.
});

// ---------- sign up ----------

test("signing up takes the code from the server's log", async () => {
  assert.match(old.code()!, /^([0-9a-f]{4}-){4}[0-9a-f]{4}$/);
  for (const code of [undefined, "", "0000-0000-0000-0000-0000", empty.code(), `${old.code()}0`])
    assert.equal((await signUp(old, { code: code ?? null })).code, 403, code);
  for (const wrong of [
    { password: "elevenchars" }, { password: "x".repeat(257) }, { password: undefined }, { password: 123456789012 }, { name: " " }, { name: "n".repeat(65) },
  ]) assert.equal((await signUp(old, wrong)).code, 400, JSON.stringify(wrong));
  assert.deepEqual((await old.ask("GET /api/account")).body, { exists: false });
});

test("the first sign up claims the server, and an old treasury stays as it was", async () => {
  // Two at once with the right code: one wins.
  const both = await Promise.all([signUp(old), signUp(old, { name: "Eve" })]);
  assert.deepEqual(both.map((r) => r.code).sort(), [200, 409]);
  const won = both.find((r) => r.code === 200)!;
  session = cookies(won);
  assert.equal((await old.ask("GET /api/state", {}, session)).body.treasury, treasury);
  assert.equal((await signUp(old, { name: "Eve" })).code, 409);
  assert.deepEqual((await old.ask("GET /api/account")).body, { exists: true });
  assert.equal(typeof (await old.ask("GET /api/account", {}, session)).body.name, "string");
  if (won === both[1]) me.name = "Eve";
});

test("the cookie is out of reach of scripts and other sites, and the disk holds no password", async () => {
  const plain = (await signInTo(old)).headers["set-cookie"]!, safe = (await signInTo(old, {}, { origin: "https://treasury.test" })).headers["set-cookie"]!;
  for (const cookie of [...plain, ...safe]) assert.match(cookie, /; HttpOnly; SameSite=Strict; Path=\/api; Max-Age=\d+/);
  assert.ok(plain.every((c) => !c.includes("Secure")) && safe.every((c) => c.endsWith("; Secure")));
  const saved = readFileSync(old.file("-account"), "utf8");
  assert.ok(!saved.includes(me.password));
  assert.equal(statSync(old.file("-account")).mode & 0o777, 0o600);
  const token = session.cookie.match(/=(\w+)/)![1];
  for (const text of [saved, old.said]) assert.ok(!text.includes(token) && !text.includes(me.password));
});

// ---------- sign in and out ----------

test("a wrong name and a wrong password look the same and take the same time", async () => {
  const time = async (over: object) => {
    const start = await old.wait(0);
    const { code, body } = await signInTo(old, over);
    return { ms: (await old.wait(0)) - start, answer: { code, body } };
  };
  const name = await time({ name: "nobody" }), password = await time({ password: "not the password" });
  assert.deepEqual(name.answer, { code: 403, body: { error: "Wrong name or password." } });
  assert.deepEqual(password.answer, name.answer);
  assert.ok(name.ms > password.ms / 2 && password.ms > name.ms / 2, `${name.ms} ms and ${password.ms} ms`);
  assert.equal((await signInTo(old, { name: ` ${me.name.toUpperCase()} ` })).code, 200);
});

test("a new sign in gets a new token, and signing out ends only that session", async () => {
  const first = await signInTo(old), second = await signInTo(old, {}, cookies(first));
  assert.notEqual(cookies(first, SESSION).cookie, cookies(second, SESSION).cookie);
  assert.ok(!(await isIn(old, cookies(first))), "the replaced session still works");
  assert.ok(await isIn(old, cookies(second)));
  const out = await old.ask("POST /api/account/sign-out", {}, cookies(second));
  assert.equal(out.code, 200);
  assert.match(out.headers["set-cookie"]![0], /^\w+=; .*Max-Age=0/);
  assert.ok(!(await isIn(old, cookies(second))));
  assert.ok(await isIn(old, session));
});

test("another site can't use the session", async () => {
  for (const site of ["cross-site", "same-site"]) for (const route of ["GET /api/state", "POST /api/account/sign-in", "POST /api/request"])
    assert.equal((await old.ask(route, me, { ...session, "sec-fetch-site": site })).code, 403, `${site} ${route}`);
  assert.equal((await old.ask("POST /api/account/sign-out", {}, { ...session, "content-type": "text/plain" })).code, 415);
  assert.equal((await old.ask("GET /api/state", {}, { ...session, host: "evil.example" })).code, 421);
  assert.ok(await isIn(old, { ...session, "sec-fetch-site": "same-origin" }));
});

test("changing the password ends every other session", async () => {
  const [here, other] = [cookies(await withKey(old, owner)), cookies(await withKey(old, owner))];
  const next = "a different long password";
  const change = (password: string, next: string, headers: Headers) => old.ask("POST /api/account/password", { password, next }, headers);
  assert.equal((await change("not the password", next, here)).code, 403);
  assert.equal((await change(me.password, "short", here)).code, 400);
  assert.ok(await isIn(old, other));
  const done = await change(me.password, next, here);
  assert.equal(done.code, 200);
  for (const gone of [here, other, session]) assert.ok(!(await isIn(old, gone)));
  assert.equal((await signInTo(old)).code, 403);
  me.password = next;
  session = cookies(done);
  assert.ok(await isIn(old, session));
});

// ---------- guessing ----------

test("guessing slows a stranger down but not the owner's browser or key", async () => {
  await old.wait(2 * HOUR); // forgets the mistakes above
  const known = cookies(await signInTo(old), KNOWN);
  for (let i = 0; i < 5; i++) assert.equal((await signInTo(old, { password: `guess number ${i}` })).code, 403);
  const refused = await signInTo(old);
  assert.equal(refused.code, 429, "the sixth guess was checked");
  assert.match(refused.body.error, /Wait \d+ seconds/);
  // A mark that someone made up is a stranger's.
  assert.equal((await signInTo(old, {}, { cookie: known.cookie.replace(/.$/, (c) => (c === "0" ? "1" : "0")) })).code, 429);
  assert.equal((await signInTo(old, {}, known)).code, 200);
  assert.equal((await withKey(old, owner)).code, 200);
  await old.wait(MINUTE);
  assert.equal((await signInTo(old, { password: "one more guess" })).code, 403);
  assert.equal((await signInTo(old)).code, 429);
  await old.wait(MINUTE);
  assert.equal((await signInTo(old)).code, 200);
});

test("guesses at the same moment are not checked side by side", async () => {
  await old.wait(2 * HOUR);
  const all = await Promise.all(Array.from({ length: 12 }, (_, i) => signInTo(old, { password: `guess number ${i}` })));
  assert.ok(all.filter((r) => r.code === 403).length <= 5);
  assert.ok(all.every((r) => r.code === 403 || r.code === 429));
});

// ---------- the owner's key ----------

test("the owner's key opens a session, and nothing else does", async () => {
  assert.ok(await isIn(old, cookies(await withKey(old, owner))));
  assert.equal((await withKey(old, stranger)).code, 403);
  assert.equal((await withKey(empty, owner)).code, 403);
  const forged = [
    (p: any) => ({ ...p, signature: "00".repeat(3309) }), (p: any) => ({ ...p, key: toHex(stranger.publicKey) }), () => ({}),
    (p: any) => ({ ...p, challenge: `${p.challenge}0` }), (p: any) => ({ ...p, challenge: `9${p.challenge}` }),
  ];
  for (const change of forged) assert.equal((await withKey(old, owner, change)).code, 403);
  // Another server passes on our challenge to get in here.
  assert.equal((await withKey(old, owner, undefined, "evil.example")).code, 403);
  // And under its own address, for which the signer app did sign.
  const { challenge } = (await old.ask("GET /api/account/challenge")).body, at = "10.0.0.66:4000";
  assert.equal((await old.ask("POST /api/account/key", signIn(owner, at, challenge), { host: at })).code, 403);
});

test("a challenge works once and for a minute", async () => {
  const { challenge } = (await old.ask("GET /api/account/challenge")).body;
  const proof = signIn(owner, host(old), challenge);
  assert.equal((await old.ask("POST /api/account/key", proof)).code, 200);
  assert.equal((await old.ask("POST /api/account/key", proof)).code, 403);
  const late = (await old.ask("GET /api/account/challenge")).body.challenge;
  await old.wait(MINUTE + 1);
  assert.equal((await old.ask("POST /api/account/key", signIn(owner, host(old), late))).code, 403);
});

test("a signature for signing in is no order, and an order does not sign in", async () => {
  const context = (use: string) => ({ context: new TextEncoder().encode(`quantum-safe-treasury-v1/${use}`) });
  const { challenge } = (await old.ask("GET /api/account/challenge")).body;
  const said = new TextEncoder().encode(`${host(old)}\n${challenge}`);
  const { signature } = signIn(owner, host(old), challenge);
  assert.ok(ml_dsa65.verify(fromHex(signature), said, owner.publicKey, context("sign-in")));
  for (const use of ["auth", "transfer", "freeze", "new-owner"]) {
    assert.ok(!ml_dsa65.verify(fromHex(signature), said, owner.publicKey, context(use)), use);
    const order = toHex(ml_dsa65.sign(said, owner.secretKey, context(use)));
    assert.equal((await old.ask("POST /api/account/key", { challenge, key: toHex(owner.publicKey), signature: order })).code, 403, use);
  }
});

// ---------- time ----------

test("a session ends a day after its last use, and after a week in any case", async () => {
  const [left, open, used] = [cookies(await withKey(old, owner)), cookies(await withKey(old, owner)), cookies(await withKey(old, owner))];
  const idle = async () => (await old.ask("GET /api/state?idle", {}, open)).code;
  for (let day = 0; day < 7; day++) {
    await old.wait(DAY - 2 * MINUTE);
    assert.ok(await isIn(old, used), `day ${day}`);
    if (!day) assert.equal(await idle(), 200);
    if (day === 1) {
      assert.ok(!(await isIn(old, left)), "unused for two days");
      assert.equal(await idle(), 401, "a page that nobody touches kept its session");
    }
  }
  await old.wait(15 * MINUTE);
  assert.ok(!(await isIn(old, used)), "older than a week");
});

test("a lost password: without the account's file the server starts with a new code and the same treasury", async () => {
  await old.stop();
  await old.start();
  assert.equal(old.code(), undefined);
  assert.ok(!(await isIn(old, session)));
  assert.equal((await signInTo(old)).code, 200);
  await old.stop();
  rmSync(old.file("-account"));
  await old.start();
  assert.equal((await signUp(old, { code: empty.code() })).code, 403);
  const again = await signUp(old, { password: "my new long password" });
  assert.equal((await old.ask("GET /api/state", {}, cookies(again))).body.treasury, treasury);
});

test("behind a proxy: its name opens the server, and one guesser does not lock out the others", async () => {
  const at = "treasury.example.com", from = (ip: string) => ({ host: at, "x-forwarded-for": ip });
  const page = await served.ask("GET /api/account", {}, { host: at });
  assert.deepEqual([page.code, page.headers["strict-transport-security"]], [200, "max-age=31536000"]);
  assert.equal((await served.ask("GET /api/account", {}, { host: "evil.example" })).code, 421);
  const { challenge } = (await served.ask("GET /api/account/challenge")).body;
  assert.equal((await served.ask("POST /api/account/key", signIn(owner, at, challenge), { host: "evil.example" })).code, 421);
  assert.equal((await served.ask("POST /api/account/key", signIn(owner, at, challenge), { host: at })).code, 200);

  assert.equal((await signUp(served)).code, 200);
  // What a guesser puts in front of the list does not make a new caller, and neither does another address of one network.
  for (let i = 0; i < 5; i++)
    assert.equal((await signInTo(served, { password: `guess number ${i}` }, from(`10.0.0.${i}, 2001:db8:1:2::${i}`))).code, 403);
  assert.equal((await signInTo(served, {}, from("2001:db8:1:2:9:9:9:9"))).code, 429);
  assert.equal((await signInTo(served, {}, from("2001:db8:1:3::1"))).code, 200);
});
