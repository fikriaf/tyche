// The local network runs Circle's own contracts: their Stellar code, and a private copy
// (fork) of Base Sepolia. One part of the bridge can't be copied: Circle's attesters, whose
// keys only Circle has. So this file sets the contracts up with attesters of our own, and
// answers like Circle's API: it signs a burn's message and delivers it to Circle's contract
// on the fork.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { Address, Keypair, StrKey, hash, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import * as chain from "./chain.ts";
import { config } from "./config.ts";
import { BASE_DOMAIN, USDC, evmToBytes32, fromHex, toHex } from "./treasury.ts";

const STELLAR_DOMAIN = 27;
/** Circle's TokenMessengerV2 on Base Sepolia. */
const BASE_MESSENGER = "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA";
/** Takes what the Base wallet "spends". */
const SHOP = "0x000000000000000000000000000000000000bEEF";
/** What delivery costs, in Base's 6-decimal units: 0.02 USDC. */
const FEE = 20_000n;

const { circle, baseWallet } = config;
const text = (s: string) => new TextEncoder().encode(s);
const u32 = (n: number) => nativeToScVal(n, { type: "u32" });

// ---------- Base ----------

const word = (n: bigint) => n.toString(16).padStart(64, "0");
const address = (a: string) => toHex(evmToBytes32(a));
const selector = (signature: string) => `0x${toHex(keccak_256(text(signature))).slice(0, 8)}`;
/** `bytes` arguments: where each one starts, then its length and content. */
const blobs = (...hex: string[]) => {
  const tails = hex.map((h) => word(BigInt(h.length / 2)) + h.padEnd(Math.ceil(h.length / 64) * 64, "0"));
  let at = 32 * hex.length;
  return tails.map((t) => { const here = word(BigInt(at)); at += t.length / 2; return here; }).join("") + tails.join("");
};

async function rpc(method: string, ...params: unknown[]): Promise<any> {
  const res = await fetch(circle.baseRpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(60_000),
  });
  const { result, error } = await res.json();
  if (error) throw new Error(`the local Base refused ${method}: ${error.message}`);
  return result;
}
const read = async (to: string, signature: string, args = ""): Promise<string> =>
  (await rpc("eth_call", { to, data: selector(signature) + args }, "latest")).slice(2);
/** The fork lets any address send, so this can also act as Circle or as the Base wallet. */
async function write(from: string, to: string, signature: string, args: string): Promise<string> {
  await rpc("anvil_setBalance", from, "0xde0b6b3a7640000"); // 1 ETH, for the fees
  const receipt = await rpc("eth_sendTransactionSync", { from, to, data: selector(signature) + args });
  if (receipt.status !== "0x1") throw new Error(`the local Base reverted ${signature}`);
  return receipt.transactionHash;
}
const role = async (contract: string, name: string) => `0x${(await read(contract, `${name}()`)).slice(-40)}`;

/** The Base wallet pays someone. */
export const spend = (amount: bigint) =>
  write(baseWallet, circle.baseUsdc, "transfer(address,uint256)", address(SHOP) + word(amount / 10n));

// ---------- setup ----------

/** Two keys that stay the same as long as the sponsor does. Circle's contracts want two signatures. */
const attesters = (sponsor: Keypair) =>
  [1, 2].map((n) => {
    const key = hash(text(`local attester ${n} of ${sponsor.secret()}`));
    const id = `0x${toHex(keccak_256(secp256k1.getPublicKey(key, false).slice(1)).slice(-20))}`;
    return { key, id };
  }).sort((a, b) => (a.id < b.id ? -1 : 1));

/** Puts Circle's contracts on the local Stellar network, with the settings they have on testnet. */
export async function deployCircle(sponsor: Keypair, usdc: string): Promise<string> {
  const wasm = (name: string) => readFileSync(new URL(`../../smart-contract/circle/${name}.wasm`, import.meta.url));
  const admin = new Address(sponsor.publicKey()).toScVal();
  const struct = (fields: Record<string, xdr.ScVal>) =>
    xdr.ScVal.scvMap(Object.keys(fields).sort().map((k) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: fields[k] })));
  const list = (...items: xdr.ScVal[]) => xdr.ScVal.scvVec(items);
  const bytes = (hex: string) => nativeToScVal(fromHex(hex), { type: "bytes" });

  const transmitter = await chain.deploy(sponsor, wasm("message_transmitter"), [struct({
    admin, attester_manager: admin, owner: admin, pauser: admin, rescuer: admin,
    attesters: list(...attesters(sponsor).map((a) => bytes(a.id.slice(2)))),
    signature_threshold: u32(2), local_domain: u32(STELLAR_DOMAIN), max_message_body_size: u32(8192), version: u32(1),
  })]);
  const messenger = await chain.deploy(sponsor, wasm("token_messenger_minter"), [struct({
    admin, denylister: admin, fee_recipient: admin, min_fee_controller: admin, owner: admin, pauser: admin, rescuer: admin,
    token_controller: admin, message_transmitter: new Address(transmitter).toScVal(), message_body_version: u32(1),
    remote_domains: list(u32(BASE_DOMAIN)), remote_token_messengers: list(bytes(address(BASE_MESSENGER))),
  })]);
  const token = new Address(usdc).toScVal();
  await chain.submit(sponsor, { contract: messenger, fn: "set_token_decimal_config", args: [token, u32(7), u32(6)] });
  await chain.submit(sponsor, {
    contract: messenger, fn: "set_max_burn_amount_per_message",
    args: [token, nativeToScVal(10_000_000n * USDC, { type: "i128" })],
  });
  return messenger;
}

