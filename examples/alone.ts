// For the day your Tyche server is gone: does what the owner may do with nothing but the owner key and Stellar.
//   node examples/alone.ts <key file> <treasury> look
//   node examples/alone.ts <key file> <treasury> freeze
//   node examples/alone.ts <key file> <treasury> withdraw-all <Stellar address>
// The key file is the backup from the page, or a text file with the signer app's recovery code. It controls all the
// money: use your own computer, and delete a text file with the code afterwards.
import { readFileSync } from "node:fs";
import { Address, Keypair } from "@stellar/stellar-sdk";
import { ERRORS, calls, fromHex, keyFromSeed, keyHash, signCall, toHex, usd, type Call, type Status } from "../backend/src/treasury.ts";

process.env.STELLAR_NETWORK ||= "testnet";
process.env.BASE_WALLET ||= "0x000000000000000000000000000000000000dEaD"; // the settings ask for one, and nothing here uses it
const { config } = await import("../backend/src/config.ts");
const chain = await import("../backend/src/chain.ts");
const { refusal } = await import("../backend/src/guard.ts");

const [file, treasury, action, to] = process.argv.slice(2);
const stop = (why: string): never => {
  console.error(why);
  process.exit(1);
};
process.on("uncaughtException", (error) => stop(error.message));
if (!file || !treasury || !["look", "freeze", "withdraw-all"].includes(action) || (action === "withdraw-all") !== Boolean(to))
  stop("Use: alone.ts <key file> <treasury> look|freeze|withdraw-all <Stellar address>");

const text = readFileSync(file, "utf8").trim(), seed = text.startsWith("{") ? JSON.parse(text).ownerSeed : text;
if (!/^[0-9a-f]{64}$/i.test(seed)) stop("This file holds neither a key backup nor a recovery code.");
const key = keyFromSeed(fromHex(seed));

// Any account may pay the fee. Test networks give a new one some XLM.
const payer = Keypair.random();
await chain.fund(payer.publicKey());
const { usdc, owner, frozen } = await chain.view<Status>(payer, { contract: treasury, fn: "status", args: [] });
const balance = () => chain.view<bigint>(payer, { contract: usdc, fn: "balance", args: [new Address(treasury).toScVal()] });
const held = await balance();
console.log(`The treasury has ${usd(held)} and is ${frozen ? "frozen" : "not frozen"}.`);
if (toHex(owner) !== toHex(keyHash(key.publicKey))) stop("This key is not the owner of that treasury.");

if (action === "withdraw-all" && !held) stop("There is nothing to withdraw.");
if (action !== "look") {
  chain.errorNames.set(treasury, ERRORS);
  const call: Call = action === "freeze" ? calls.setFrozen(treasury, true) : calls.withdrawAll(treasury, to);
  const why = refusal(call, treasury, usdc);
  if (why) stop(why);
  const { sequence: ledger } = await chain.server.getLatestLedger();
  const { hash } = await chain.submit(payer, call, [await signCall(key, treasury, call, { ledger, passphrase: config.passphrase })]);
  console.log(`${action} done, transaction ${hash}. The treasury has ${usd(await balance())} now.`);
}
