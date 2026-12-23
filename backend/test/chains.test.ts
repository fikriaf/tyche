import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { StrKey } from "@stellar/stellar-sdk";
import { CHAINS, chainOf } from "../src/chains.ts";
import { config, type Wallet } from "../src/config.ts";
import { circleRemote } from "../src/remote.ts";
import { decide, plan, type View } from "../src/rule.ts";
import { pda, tokenAccount } from "../src/solana.ts";
import { calls, describe, fromHex, showAddress, toBytes32, toHex } from "../src/treasury.ts";

const usdc = (n: number) => BigInt(Math.round(n * 1e6)) * 10n;
const treasury = StrKey.encodeContract(new Uint8Array(32).fill(9));
const EVM = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
// Made up: any 32 bytes are a Solana address.
const SOL = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const [BASE, ETHEREUM, SOLANA] = [6, 0, 5].map(chainOf);

test("every chain has its own number and name", () => {
  for (const key of ["domain", "name"] as const) assert.equal(new Set(CHAINS.map((c) => c[key])).size, CHAINS.length);
  assert.throws(() => chainOf(27), /does not know/);
});

test("an address is read and shown in its own chain's format", () => {
  for (const { domain, isSolana } of CHAINS) {
    const [own, foreign] = isSolana ? [SOL, EVM] : [EVM, SOL];
    assert.equal(showAddress(domain, toBytes32(domain, own)), own);
    assert.throws(() => toBytes32(domain, foreign));
    // Also when the bytes come from someone else's call.
    assert.throws(() => showAddress(domain, toBytes32(isSolana ? 0 : 5, foreign)));
    assert.throws(() => calls.setDestination(treasury, domain, toBytes32(isSolana ? 0 : 5, foreign), true));
  }
  assert.throws(() => showAddress(6, new Uint8Array(20).fill(1)), "too short");
  assert.throws(() => toBytes32(5, SOL.replace("z", "0")), "no 0 in base58");
  assert.throws(() => toBytes32(5, `${SOL}${SOL}`));
  // Leading zeros are ones in base58, as in Solana's own System Program.
  assert.equal(toHex(toBytes32(5, "1".repeat(32).replace(/1$/, "2"))), "00".repeat(31) + "01");
});

test("the owner reads which chain an address is on", () => {
  const says = (domain: number, address: string, on = true) => describe(calls.setDestination(treasury, domain, toBytes32(domain, address), on));
  assert.equal(says(6, EVM), `Let the agent send money to ${EVM} on Base.`);
  assert.equal(says(0, EVM), `Let the agent send money to ${EVM} on Ethereum.`);
  assert.equal(says(3, EVM, false), `Stop the agent from sending money to ${EVM} on Arbitrum.`);
  assert.equal(says(5, SOL), `Let the agent send money to the USDC token account ${SOL} on Solana.`);
});

test("finds a Solana wallet's USDC token account", () => {
  // From devnet: `solana find-program-derived-address`, and an account that the token program made for this owner.
  assert.equal(pda("CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe", "remote_token_messenger", "27"), "7rFyL6KPFT6DtREZbbtQCYHinYtWCUS6WXqtw5EC3bQF");
  assert.equal(tokenAccount(KNOWN.owner), KNOWN.account);
});
const KNOWN = { owner: "AYG63YgrKLbp9B23ntcRemU8kSD7rZ7cNFGDo8DbEfTd", account: "2cDia1Ga9XDBGWVyFmaqiE7FKMDEtcy3xoRCW7B7S4es" };

const start = (env: Record<string, string>) => {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_(WALLET|FLOOR|TARGET|RPC)$/.test(k)));
  const run = spawnSync(process.execPath, ["-e", `import(${JSON.stringify(new URL("../src/config.ts", import.meta.url).href)}).then(({ config }) =>
    console.log(JSON.stringify(config.wallets.map((w) => [w.chain.name, w.address, String(w.floor), String(w.target)]))))`],
  { env: { ...clean, ...env }, encoding: "utf8", cwd: fileURLToPath(new URL("..", import.meta.url)) });
  return run.status === 0 ? JSON.parse(run.stdout) : run.stderr;
};

