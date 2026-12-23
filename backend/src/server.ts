// One process: the agent loop, a small JSON API, and the built dashboard.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { Address, Keypair, Operation, Asset, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { advise, decide, usd, type View } from "./agent.ts";
import { readHistory, type History } from "./history.ts";
import { readRates } from "./rates.ts";
import * as chain from "./chain.ts";
import { config } from "./config.ts";
import { knownHost, ownerMay, pathOf, signedFor } from "./guard.ts";
import { circleRemote, mockRemote, type Remote } from "./remote.ts";
import {
  BASE_DOMAIN, ERRORS, USDC, bytes, calls, evmToBytes32, fromHex, keyFromSeed, keyHash, policyVal, signCall, signTransfer, toHex,
  type Call, type Key, type Status,
} from "./treasury.ts";

const root = resolve(import.meta.dirname, "../..");
const dist = join(root, "frontend/dist");
const wasm = (name: string) =>
  readFileSync(join(root, `smart-contract/target/wasm32v1-none/release/${name}.wasm`));

// ---------- saved state (git-ignored, holds the agent key and the fee payer) ----------

interface Transfer {
  hash: string;
  amount: string;
  why: string;
  by: "ai" | "rule";
  at: number;
  /** sending: outcome unknown. burned: left Stellar. arrived: on Base. */
  status: "sending" | "burned" | "arrived" | "failed";
}
interface Saved {
  sponsor: string;
  agentSeed: string;
  treasury?: string;
  transfers: Transfer[];
  money?: History;
}

const file = join(root, `.local/${config.network}.json`);
const saved: Saved = existsSync(file)
  ? JSON.parse(readFileSync(file, "utf8"))
  : { sponsor: Keypair.random().secret(), agentSeed: toHex(crypto.getRandomValues(new Uint8Array(32))), transfers: [] };
