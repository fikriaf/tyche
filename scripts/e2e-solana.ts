// Tops up a Solana wallet on a local validator with Circle's own programs and their state, both copied from devnet.
// Three things in that state are changed, because only Circle has the keys to do it properly: who attests, which
// Stellar contract may send, and which token there is USDC. In Circle's place, this script delivers the message.
// Needs a local Stellar network (see demo.sh. LOCAL_STELLAR says where, if not on port 8000), the built contract, no
// server with a treasury in this folder, and solana-test-validator:
//   node scripts/e2e-solana.ts
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { CHAINS } from "../backend/src/chains.ts";
import { TOKENS, TOKEN_ACCOUNTS, pda, tokenAccount } from "../backend/src/solana.ts";
import {
  calls, fromBase58, fromHex, invokeArgs, keyFromSeed, signCall, toBase58, toBytes32, toHex,
} from "../backend/src/treasury.ts";
import { withKey } from "../examples/session.ts";

const SOLANA = CHAINS.find((c) => c.isSolana)!;
const RPC = "http://127.0.0.1:8899";
const SYSTEM = "1".repeat(32), LOOKUP_TABLES = "AddressLookupTab1e1111111111111111111111111";
const BUDGET = "ComputeBudget111111111111111111111111111111";
const root = resolve(import.meta.dirname, "..");
const pass = (what: string, detail = "") => console.log(`ok  ${what}${detail && `  ${detail}`}`);
const until = async <T>(what: string, look: () => Promise<T | undefined | false>): Promise<T> => {
  for (let i = 0; i < 180; i++) {
    const seen = await look().catch(() => undefined);
    if (seen) return seen;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  throw new Error(`timed out waiting for: ${what}`);
};

// ---------- a server that starts with keys this script knows ----------

const sponsor = Keypair.random(), owner = keyFromSeed(crypto.getRandomValues(new Uint8Array(32)));
const seed = crypto.getRandomValues(new Uint8Array(32)), wallet = toBase58(ed25519.getPublicKey(seed));
const file = join(root, ".local/local.json"), accountFile = join(root, ".local/local-account.json");
for (const old of [file, accountFile]) assert.ok(!existsSync(old), `stop the server, delete ${old} and start again`);
mkdirSync(join(root, ".local"), { recursive: true });
const agentSeed = toHex(crypto.getRandomValues(new Uint8Array(32)));
writeFileSync(file, JSON.stringify({ sponsor: sponsor.secret(), agentSeed, wallets: [], transfers: [] }), { mode: 0o600 });

const work = mkdtempSync(join(tmpdir(), "tyche-solana-"));
const log = (name: string) => openSync(join(work, name), "w");
Object.assign(process.env, { STELLAR_NETWORK: "local", HOST: "127.0.0.1", PORT: process.env.PORT ?? "4101", SOLANA_WALLET: wallet, SOLANA_RPC: RPC });
for (const name of ["OPENROUTER_API_KEY", ...CHAINS.filter((c) => c !== SOLANA).map((c) => `${c.name.toUpperCase()}_WALLET`)]) delete process.env[name];
const { attesters, startAttesters } = await import("../backend/src/local.ts");

const out = log("server.log");
const programs: ChildProcess[] = [];
const serve = (env = {}) => {
  const server = spawn(process.execPath, ["backend/src/server.ts"], { cwd: root, stdio: ["ignore", out, out], env: { ...process.env, ...env } });
  programs.push(server);
  return server;
};
const stop = (server: ChildProcess) => new Promise((done) => server.once("exit", done).kill());
let server = serve();
process.on("exit", (code) => {
  for (const program of programs) program.kill();
  for (const made of [file, accountFile]) rmSync(made, { force: true });
  if (code) console.error(`logs: ${work}`);
  else rmSync(work, { recursive: true, force: true });
});
const url = `http://127.0.0.1:${process.env.PORT}`;
/** A server that starts again forgets it. */
let session: { cookie?: string } = {};
const api = async (path: string, body?: unknown) => {
  const res = await fetch(`${url}/api/${path}`, body === undefined ? { headers: session } : {
    method: "POST", headers: { "content-type": "application/json", ...session }, body: JSON.stringify(body),
  });
  const said = await res.json();
  assert.ok(res.ok, `${path}: ${said.error}`);
  if (path === "account/sign-up") session = { cookie: res.headers.getSetCookie()[0].split(";")[0] };
  return said;
};
const signIn = async () => { session = await until("a session", () => withKey(url, owner)); };
const code = await until("server", async () => readFileSync(join(work, "server.log"), "utf8").match(/one-time code: (\S+)/)?.[1]);
await api("account/sign-up", { name: "e2e", password: agentSeed, code });
await api("setup", { owner: toHex(owner.publicKey) });
const { treasury, status, ai } = await api("state");
assert.equal(ai, null, "AI must be disabled in e2e runs");
await until("no Solana yet", async () => /^Could not act.*Can't check Solana/.test((await api("state")).thought));
pass("treasury created, and the agent says that it can't reach Solana");

// ---------- Solana ----------

async function ask(url: string, method: string, ...params: unknown[]): Promise<any> {
  const res = await fetch(url, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const { result, error } = await res.json();
  if (error) throw new Error(`${method}: ${JSON.stringify(error)}`);
  return result;
}
const { usdc, transmitter, messenger } = SOLANA;
const place = (...seeds: (string | Uint8Array)[]) => pda(messenger, ...seeds);
const contract = (id: string) => StrKey.decodeContract(id);
const at = {
  transmitter: pda(transmitter, "message_transmitter"), messenger: place("token_messenger"), remote: place("remote_token_messenger", "27"),
  minter: place("token_minter"), token: place("local_token", fromBase58(usdc)), custody: place("custody", fromBase58(usdc)),
  pair: place("token_pair", "27", contract("CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA")),
};
type Account = { lamports: number; owner: string; data: Uint8Array };
const onDevnet = async (addresses: string[]): Promise<Account[]> =>
  (await ask(SOLANA.rpc, "getMultipleAccounts", addresses, { encoding: "base64" })).value.map((a: any, i: number) => {
    assert.ok(a, `${addresses[i]} is not on devnet`);
    return { ...a, data: new Uint8Array(Buffer.from(a.data[0], "base64")) };
  });
const names = Object.keys(at) as (keyof typeof at)[];
const found = await onDevnet(names.map((n) => at[n]));
const state = Object.fromEntries(names.map((n, i) => [n, found[i]])) as Record<keyof typeof at, Account>;
/** Circle's fee goes to the token account of the recipient that its program names. */
const fees = tokenAccount(toBase58(state.messenger.data.slice(109, 141)));
const [mint, feeAccount] = await onDevnet([usdc, fees]);

// The three changes. The layouts are in state.rs of Circle's programs, after 8 bytes that name the type.
const keys = attesters(sponsor).map((a) => fromHex(a.id.slice(2).padStart(64, "0")));
const list = 8 + 4 * 32 + 1 + 3 * 4;
assert.equal(new DataView(state.transmitter.data.buffer).getUint32(list, true), keys.length, "devnet has another number of attesters now");
keys.forEach((key, i) => state.transmitter.data.set(key, list + 4 + i * 32));
state.remote.data.set(contract(status.messenger), 12);
state.pair.data.set(contract(status.usdc), 12);
at.pair = place("token_pair", "27", contract(status.usdc));
const bumped = (bump: number) => toBase58(sha256(Buffer.concat(
  [Buffer.from("token_pair27"), contract(status.usdc), Uint8Array.of(bump), fromBase58(messenger), Buffer.from("ProgramDerivedAddress")])));
state.pair.data[76] = Array.from({ length: 256 }, (_, i) => 255 - i).find((bump) => bumped(bump) === at.pair)!;

const account = tokenAccount(wallet);
/** What Circle's `receive_message` wants, in this order. Two more are only known later. */
const [WRITE, READ] = [true, false];
const receive = (nonce: string): [string, boolean][] => [
  [wallet, WRITE], [wallet, READ], [pda(transmitter, "message_transmitter_authority", fromBase58(messenger)), READ], [at.transmitter, READ],
  [pda(transmitter, "used_nonce", fromHex(nonce)), WRITE], [messenger, READ], [SYSTEM, READ], [pda(transmitter, "__event_authority"), READ],
  [transmitter, READ], [at.messenger, READ], [at.remote, READ], [at.minter, READ], [at.token, WRITE], [at.pair, READ], [fees, WRITE],
  [account, WRITE], [at.custody, WRITE], [TOKENS, READ], [place("__event_authority"), READ], [messenger, READ],
];
// The accounts don't fit into one transaction, so like on devnet a table holds most of them.
const table = toBase58(crypto.getRandomValues(new Uint8Array(32)));
const inTable = receive("00".repeat(32)).map(([address]) => address).filter((a, i, all) => i > 4 && a !== transmitter && all.indexOf(a) === i);
const head = Buffer.alloc(56);
head.writeUInt32LE(1, 0);
head.writeBigUInt64LE(2n ** 64n - 1n, 4);
const accounts: [string, Account][] = [
  ...names.map((n): [string, Account] => [at[n], state[n]]), [usdc, mint], [fees, feeAccount],
  [table, { lamports: 10 ** 9, owner: LOOKUP_TABLES, data: Buffer.concat([head, ...inTable.map(fromBase58)]) }],
];
const args = ["--reset", "--quiet", "--ledger", join(work, "ledger"), "--url", SOLANA.rpc];
for (const program of [transmitter, messenger]) args.push("--clone-upgradeable-program", program);
for (const [address, { lamports, owner, data }] of accounts) {
  const json = join(work, `${address}.json`);
  const account = { lamports, owner, data: [Buffer.from(data).toString("base64"), "base64"], executable: false, rentEpoch: 0 };
  writeFileSync(json, JSON.stringify({ pubkey: address, account }));
  args.push("--account", address, json);
}
const validator = log("validator.log");
programs.push(spawn("solana-test-validator", args, { cwd: work, stdio: ["ignore", validator, validator] }));
await until("the validator", async () => (await ask(RPC, "getSlot", { commitment: "finalized" })) > 0);
await ask(RPC, "requestAirdrop", wallet, 10 ** 10);
await until("SOL for fees", async () => (await ask(RPC, "getBalance", wallet)).value > 0);
pass("Circle's Solana programs run on a local validator", wallet);

/** Signs and sends one instruction, after one that sets its budget. The wallet pays. */
async function send(program: string, accounts: [string, boolean][], data: Uint8Array, isShort = false) {
  const size = (n: number) => (n < 128 ? [n] : [(n & 127) | 128, n >> 7]);
  const listed = (a: string) => isShort && inTable.includes(a);
  const unique = [...new Map([...accounts].sort((a, b) => Number(a[1]) - Number(b[1])))].filter(([a]) => a !== wallet && a !== program);
  const direct = [...unique.filter(([a, w]) => w && !listed(a)), ...unique.filter(([a, w]) => !w && !listed(a)), [program, READ] as const, [BUDGET, READ] as const];
  const looked = [true, false].map((writes) => unique.filter(([a, w]) => w === writes && listed(a)).map(([a]) => a));
  const order = [wallet, ...direct.map(([a]) => a), ...looked.flat()];
  const { value: { blockhash } } = await ask(RPC, "getLatestBlockhash");
  const message = Buffer.concat([
    Uint8Array.of(128, 1, 0, direct.filter(([, w]) => !w).length, 1 + direct.length), ...order.slice(0, 1 + direct.length).map(fromBase58),
    // Checking the attestation takes more than a transaction may use unless it asks: here up to 400,000 units.
    fromBase58(blockhash), Uint8Array.of(2, order.indexOf(BUDGET), 0, 5, 2, 0x80, 0x1a, 0x06, 0), Uint8Array.of(order.indexOf(program), accounts.length, ...accounts.map(([a]) => order.indexOf(a)), ...size(data.length)), data,
    isShort ? Buffer.concat([Uint8Array.of(1), fromBase58(table), ...looked.map((some) => Uint8Array.of(some.length, ...some.map((a) => inTable.indexOf(a))))]) : Uint8Array.of(0),
  ]);
  const signed = Buffer.concat([Uint8Array.of(1), ed25519.sign(message, seed), message]).toString("base64");
  const id = await ask(RPC, "sendTransaction", signed, { encoding: "base64", preflightCommitment: "confirmed" });
  const done = await until("a Solana transaction", async () => (await ask(RPC, "getSignatureStatuses", [id])).value[0]);
  assert.equal(done.err, null);
  return id;
}

// ---------- the top-up ----------

let s = await api("state");
assert.equal(s.wallets[0].account, account);
const call = calls.setDestination(treasury, SOLANA.domain, toBytes32(SOLANA.domain, account), true);
await api("owner", { call: invokeArgs(call).toXdr("base64"), auth: (await signCall(owner, treasury, call, s)).toXdr("base64") });
s = await until("the missing token account", async () => { const s = await api("state"); return /USDC token account/.test(s.thought) && s; });
assert.equal(s.transfers.length, 0);
pass("nothing is sent while the wallet has no USDC token account", s.thought);

await send(TOKEN_ACCOUNTS, [[wallet, WRITE], [account, WRITE], [wallet, READ], [usdc, READ], [SYSTEM, READ], [TOKENS, READ]], new Uint8Array());
pass("the wallet's owner created the token account", account);
const { hash, amount } = await until("the burn on Stellar", async () => (await api("state")).transfers.find((t: any) => t.status === "burned"));
pass("the agent sent USDC", `${amount}  ${hash}`);

// The owner takes the wallet out of the settings while the money is on its way. Port 1 stands for a chain that is down.
await stop(server);
server = serve({ SOLANA_WALLET: "", BASE_WALLET: `0x${"11".repeat(20)}`, BASE_RPC: "http://127.0.0.1:1" });
await signIn();
s = await until("the other server", async () => { const s = await api("state"); return /Can't check Base/.test(s.thought) && s; });
assert.deepEqual(s.oldWallets, [{ domain: SOLANA.domain, account }]);
assert.equal(s.transfers[0].status, "burned");
pass("a wallet that is no longer in the settings is still shown as approved");

const circle = await startAttesters(sponsor);
const { messages: [{ message, attestation }] } = await (await fetch(`${circle}/v2/messages/27?transactionHash=${hash}`)).json();
const parts = [message, attestation].map((hex: string) => fromHex(hex.slice(2)));
const data = Buffer.concat([
  sha256(Buffer.from("global:receive_message")).slice(0, 8), ...parts.flatMap((part) => [new Uint8Array(new Uint32Array([part.length]).buffer), part]),
]);
const to = receive(toHex(parts[0].slice(12, 44)));
const wrong = Buffer.from(data);
wrong[8 + 4 + 148 + 99] ^= 1; // the last byte of the amount
await assert.rejects(send(transmitter, to, wrong, true), /InvalidAttesterSignature|InvalidSignatureOrderOrDupe/);
pass("Circle's program refuses a changed amount");
pass("Circle's program minted it", await send(transmitter, to, data, true));
s = await until("arrival", async () => { const s = await api("state"); return s.transfers[0].status === "arrived" && s; });
pass("the agent sees it arrive, without the wallet in the settings and with Base down");
await stop(server);
server = serve();
await signIn();
s = await until("the balance", async () => { const s = await api("state"); return s.wallets[0].balance && /above/.test(s.thought) && s; });
assert.equal(BigInt(s.wallets[0].balance), BigInt(amount) - 200_000n);
assert.equal(s.transfers.length, 1);
pass("the agent reads the balance and sends no more", s.thought);
await assert.rejects(send(transmitter, to, data, true), /already in use/);
pass("the same message does not pay twice");
console.log("everything worked");
process.exit();