test("an installation with only a Base wallet keeps working", () => {
  assert.deepEqual(start({ STELLAR_NETWORK: "testnet", BASE_WALLET: EVM }), [["Base", EVM, "500000000", "1000000000"]]);
  assert.deepEqual(start({ STELLAR_NETWORK: "testnet", BASE_WALLET: EVM, AGENT_FLOOR: "5", AGENT_TARGET: "10.5" }), [["Base", EVM, "50000000", "105000000"]]);
});

test("every chain has its own wallet, floor and target", () => {
  assert.deepEqual(
    start({ STELLAR_NETWORK: "testnet", BASE_WALLET: EVM, ETHEREUM_WALLET: EVM, ETHEREUM_FLOOR: "20", ETHEREUM_TARGET: "30", SOLANA_WALLET: SOL, SOLANA_FLOOR: "" }),
    [["Base", EVM, "500000000", "1000000000"], ["Ethereum", EVM, "200000000", "300000000"], ["Solana", SOL, "500000000", "1000000000"]],
  );
  assert.match(start({ STELLAR_NETWORK: "testnet" }), /BASE_WALLET/);
  assert.match(start({ STELLAR_NETWORK: "testnet", ETHEREUM_WALLET: SOL }), /ETHEREUM_WALLET/);
  assert.match(start({ STELLAR_NETWORK: "testnet", SOLANA_WALLET: EVM }), /SOLANA_WALLET/);
  assert.match(start({ STELLAR_NETWORK: "testnet", BASE_WALLET: EVM, BASE_FLOOR: "-1" }), /BASE_FLOOR/);
});

// ---------- fairness ----------

const view = (name: string, remote: number, over: Partial<View> = {}): View => ({
  name, floor: usdc(50), target: usdc(100), remote: usdc(remote), inFlight: 0n, treasury: usdc(1000), fee: 0n,
  policy: { per_transfer: usdc(100), per_day: usdc(250), max_exposure: usdc(400), max_fee: usdc(1) },
  usage: { sent_today: 0n, exposure: 0n }, frozen: false, approved: true, ...over,
});
/** Lets the plan run until nobody may send, like the agent does, one transfer at a time. */
function run(views: View[]) {
  let left = views, count = 0;
  for (;;) {
    const next = plan(left).find((p) => p.rule.send);
    if (!next || !next.rule.send) return { count, ...Object.fromEntries(left.map((v) => [v.name, Number(v.remote) / 1e7])) };
    assert.ok(++count < 50, "never ends");
    const { amount } = next.rule;
    left = left.map((v) => ({
      ...v, remote: v.name === next.view.name ? v.remote + amount - v.fee : v.remote, treasury: v.treasury - amount,
      usage: { sent_today: v.usage.sent_today + amount, exposure: v.usage.exposure + amount },
    }));
  }
}

test("one wallet is planned exactly like before", () => {
  for (const v of [view("Base", 20), view("Base", 60), view("Base", 0, { treasury: usdc(30) })])
    assert.deepEqual(plan([v]), [{ view: v, rule: decide(v) }]);
});

test("with room for all, every wallet is filled to its own target", () => {
  assert.deepEqual(run([view("Base", 10), view("Ethereum", 40, { floor: usdc(45), target: usdc(60) })]), { count: 2, Base: 100, Ethereum: 60 });
});

