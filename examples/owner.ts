// Signs one owner action with your key backup and lets the server send it.
//   node examples/owner.ts treasury-owner-key.json freeze
//   node examples/owner.ts treasury-owner-key.json approve Ethereum
// The backup file controls all the money, so keep it off shared computers.
import { readFileSync } from "node:fs";
import { calls, fromHex, invokeArgs, keyFromSeed, signCall, toBytes32, toUnits, type Call } from "../backend/src/treasury.ts";
import { withKey } from "./session.ts";

const url = process.env.TYCHE_URL ?? "http://127.0.0.1:4000";
const [file, action = "", ...rest] = process.argv.slice(2);
const stop = (why: string): never => {
  console.error(why);
  process.exit(1);
};
process.on("uncaughtException", (error) => stop(error.message));

if (!file) stop("Use: owner.ts <backup file> <action>");
const key = keyFromSeed(fromHex(JSON.parse(readFileSync(file, "utf8")).ownerSeed));
const session = await withKey(url, key);
const state = await (await fetch(`${url}/api/state`, { headers: session })).json();
const { treasury, wallets, status } = state;
if (!treasury) stop(state.error ?? "This server has no treasury yet.");

const actions: Record<string, () => Call> = {
  freeze: () => calls.setFrozen(treasury, true),
  unfreeze: () => calls.setFrozen(treasury, false),
  // approve <chain>
  approve: () => {
    const wallet = wallets.find((w: any) => w.name.toLowerCase() === rest[0]?.toLowerCase())
      ?? stop(`Name one of the wallets: ${wallets.map((w: any) => `${w.name} ${w.address}`).join(", ")}`);
    return calls.setDestination(treasury, wallet.domain, toBytes32(wallet.domain, wallet.account), true);
  },
  // limits <per transfer> <per day> <outside at once>
  limits: () => calls.setPolicy(treasury, {
    per_transfer: toUnits(rest[0]), per_day: toUnits(rest[1]), max_exposure: toUnits(rest[2]),
    max_fee: BigInt(status.policy.max_fee),
  }),
  // record <everything ever spent or sent back>
  record: () => calls.recordReturn(treasury, toUnits(rest[0])),
  // withdraw <amount> <Stellar address>
  withdraw: () => calls.withdraw(treasury, status.usdc, rest[1], toUnits(rest[0])),
  // withdraw-all <Stellar address>
  "withdraw-all": () => calls.withdrawAll(treasury, rest[0]),
};
if (!Object.hasOwn(actions, action)) stop(`Use: owner.ts <backup file> ${Object.keys(actions).join("|")}`);

const call = actions[action]();
const auth = await signCall(key, treasury, call, state);
const answer = await fetch(`${url}/api/owner`, {
  method: "POST",
  headers: { "content-type": "application/json", ...session },
  body: JSON.stringify({ call: invokeArgs(call).toXdr("base64"), auth: auth.toXdr("base64") }),
});
const { hash, error } = await answer.json();
if (!answer.ok) stop(`Refused: ${error}`);
console.log(`${action} done, transaction ${hash}`);