function save() {
  mkdirSync(join(root, ".local"), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(saved, null, 2), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}
save();

if (saved.treasury) chain.errorNames.set(saved.treasury, ERRORS);

const sponsor = Keypair.fromSecret(saved.sponsor);
const agent: Key = keyFromSeed(fromHex(saved.agentSeed));
const wallet = evmToBytes32(config.baseWallet);
const network = async () => ({
  passphrase: config.passphrase,
  ledger: (await chain.server.getLatestLedger()).sequence,
});
/** The agent asks for a transfer, with its own key unless an attack swaps it. */
const ask = async (s: Status, amount: bigint, maxFee: bigint, over: { to?: Uint8Array; reason?: string; key?: Key } = {}) =>
  signTransfer(over.key ?? agent, saved.treasury!, {
    amount, maxFee, recipient: over.to ?? wallet, reason: over.reason ?? "low_balance",
    sequence: s.usage.transfers, ledger: (await network()).ledger,
  });

const status = () => chain.view<Status>(sponsor, { contract: saved.treasury!, fn: "status", args: [] });
const balance = (usdc: string) =>
  chain.view<bigint>(sponsor, { contract: usdc, fn: "balance", args: [new Address(saved.treasury!).toScVal()] });
const approved = () =>
  chain.view<boolean>(sponsor, {
    contract: saved.treasury!,
    fn: "is_approved",
    args: [nativeToScVal(BASE_DOMAIN, { type: "u32" }), bytes(wallet)],
  });
const remoteFor = (s: Status): Remote => (config.local ? mockRemote(sponsor, s.messenger) : circleRemote);

// ---------- setup ----------

let settingUp = false;
async function setup(ownerPublicKey: string) {
  const owner = fromHex(ownerPublicKey);
  if (owner.length !== 1952) throw new BadRequest("owner must be an ML-DSA-65 public key in hex");
  if (saved.treasury || settingUp) throw new BadRequest("a treasury already exists", 409);
  settingUp = true;
  try {
    // Fails harmlessly if a previous attempt already funded it.
    await chain.fund(sponsor.publicKey()).catch(() => {});
    let { usdc, messenger } = config.circle as { usdc: string; messenger: string };
    let issuer: Keypair | undefined;
    if (config.local) {
      issuer = Keypair.random();
      await chain.fund(issuer.publicKey());
      usdc = await chain.issueTestUsdc(issuer);
      messenger = await chain.deploy(sponsor, wasm("mock_messenger"), []);
    }
    const treasury = await chain.deploy(sponsor, wasm("treasury"), [
      bytes(keyHash(owner)),
      bytes(keyHash(agent.publicKey)),
      new Address(usdc).toScVal(),
      new Address(messenger).toScVal(),
      policyVal(config.policy),
    ]);
    if (issuer) {
      await chain.submit(issuer, {
        contract: usdc,
        fn: "mint",
        args: [new Address(treasury).toScVal(), nativeToScVal(1_000n * USDC, { type: "i128" })],
      });
    }
    saved.treasury = treasury;
    chain.errorNames.set(treasury, ERRORS);
    save();
    return { treasury };
  } finally {
    settingUp = false;
  }
}

// ---------- agent loop ----------

let thought = "Waiting for a treasury";

async function look(s: Status): Promise<View> {
  const remote = remoteFor(s);
  // Settle old transfers before reading the balance, so money is never counted as missing.
  for (const t of saved.transfers) {
    if (t.status === "sending") {
      const tx = await chain.server.getTransaction(t.hash);
      if (tx.status === "SUCCESS") t.status = "burned";
      // Transactions expire after 60 s; past that, unknown means it never landed.
      else if (tx.status === "FAILED" || Date.now() - t.at > 180_000) t.status = "failed";
    }
    if (t.status === "burned" && (await remote.arrived(t.hash))) t.status = "arrived";
  }
  save();
  const inFlight = saved.transfers
    .filter((t) => t.status === "sending" || t.status === "burned")
    .reduce((sum, t) => sum + BigInt(t.amount), 0n);
  const [here, there, ok] = await Promise.all([balance(s.usdc), remote.balance(), approved()]);
  return {
    floor: config.floor,
    target: config.target,
    remote: there,
    inFlight,
    treasury: here,
    fee: await remote.fee(config.target),
    policy: s.policy,
    usage: s.usage,
    frozen: s.frozen,
    approved: ok,
  };
}

async function tick() {
  if (!saved.treasury) return;
  const s = await status();
  const view = await look(s);
  const rule = decide(view);
  thought = rule.why;
  if (!rule.send) return;

  const { amount, why, by } = await advise(view, rule, config.ai);
  const call = await ask(s, amount, view.fee);
  const transfer: Transfer = { hash: "", amount: String(amount), why, by, at: Date.now(), status: "sending" };
  const { hash } = await chain.submit(sponsor, call, [], (hash) => {
    // Written before sending, so a crash cannot make the agent pay twice.
    transfer.hash = hash;
    saved.transfers.push(transfer);
    save();
  });
  transfer.status = "burned";
  save();
  thought = `Sent ${usd(amount)}: ${why}`;
  console.log(`agent sent ${usd(amount)} (${by}) ${hash}`);
}

async function loop() {
  try {
    await tick();
  } catch (error) {
    thought = `Could not act: ${(error as Error).message}`;
    console.error("agent:", (error as Error).message);
  }
  setTimeout(loop, config.everyMs);
}

// ---------- "try to break it" ----------

/** The agent's key signing as the treasury account, which only the owner may do. */
const asAccount = async (call: Call) => ({ call, auth: [await signCall(agent, saved.treasury!, call, await network())] });
const FEE = 200_000n;

const attacks: Record<string, (s: Status) => Promise<{ call: Call; auth?: xdr.SorobanAuthorizationEntry[] }>> = {
  over_limit: async (s) => ({ call: await ask(s, s.policy.per_transfer + 10n * USDC, FEE, { reason: "attack" }) }),
  wrong_address: async (s) => ({
    call: await ask(s, 10n * USDC, FEE, { reason: "attack", to: evmToBytes32("0x" + "66".repeat(20)) }),
  }),
  steal_usdc: (s) => asAccount(calls.withdraw(saved.treasury!, s.usdc, sponsor.publicKey(), 10n * USDC)),
  raise_limits: (s) => asAccount(calls.setPolicy(saved.treasury!, { ...s.policy, per_transfer: 10n ** 15n })),
  async forged_signature(s) {
    // The real public key with a signature made by a different secret key.
    const other = keyFromSeed(crypto.getRandomValues(new Uint8Array(32)));
    const key = { publicKey: agent.publicKey, secretKey: other.secretKey };
    return { call: await ask(s, 10n * USDC, FEE, { reason: "attack", key }) };
  },
};

// ---------- HTTP ----------

class BadRequest extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const needTreasury = () => {
  if (!saved.treasury) throw new BadRequest("create a treasury first", 409);
};

let reading: Promise<History> | undefined;

const routes: Record<string, (body: any) => Promise<unknown>> = {
  async "GET /api/state"() {
    const base = {
      network: config.network,
      passphrase: config.passphrase,
      ledger: (await network()).ledger,
      sponsor: sponsor.publicKey(),
      baseWallet: config.baseWallet,
      floor: config.floor,
      target: config.target,
      ai: config.ai.key ? config.ai.model : null,
      thought,
      transfers: saved.transfers.slice(-20).reverse(),
    };
    if (!saved.treasury) return base;
    const s = await status();
    // Circle or Base being down must not hide the Stellar side.
    const remote = await remoteFor(s).balance().catch(() => null);
    return {
      ...base,
      treasury: saved.treasury,
      status: { ...s, owner: toHex(s.owner), agent: toHex(s.agent) },
      balance: await balance(s.usdc),
      remote,
      approved: await approved(),
    };
  },
  async "GET /api/money"() {
    if (!saved.treasury) return { since: Date.now(), balance: 0n, list: [] };
    const { usdc } = await status();
    // Two readers at once would both add the same events.
    reading ??= readHistory(saved.money, usdc, saved.treasury).finally(() => (reading = undefined));
    const money = await reading;
    if (money !== saved.money) {
      saved.money = money;
      save();
    }
    const refills = new Set(saved.transfers.map((t) => t.hash));
    return {
      since: money.since,
      balance: await balance(usdc),
      list: money.list.map((m) => ({ ...m, refill: refills.has(m.hash) })),
    };
  },
  "GET /api/rates": () => readRates(),
  "POST /api/setup": (body) => setup(String(body.owner)),
  /** Relays a call the owner signed in the browser. The signature is the permission. */
  async "POST /api/owner"(body) {
    needTreasury();
    let entry: xdr.SorobanAuthorizationEntry;
    let call: Call;
    try {
      entry = xdr.SorobanAuthorizationEntry.fromXdr(String(body.auth), "base64");
      const args = xdr.InvokeContractArgs.fromXdr(String(body.call), "base64");
      call = {
        contract: Address.fromScAddress(args.contractAddress).toString(),
        fn: String(args.functionName),
        args: [...args.args],
      };
    } catch {
      throw new BadRequest("auth and call must be base64 XDR");
    }
    if (!signedFor(entry, saved.treasury!)) throw new BadRequest("only calls signed for the treasury are relayed");
    if (!ownerMay(call, saved.treasury!, (await status()).usdc))
      throw new BadRequest("only owner actions and USDC withdrawals are relayed");
    return { hash: (await chain.submit(sponsor, call, [entry])).hash };
  },
  /** Runs the attack against the live contract with a real signature. Nothing is sent. */
  async "POST /api/attack"(body) {
    needTreasury();
    if (!Object.hasOwn(attacks, body.kind)) throw new BadRequest("unknown attack");
    const { call, auth = [] } = await attacks[body.kind](await status());
    const reason = await chain.refusal(sponsor, call, auth);
    return { blocked: reason !== null, reason };
  },
  /** Localnet only: pretend the wallet on Base spent money. */
  async "POST /api/demo/spend"(body) {
    needTreasury();
    if (!config.local) throw new BadRequest("only on localnet", 404);
    const amount = BigInt(Math.round(Number(body.amount) * 1_000_000)) * 10n;
    return {
      hash: (
        await chain.submit(sponsor, {
          contract: (await status()).messenger,
          fn: "spend",
          args: [nativeToScVal(BASE_DOMAIN, { type: "u32" }), bytes(wallet), nativeToScVal(amount, { type: "i128" })],
        })
      ).hash,
    };
  },
};

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

async function readJson(req: IncomingMessage) {
  // Browsers cannot send this type cross-site without permission, which stops CSRF.
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new BadRequest("send application/json", 415);
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 64_000) throw new BadRequest("body too large", 413);
  }
  try {
    return JSON.parse(text) ?? {};
  } catch {
    throw new BadRequest("invalid JSON");
  }
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const reply = (code: number, body: unknown) => {
    res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  };
  try {
    if (!knownHost(req.headers.host, config)) throw new BadRequest("unknown host", 421);
    const path = pathOf(req.url);
    if (!path) throw new BadRequest("invalid path");
    const route = `${req.method} ${path}`;
    if (Object.hasOwn(routes, route)) return reply(200, await routes[route](req.method === "POST" ? await readJson(req) : {}));
    if (req.method !== "GET" || path.startsWith("/api/")) return reply(404, { error: "not found" });
    const asset = join(dist, path === "/" ? "index.html" : extname(path) ? path : `${path}.html`);
    if (!asset.startsWith(dist) || !types[extname(asset)] || !existsSync(asset)) return reply(404, { error: "not found" });
    res.writeHead(200, {
      "content-type": types[extname(asset)],
      "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
    });
    res.end(readFileSync(asset));
  } catch (error) {
    if (error instanceof BadRequest) return reply(error.status, { error: error.message });
    if (error instanceof chain.Rejected) return reply(422, { error: error.message });
    console.error(error);
    reply(500, { error: "internal error, see the server log" });
  }
}

createServer(handle).listen(config.port, config.host, () => {
  console.log(`Quantum-safe treasury (${config.network}) on http://${config.host}:${config.port}`);
  loop();
});