/** Tells Circle's contracts on the fork about our attesters and our Stellar side. The Base wallet starts empty. */
export async function connectBase(sponsor: Keypair, messenger: string, usdc: string) {
  const id = (contract: string) => toHex(StrKey.decodeContract(contract));
  const stellar = word(BigInt(STELLAR_DOMAIN));
  const now = await read(BASE_MESSENGER, "remoteTokenMessengers(uint32)", stellar);
  if (now === id(messenger)) return;

  const manager = await role(circle.baseTransmitter, "attesterManager");
  for (const a of attesters(sponsor))
    if (!BigInt(`0x${await read(circle.baseTransmitter, "isEnabledAttester(address)", address(a.id))}`))
      await write(manager, circle.baseTransmitter, "enableAttester(address)", address(a.id));
  const minter = await role(BASE_MESSENGER, "localMinter");
  await write(await role(minter, "tokenController"), minter, "linkTokenPair(address,uint32,bytes32)",
    address(circle.baseUsdc) + stellar + id(usdc));
  const balance = BigInt(`0x${await read(circle.baseUsdc, "balanceOf(address)", address(baseWallet))}`);
  if (balance) await spend(balance * 10n);
  // Last, because it marks the rest as done.
  const owner = await role(BASE_MESSENGER, "owner");
  if (BigInt(`0x${now}`)) await write(owner, BASE_MESSENGER, "removeRemoteTokenMessenger(uint32)", stellar);
  await write(owner, BASE_MESSENGER, "addRemoteTokenMessenger(uint32,bytes32)", stellar + id(messenger));
}

// ---------- the part of Circle that signs and delivers ----------

async function deliver(sponsor: Keypair, burn: string) {
  const tx = await chain.server.getTransaction(burn);
  if (tx.status !== "SUCCESS") return undefined;
  const sent = tx.events.contractEventsXdr.flat().find((e) => {
    const [topic] = e.body.v0.topics;
    return topic && scValToNative(topic) === "message_sent";
  });
  if (!sent) return undefined;
  const message = Uint8Array.from(scValToNative(sent.body.v0.data).message as Uint8Array);
  const number = (at: number) => BigInt(`0x${toHex(message.subarray(at, at + 32))}`);
  // Like Circle, fill in the fields the sender leaves empty: the nonce, the finality reached and the fee.
  // The layout is in Circle's MessageV2.sol and BurnMessageV2.sol.
  message.set(hash(text(burn)), 12);
  message.set(message.subarray(140, 144), 144);
  message.set(fromHex(word(FEE)), 148 + 164);
  const digest = keccak_256(message);
  const attestation = attesters(sponsor).map(({ key }) => {
    const s = secp256k1.sign(digest, key, { prehash: false, format: "recovered" });
    return toHex(s.subarray(1)) + (s[0] + 27).toString(16);
  }).join("");
  const out = { message: `0x${toHex(message)}`, attestation: `0x${attestation}`, status: "complete" };

  const nonce = toHex(message.subarray(12, 44));
  if (BigInt(`0x${await read(circle.baseTransmitter, "usedNonces(bytes32)", nonce)}`)) return out;
  // Circle delivers only what asks for it and pays enough.
  const asks = toHex(message.subarray(148 + 228)).startsWith(toHex(text("cctp-forward")));
  if (!asks || number(148 + 132) < FEE) return { ...out, forwardState: "FAILED" };
  await write(SHOP, circle.baseTransmitter, "receiveMessage(bytes,bytes)", blobs(toHex(message), attestation));
  return out;
}

/** Starts the two parts of Circle's API that the agent uses, and returns their address. */
export async function startAttesters(sponsor: Keypair): Promise<string> {
  // One at a time, so nothing is delivered twice.
  let queue: Promise<unknown> = Promise.resolve();
  const api = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    const reply = (code: number, body: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
    try {
      if (url.pathname === `/v2/burn/USDC/fees/${STELLAR_DOMAIN}/${BASE_DOMAIN}`)
        return reply(200, [{ finalityThreshold: 2000, minimumFee: 0, forwardFee: { med: Number(FEE) } }]);
      if (url.pathname !== `/v2/messages/${STELLAR_DOMAIN}`) return reply(404, {});
      const job = queue.then(() => deliver(sponsor, url.searchParams.get("transactionHash") ?? ""));
      queue = job.catch(() => {});
      const message = await job;
      reply(message ? 200 : 404, message ? { messages: [message] } : {});
    } catch (error) {
      console.error("local attesters:", (error as Error).message);
      reply(500, {});
    }
  });
  await new Promise<void>((ready) => api.listen(0, "127.0.0.1", ready));
  return `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
}
