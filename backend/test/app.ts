// The real server in a process of its own, for tests that ask it over http. Its clock can be moved. Only Stellar is a
// stand-in, which knows one treasury.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { Address, Keypair, Networks, SorobanDataBuilder, StrKey, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { keyFromSeed, keyHash, signIn, type Key } from "../src/treasury.ts";

export const contract = (n: number) => StrKey.encodeContract(new Uint8Array(32).fill(n));
export const treasury = contract(1);
export const owner = keyFromSeed(new Uint8Array(32).fill(7)), stranger = keyFromSeed(new Uint8Array(32).fill(8));
export const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

// ---------- Stellar ----------

const status = nativeToScVal({
  owner: keyHash(owner.publicKey), agent: new Uint8Array(32).fill(9), usdc: new Address(contract(2)), messenger: new Address(contract(3)),
  policy: { per_transfer: 0n, per_day: 0n, max_exposure: 0n, max_fee: 0n },
  usage: { day: 0n, sent_today: 0n, exposure: 0n, returned: 0n, transfers: 0n }, frozen: false,
});
const account = "AAAAAAAAAAAyfhQkzVjUmAgGBCyYWgkd3noTeZLWHlXNOHxi+UV4mQAAABdIbolmAAArrwAAAAgAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAAAAAAAAAAAAAAAAAADAAAAAAAALA4AAAAAaytp2g==";
const zeros = (length: number) => Buffer.alloc(length).toString("base64");
export const rpc = createServer(async (req, res) => {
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
export const listen = (server: ReturnType<typeof createServer>) =>
  new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));

export type Headers = Record<string, string>;
export interface Reply { code: number; body: any; headers: IncomingHttpHeaders }

export class App {
  port = 0;
  said = "";
  routes: string[] = [];
  process!: ChildProcess;
  readonly network: string;
  readonly settings: Record<string, string>;
  constructor(name: string, hasTreasury: boolean, settings: Record<string, string> = {}) {
    this.settings = settings;
    this.network = `test-${name}-${process.pid}`;
    mkdirSync(folder, { recursive: true });
    writeFileSync(this.file(), JSON.stringify({
      sponsor: Keypair.random().secret(), agentSeed: "00".repeat(32), wallets: [], transfers: [], ...(hasTreasury && { treasury }),
    }));
  }
  file = (end = "") => join(folder, `${this.network}${end}.json`);
  /** Who did what, as the server wrote it down. */
  activity = (): any[] => readFileSync(this.file("-activity") + "l", "utf8").trim().split("\n").map((line) => JSON.parse(line));
  clean() {
    this.process.kill("SIGKILL");
    for (const end of [".json", "-account.json", "-activity.jsonl"]) rmSync(join(folder, `${this.network}${end}`), { force: true });
  }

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
    `], { env: { ...process.env, STELLAR_NETWORK: "local", ...this.settings }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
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
export const cookies = (reply: Reply, only = /./): Headers =>
  ({ cookie: (reply.headers["set-cookie"] ?? []).map((c) => c.split(";")[0]).filter((c) => only.test(c)).join("; ") });
export const KNOWN = /known/, SESSION = /^(?!.*known)/;
export const me = { name: "Ada", password: "correct horse battery" };
export const signUp = (app: App, over: object = {}) => app.ask("POST /api/account/sign-up", { ...me, code: app.code(), ...over });
export const signInTo = (app: App, over: object = {}, headers?: Headers) => app.ask("POST /api/account/sign-in", { ...me, ...over }, headers);
export const isIn = async (app: App, headers: Headers) => (await app.ask("GET /api/state", {}, headers)).code === 200;
export const host = (app: App) => `127.0.0.1:${app.port}`;
export async function withKey(app: App, key: Key, change: (proof: ReturnType<typeof signIn>) => object = (p) => p, at = host(app)) {
  const { challenge } = (await app.ask("GET /api/account/challenge")).body;
  return app.ask("POST /api/account/key", change(signIn(key, at, challenge)));
}