test("when a limit can't cover all, no wallet takes it from another", () => {
  const used = { sent_today: usdc(190), exposure: 0n }; // 60 USDC left today
  assert.deepEqual(run([view("Base", 0, { usage: used }), view("Ethereum", 0, { usage: used })]), { count: 2, Base: 30, Ethereum: 30 });
  // The emptier one first, up to where the other already is.
  assert.deepEqual(run([view("Base", 40, { usage: used }), view("Ethereum", 0, { usage: used })]), { count: 2, Base: 50, Ethereum: 50 });
  // As full as the others by its own target, whichever limit it is.
  const small = { floor: usdc(10), target: usdc(20) };
  assert.deepEqual(run([view("Base", 0, { treasury: usdc(60) }), view("Arc", 0, { treasury: usdc(60), ...small })]), { count: 2, Base: 50, Arc: 10 });
  const [first] = plan([view("Base", 0, { usage: used }), view("Ethereum", 0, { usage: used })]);
  assert.match(first.rule.why, /capped by its share of today's limit/);
});

test("a wallet that can't be served does not hold back the others", () => {
  const used = { sent_today: usdc(190), exposure: 0n };
  for (const stuck of [{ approved: false }, { fee: usdc(2) }, { trouble: "no token account" }]) {
    const [first] = plan([view("Ethereum", 0, { usage: used, ...stuck }), view("Base", 0, { usage: used })]).filter((p) => p.rule.send);
    assert.equal(first.view.name, "Base");
    assert.ok(first.rule.send && first.rule.amount === usdc(60), "nothing is kept back for it");
  }
});

// ---------- the other side ----------

/** One server that is Circle's API and every chain's RPC, by path. */
async function outside(answer: (path: string, body: any) => unknown) {
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const said = answer(req.url!, body && JSON.parse(body));
    res.writeHead(said === undefined ? 500 : 200).end(JSON.stringify(said ?? {}));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const before = { iris: config.circle.iris, rpc: { ...config.rpc } };
  after(() => { server.close(); config.circle.iris = before.iris; Object.assign(config.rpc, before.rpc); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config.circle.iris = url;
  for (const { domain } of CHAINS) config.rpc[domain] = `${url}/chain/${domain}`;
}
const u32 = (n: number) => n.toString(16).padStart(8, "0");
/** Circle's MessageV2 with a BurnMessageV2 inside, as far as it matters here. */
const message = (m: { from?: number; to: number; nonce: string; recipient: string; sender: string }) =>
  `0x${u32(1)}${u32(m.from ?? 27)}${u32(m.to)}${m.nonce}${"0".repeat(192)}${u32(2000)}${u32(2000)}${u32(1)}${"0".repeat(64)}${m.recipient}${"0".repeat(64)}${m.sender}${"0".repeat(192)}`;
const own = "09".repeat(32), stranger = "66".repeat(32);
const at = (chain: typeof BASE, address: string): Wallet =>
  ({ chain, address, account: chain.isSolana ? tokenAccount(address) : address, floor: 0n, target: 0n });
const n = (byte: string) => byte.repeat(32);

test("a message is matched to its chain, its wallet and our own burn", async () => {
  const recipient = toHex(toBytes32(6, EVM));
  const messages = [
    { message: message({ to: 6, nonce: n("a1"), recipient, sender: stranger }) },
    { message: message({ to: 0, nonce: n("a2"), recipient, sender: own }), forwardState: "FAILED" },
    { message: message({ to: 6, nonce: n("a3"), recipient: stranger, sender: own }), forwardState: "FAILED" },
    { message: message({ from: 6, to: 6, nonce: n("a4"), recipient, sender: own }) },
    { message: message({ to: 6, nonce: n("a5"), recipient, sender: own }), forwardState: "PENDING" },
  ];
  let used = ["a1", "a2", "a3", "a4"];
  await outside((path, body) => {
    if (path.startsWith("/v2/messages/27")) return { messages };
    if (body.method === "eth_blockNumber") return { result: "0x64" };
    const data: string = body.params[0].data;
    const answer = data.startsWith("0x70a08231") ? 7_000_000 : used.some((u) => data.endsWith(n(u))) ? 1 : 0;
    return { result: `0x${answer.toString(16).padStart(64, "0")}` };
  });
  const burns = [{ hash: "x", recipient }];
  assert.deepEqual(await circleRemote.read(BASE, at(BASE, EVM), burns, treasury), { balance: usdc(7), minted: [], undelivered: [] });
  used = ["a5"];
  assert.deepEqual((await circleRemote.read(BASE, at(BASE, EVM), burns, treasury)).minted, ["x"]);
  // The same transaction seen from Ethereum is the other message. Without a wallet there, it is still followed.
  assert.deepEqual(await circleRemote.read(ETHEREUM, undefined, burns, treasury), { balance: 0n, minted: [], undelivered: ["x"] });
});

test("a chain that can lose its last blocks is read a few blocks back", async () => {
  const asked: string[] = [];
  await outside((_path, body) => {
    if (body.method === "eth_blockNumber") return { result: "0x64" };
    asked.push(body.params[1]);
    return { result: `0x${"0".repeat(64)}` };
  });
  const { local } = config;
  after(() => { config.local = local; });
  config.local = false;
  for (const chain of [BASE, ETHEREUM]) await circleRemote.read(chain, at(chain, EVM), [], treasury);
  assert.deepEqual(asked, ["0x64", `0x${(100 - ETHEREUM.depth).toString(16)}`]);
  assert.ok(ETHEREUM.depth > 0);
});

test("Solana: balance, arrival and a missing token account", async () => {
  const wallet = at(SOLANA, KNOWN.owner);
  const recipient = toHex(toBytes32(5, wallet.account));
  const nonce = n("b1");
  const account = (over: { mint?: string; owner?: string; state?: number } = {}) => {
    const data = Buffer.alloc(165);
    data.set(toBytes32(5, over.mint ?? SOLANA.usdc), 0);
    data.set(toBytes32(5, over.owner ?? KNOWN.owner), 32);
    data.writeBigUInt64LE(12_345_678n, 64);
    data[108] = over.state ?? 1;
    return { data: [data.toString("base64"), "base64"], owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" };
  };
  let there: unknown[] = [account(), null], slot = 7;
  const asked: any[] = [];
  await outside((path, body) => {
    if (path.startsWith("/v2/messages/27")) return { messages: [{ message: message({ to: 5, nonce, recipient, sender: own }), forwardState: "PENDING" }] };
    asked.push(body);
    return { result: { context: { slot: slot++ }, value: there } };
  });
  const read = () => circleRemote.read(SOLANA, wallet, [{ hash: "s", recipient }], treasury);
  assert.deepEqual(await read(), { balance: 123_456_780n, minted: [], undelivered: [] });
  assert.equal(asked.length, 1, "balance and arrival are from one moment");
  assert.deepEqual(asked[0].params, [[wallet.account, pda(SOLANA.transmitter, "used_nonce", fromHex(nonce))], { encoding: "base64", commitment: "finalized", minContextSlot: 0 }]);
  there = [account(), { data: ["", "base64"] }];
  assert.deepEqual((await read()).minted, ["s"]);
  assert.equal(asked[1].params[1].minContextSlot, 7, "a server that is behind must not answer");
  // Circle can deliver only to an account that exists, belongs to the wallet, holds USDC and is not frozen.
  for (const bad of [null, account({ owner: SOL }), account({ mint: KNOWN.owner }), account({ state: 2 })]) {
    there = [bad, null];
    const { trouble, balance } = await read();
    assert.match(trouble!, /USDC token account/);
    assert.equal(balance, 0n);
  }
});

test("asks Circle for the fee of the right chain", async () => {
  const paths: string[] = [];
  await outside((path) => {
    paths.push(path);
    return [{ finalityThreshold: 2000, minimumFee: 0, forwardFee: { med: 200_000 } }];
  });
  for (const chain of [BASE, SOLANA]) await circleRemote.fee(chain, usdc(100));
  assert.deepEqual(paths, ["/v2/burn/USDC/fees/27/6?forward=true", "/v2/burn/USDC/fees/27/5?forward=true"]);
});
