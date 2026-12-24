// Drives the product on the real Stellar testnet and stops at the first surprise.
// Build the contract first (cd smart-contract && stellar contract build), then:
//   node scripts/e2e-testnet.ts         goes on with the treasury of the last run
//   node scripts/e2e-testnet.ts --new   makes a new one; the old one's keys stay in .local
// It starts its own server on port 4100 and stops it at the end. Exit code 0 means that the
// server's agent sent a new transfer by itself in this run and it was minted on Base. Exit
// code 2: all else worked, but that did not happen. The line NOT PROVEN says why.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import {
  ERRORS, USDC, calls, evmToBytes32, exact, fromHex, invokeArgs, keyFromSeed, keyHash, signCall, signFreeze, signTransfer, toHex,
  type Call, type Key,
} from "../backend/src/treasury.ts";
import { withKey } from "../examples/session.ts";

const AMOUNT = 10n * USDC;
/** Circle keeps all of it, whatever its quote was. In December 2026 others paid 0.053 to 0.1 USDC. */
const MAX_FEE = USDC / 10n;

const root = resolve(import.meta.dirname, "..");
const local = (name: string) => join(root, ".local", name);
const random = () => toHex(crypto.getRandomValues(new Uint8Array(32)));
const pass = (what: string, detail = "") => console.log(`ok  ${what}${detail && `  ${detail}`}`);

// ---------- test-only identities, the same in every run ----------

mkdirSync(local(""), { recursive: true });
const keysFile = local("testnet-keys.json");
if (!existsSync(keysFile))
  writeFileSync(keysFile, JSON.stringify({ ownerSeed: random(), baseKey: toHex(secp256k1.utils.randomSecretKey()) }), { mode: 0o600 });
const keys = JSON.parse(readFileSync(keysFile, "utf8"));
const owner = keyFromSeed(fromHex(keys.ownerSeed));
const baseWallet = `0x${toHex(keccak_256(secp256k1.getPublicKey(fromHex(keys.baseKey), false).slice(1)).slice(12))}`;

// ---------- the server ----------

const stateFile = local("testnet.json");
const saved = () => JSON.parse(readFileSync(stateFile, "utf8"));
const accountFile = local("testnet-account.json");
if (process.argv.includes("--new") && existsSync(stateFile)) {
  const old = `testnet-${saved().treasury ?? Date.now()}`;
  renameSync(stateFile, local(`${old}.json`));
  if (existsSync(accountFile)) renameSync(accountFile, local(`${old}-account.json`));
}

// Set before the backend's modules are loaded, because they read it then.
Object.assign(process.env, { STELLAR_NETWORK: "testnet", BASE_WALLET: baseWallet, HOST: "127.0.0.1", PORT: process.env.PORT ?? "4100" });
delete process.env.OPENROUTER_API_KEY;
const chain = await import("../backend/src/chain.ts");
const { circleRemote } = await import("../backend/src/remote.ts");
const { config } = await import("../backend/src/config.ts");

/** What earlier runs sent proves nothing about this one. */
const began = Date.now();

const logFile = local("testnet-server.log");
const log = openSync(logFile, "a", 0o600);
const server = spawn(process.execPath, ["backend/src/server.ts"], { cwd: root, stdio: ["ignore", log, log] });
process.on("exit", () => server.kill());

