// Signs one owner action with your key backup and lets the server send it.
//   node examples/owner.ts treasury-owner-key.json freeze
// The backup file controls all the money, so keep it off shared computers.
import { readFileSync } from "node:fs";
import { USDC, calls, evmToBytes32, fromHex, invokeArgs, keyFromSeed, signCall, type Call } from "../backend/src/treasury.ts";

const url = process.env.TYCHE_URL ?? "http://127.0.0.1:4000";
const [file, action = "", ...rest] = process.argv.slice(2);
const stop = (why: string): never => {
  console.error(why);
  process.exit(1);
};
process.on("uncaughtException", (error) => stop(error.message));

/** "25.5" in the units the contract counts in. */
const units = (value = "") => {
  if (!/^\d+(\.\d{1,6})?$/.test(value)) stop(`Not an amount: ${value || "nothing"}`);
  return BigInt(Math.round(Number(value) * 1e6)) * (USDC / 1_000_000n);
};

const state = await (await fetch(`${url}/api/state`)).json();
const { treasury, baseWallet, status } = state;
if (!treasury) stop(state.error ?? "This server has no treasury yet.");

const actions: Record<string, () => Call> = {
  freeze: () => calls.setFrozen(treasury, true),
  unfreeze: () => calls.setFrozen(treasury, false),
  approve: () => calls.setDestination(treasury, evmToBytes32(baseWallet), true),
  // limits <per transfer> <per day> <outside at once>
  limits: () => calls.setPolicy(treasury, {
    per_transfer: units(rest[0]), per_day: units(rest[1]), max_exposure: units(rest[2]),
    max_fee: BigInt(status.policy.max_fee),
  }),
  // record <everything ever spent or sent back>
  record: () => calls.recordReturn(treasury, units(rest[0])),
  // withdraw <amount> <Stellar address>
  withdraw: () => calls.withdraw(treasury, status.usdc, rest[1], units(rest[0])),
};
if (!file || !Object.hasOwn(actions, action)) stop(`Use: owner.ts <backup file> ${Object.keys(actions).join("|")}`);

const key = keyFromSeed(fromHex(JSON.parse(readFileSync(file, "utf8")).ownerSeed));
const call = actions[action]();
const auth = await signCall(key, treasury, call, state);
const answer = await fetch(`${url}/api/owner`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ call: invokeArgs(call).toXdr("base64"), auth: auth.toXdr("base64") }),
});
const { hash, error } = await answer.json();
if (!answer.ok) stop(`Refused: ${error}`);
console.log(`${action} done, transaction ${hash}`);