const url = `http://127.0.0.1:${process.env.PORT}`;
let session = { cookie: "" };
const api = async (path: string, body?: unknown) => {
  const res = await fetch(`${url}/api/${path}`, body === undefined ? { headers: session } : {
    method: "POST", headers: { "content-type": "application/json", ...session }, body: JSON.stringify(body),
  });
  if (path === "account/sign-up" && res.ok) session = { cookie: res.headers.getSetCookie()[0].split(";")[0] };
  return { ok: res.ok, code: res.status, ...(await res.json()) };
};
const until = async <T>(what: string, seconds: number, look: () => Promise<T | undefined | false>): Promise<T> => {
  for (const end = Date.now() + seconds * 1_000; Date.now() < end;) {
    const seen = await look().catch(() => undefined);
    if (seen) return seen;
    assert.equal(server.exitCode, null, "the server stopped, see .local/testnet-server.log");
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error(`timed out waiting for: ${what}`);
};

await until("server", 60, async () => (await api("account")).ok);
assert.equal((await api("state")).code, 401);
if (saved().treasury) session = await withKey(url, owner);
else {
  // Nobody needs this account again: with a treasury, the owner's key opens the server.
  if (existsSync(accountFile)) throw new Error("there is an account but no treasury yet, run this with --new");
  const code = readFileSync(logFile, "utf8").match(/one-time code: ([0-9a-f-]+)/g)?.at(-1)?.split(": ")[1];
  const made = await api("account/sign-up", { name: "e2e", password: random(), code });
  assert.ok(made.ok, made.error);
}
pass("signed in");
let s = await api("state");
assert.ok(s.ok, s.error);
assert.equal(s.ai, null, "AI must be disabled in e2e runs");
assert.equal(s.network, "testnet");
assert.equal(s.wallets[0].address, config.wallets[0].address, `something else answers on ${url}`);
const start: number = s.ledger;
pass("server is up", `testnet ledger ${start}, Base wallet ${baseWallet}`);

// ---------- treasury ----------

if (s.treasury) pass("going on with the treasury of an earlier run", s.treasury);
else {
  const made = await api("setup", { owner: toHex(owner.publicKey) });
  assert.ok(made.ok, made.error);
  pass("treasury created", made.treasury);
  assert.equal((await api("setup", { owner: toHex(owner.publicKey) })).code, 409);
  pass("a second treasury is refused");
}
s = await api("state");
assert.ok(s.ok, s.error);
assert.equal(s.status.owner, toHex(keyHash(owner.publicKey)));
const treasury: string = s.treasury;
chain.errorNames.set(treasury, ERRORS);

const as = async (key: Key, make: (t: string, s: any) => Call) => {
  const now = await api("state");
  assert.ok(now.ok, now.error);
  const call = make(treasury, now.status);
  const auth = await signCall(key, treasury, call, now);
  return api("owner", { call: invokeArgs(call).toXdr("base64"), auth: auth.toXdr("base64") });
};
/** The owner signs, the server relays, and the treasury must then say so itself. */
const must = async (what: string, make: (t: string, s: any) => Call, holds: (s: any) => boolean) => {
  const r = await as(owner, make);
  assert.ok(r.ok, `${what}: ${r.error}`);
  s = await api("state");
  assert.ok(s.ok, s.error);
  assert.ok(holds(s), `${what}: the treasury does not show it`);
  pass(what, `ledger ${(await chain.server.getTransaction(r.hash) as any).ledger}  ${r.hash}`);
};

const [target] = config.wallets;
const wallet = evmToBytes32(baseWallet);
await must("owner approves the Base wallet", (t) => calls.setDestination(t, 6, wallet, true), (s) => s.wallets[0].approved);
const policy = { per_transfer: 50n * USDC, per_day: 100n * USDC, max_exposure: 200n * USDC, max_fee: USDC };
await must("owner sets the limits", (t) => calls.setPolicy(t, policy), (s) =>
  Object.entries(policy).every(([k, v]) => BigInt(s.status.policy[k]) === v));

const attack = async (kind: string, want: string) => {
  const r = await api("attack", { kind });
  assert.equal(r.blocked, true, `${kind}: ${r.error ?? "not blocked"}`);
  assert.equal(r.reason, want, kind);
  pass(`attack blocked: ${kind}`, r.reason);
};
await attack("over_limit", "OverTransferLimit");
await attack("wrong_address", "DestinationNotApproved");
await attack("steal_usdc", "UnknownSigner");
await attack("raise_limits", "UnknownSigner");
await attack("forged_signature", "InvalidSignature");
const stranger = await as(keyFromSeed(fromHex(random())), (t) => calls.setFrozen(t, true));
assert.equal(stranger.error, "UnknownSigner");
pass("a stranger's key is refused");

await must("owner freezes", (t) => calls.setFrozen(t, true), (s) => s.status.frozen);
await attack("over_limit", "Frozen");

// ---------- the agent's key ----------

const payer = Keypair.fromSecret(saved().sponsor);
/** What the agent signs when it sends money, with the key the server holds at that moment. */
const transfer = async (seed: string) => signTransfer(keyFromSeed(fromHex(seed)), treasury, {
  amount: AMOUNT, maxFee: MAX_FEE, domain: 6, recipient: wallet, reason: "e2e",
  sequence: BigInt(s.status.usage.transfers), ledger: (await chain.server.getLatestLedger()).sequence,
});
const oldSeed: string = saved().agentSeed;
const { agent } = await api("agent-key", {});
await must("owner gives the agent a new key", (t) => calls.setAgent(t, fromHex(agent)), (s) => s.status.agent === agent);
await must("owner unfreezes", (t) => calls.setFrozen(t, false), (s) => !s.status.frozen);
assert.equal(await chain.refusal(payer, await transfer(oldSeed), []), "UnknownSigner");
pass("the agent's old key is refused");
assert.equal(toHex(keyHash(keyFromSeed(fromHex(saved().agentSeed)).publicKey)), agent);
pass("the server uses the new key");
const stop = signFreeze(keyFromSeed(fromHex(saved().agentSeed)), treasury, (await chain.server.getLatestLedger()).sequence);
const { hash: stopped } = await chain.submit(payer, stop);
s = await api("state");
assert.ok(s.status.frozen);
pass("the agent's key freezes", `ledger ${(await chain.server.getTransaction(stopped) as any).ledger}  ${stopped}`);
await must("owner unfreezes again", (t) => calls.setFrozen(t, false), (s) => !s.status.frozen);

// ---------- the money ----------

const onBase = async () => (await circleRemote.read(target.chain, target, [], treasury)).balance;
const notProven = (why: string) => {
  console.log(`NOT PROVEN: the agent acting by itself. ${why}`);
  process.exitCode = 2;
};
const quote = await circleRemote.fee(target.chain, AMOUNT).catch((e) => e as Error);
const circle = quote instanceof Error ? `gives no quote: ${quote.message}` : `quotes ${exact(quote)} USDC`;
console.log(`    Circle's API ${circle}`);
console.log(`    the server's agent says: ${s.thought}`);

/** Sent by the server's agent in this run, maybe before this line. */
const fresh = async () => (await api("state")).transfers.find((t: { at: number; status: string }) => t.at >= began && t.status !== "failed");
const sent = quote instanceof Error ? undefined : await until("a new transfer", 120, fresh).catch(() => undefined);
if (sent) {
  const t = await until("the agent's transfer to arrive", 1_800, async () => {
    const t = await fresh();
    return t?.status === "arrived" && t;
  });
  // Not only the server's word: Circle's message for this very transaction, and Base saying that it was used.
  const { minted } = await circleRemote.read(target.chain, target, [{ hash: t.hash, recipient: toHex(wallet) }], treasury);
  assert.deepEqual(minted, [t.hash], "Base has not minted this transfer");
  pass("the agent topped up the Base wallet by itself", `${exact(t.amount)} USDC  ${t.hash}`);
} else if (BigInt(s.balance) < AMOUNT) {
  const reason = await chain.refusal(payer, await transfer(saved().agentSeed), []);
  assert.ok(reason, "the treasury let more out than it has");
  notProven(`Circle ${circle}. And the bridge was not tried: the treasury has ${exact(s.balance)} USDC and the test needs ${exact(AMOUNT)}.`);
  console.log(`    The same transfer with the agent's real key, simulated, stops at: ${reason}`);
  console.log(`    Run scripts/testnet-usdc.sh ${treasury}, then this again without --new`);
} else if (!(quote instanceof Error)) notProven(`Circle gives a quote, but the agent sent nothing new in two minutes: ${(await api("state")).thought}`);
else {
  // Without a quote the server's agent does not send, so this sends in its place, with its key.
  notProven(`Circle ${circle}. So this script signs a transfer with the agent's key instead:`);
  const before = await until("the Base balance", 60, async () => ({ usdc: await onBase() }));
  const { hash } = await chain.submit(payer, await transfer(saved().agentSeed));
  pass("sent by this script: USDC burned on Stellar for the Base wallet", `ledger ${(await chain.server.getTransaction(hash) as any).ledger}  ${hash}`);
  const after = await until("the money on Base", 1_800, async () => {
    const now = await onBase();
    return now > before.usdc && now;
  });
  pass("sent by this script: USDC arrived on Base", `${exact(before.usdc)} -> ${exact(after)} USDC in ${baseWallet}`);
}

// ---------- what anyone can look up ----------

const { events } = await chain.server.getEvents({ startLedger: start, filters: [{ type: "contract", contractIds: [treasury] }], limit: 100 });
console.log(`\nEvents of ${treasury} in this run, from the network:`);
for (const e of events) console.log(`    ledger ${e.ledger}  ${String(scValToNative(e.topic[0])).padEnd(16)} ${e.txHash}`);
console.log(process.exitCode ? "everything worked except what is marked NOT PROVEN" : "everything worked");
process.exit();
