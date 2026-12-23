// Shared by the backend (agent key) and the browser (owner key): builds treasury
// calls and signs them with ML-DSA-65. Must match smart-contract/treasury and purse.
import { keccak_256 } from "@noble/hashes/sha3.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  Address, authorizeInvocation, buildAuthorizationEntryPreimage, hash, nativeToScVal, scValToNative, xdr,
} from "@stellar/stellar-sdk";
import { chainOf } from "./chains.ts";

const AUTH_CONTEXT = new TextEncoder().encode("quantum-safe-treasury-v1/auth");
const TRANSFER_CONTEXT = new TextEncoder().encode("quantum-safe-treasury-v1/transfer");
const FREEZE_CONTEXT = new TextEncoder().encode("quantum-safe-treasury-v1/freeze");
const SIGN_IN_CONTEXT = new TextEncoder().encode("quantum-safe-treasury-v1/sign-in");
const PAY_CONTEXT = new TextEncoder().encode("quantum-safe-treasury-v1/purse");
/** How long a signature stays valid: about five minutes. */
export const VALID_LEDGERS = 60;

/** One USDC in Stellar's 7-decimal units. */
export const USDC = 10_000_000n;

/** Rounded down to cents, for reading. */
export const usd = (x: bigint) => {
  const cents = (x < 0n ? -x : x) / (USDC / 100n);
  return `${x < 0n ? "-" : ""}${(cents / 100n).toLocaleString("en-US")}.${String(cents % 100n).padStart(2, "0")} USDC`;
};
/** An amount someone typed, exact to the last of the 7 decimals. */
export function toUnits(value: string) {
  const input = value.trim();
  if (!/^\d+(\.\d{1,7})?$/.test(input)) throw new Error("Enter an amount like 25 or 25.50.");
  const [whole, part = ""] = input.split(".");
  return BigInt(whole + part.padEnd(7, "0"));
}
/** Every digit, for forms and signatures. */
export const exact = (units: bigint | string) => {
  const digits = String(units).padStart(8, "0");
  return `${digits.slice(0, -7)}.${digits.slice(-7)}`.replace(/\.?0+$/, "");
};

export interface Key {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export interface Policy {
  per_transfer: bigint;
  per_day: bigint;
  max_exposure: bigint;
  max_fee: bigint;
}

export interface Status {
  owner: Uint8Array;
  agent: Uint8Array;
  usdc: string;
  messenger: string;
  policy: Policy;
  usage: { day: bigint; sent_today: bigint; exposure: bigint; returned: bigint; transfers: bigint };
  frozen: boolean;
}

/** What the agent may pay out of its purse. */
export interface PurseLimits {
  per_payment: bigint;
  per_day: bigint;
}

export interface PurseStatus {
  treasury: string;
  usdc: string;
  limits: PurseLimits;
  usage: { day: bigint; paid_today: bigint };
  payees: string[];
}

export interface Call {
  contract: string;
  fn: string;
  args: xdr.ScVal[];
}

/** Names for the contract's error codes, in order from 101. */
export const ERRORS = [
  "UnknownSigner",
  "StaleTransfer",
  "Frozen",
  "InvalidAmount",
  "DestinationNotApproved",
  "FeeTooHigh",
  "OverTransferLimit",
  "OverDailyLimit",
  "OverExposureLimit",
  "InvalidPolicy",
  "KeysMustDiffer",
  "AllowanceInUse",
];
/** The same for the purse. */
export const PURSE_ERRORS = [
  "UnknownSigner",
  "Frozen",
  "NotAPayment",
  "InvalidAmount",
  "PayeeNotApproved",
  "OverPaymentLimit",
  "OverDailyLimit",
  "InvalidLimits",
  "InvalidPayee",
  "TooManyPayees",
];

export const keyFromSeed = (seed: Uint8Array): Key => ml_dsa65.keygen(seed);
export const keyHash = (publicKey: Uint8Array): Uint8Array => hash(publicKey);

const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" });
const u32 = (value: number) => nativeToScVal(value, { type: "u32" });
export const bytes = (value: Uint8Array) => nativeToScVal(value, { type: "bytes" });
const bool = (value: boolean) => nativeToScVal(value);

export const policyVal = (p: Policy) =>
  nativeToScVal(p, {
    type: {
      per_transfer: ["symbol", "i128"],
      per_day: ["symbol", "i128"],
      max_exposure: ["symbol", "i128"],
      max_fee: ["symbol", "i128"],
    },
  });

export const purseLimitsVal = (limits: PurseLimits) =>
  nativeToScVal(limits, { type: { per_payment: ["symbol", "i128"], per_day: ["symbol", "i128"] } });

/** Every call the owner can sign as the treasury account. */
export const calls = {
  setPolicy: (treasury: string, policy: Policy): Call => ({
    contract: treasury,
    fn: "set_policy",
    args: [policyVal(policy)],
  }),
  /** Throws when `recipient` is no address on that chain. */
  setDestination: (treasury: string, domain: number, recipient: Uint8Array, approved: boolean): Call => {
    showAddress(domain, recipient);
    return { contract: treasury, fn: "set_destination", args: [u32(domain), bytes(recipient), bool(approved)] };
  },
  setFrozen: (treasury: string, frozen: boolean): Call => ({ contract: treasury, fn: "set_frozen", args: [bool(frozen)] }),
  /** `agent` is the hash of the new agent's public key. */
  setAgent: (treasury: string, agent: Uint8Array): Call => ({ contract: treasury, fn: "set_agent", args: [bytes(agent)] }),
  /** `total` is the lifetime total, so signing it again counts once. */
  recordReturn: (treasury: string, total: bigint): Call => ({
    contract: treasury,
    fn: "record_return",
    args: [i128(total)],
  }),
  /** A plain USDC transfer out of the treasury. */
  withdraw: (treasury: string, usdc: string, to: string, amount: bigint): Call => ({
    contract: usdc,
    fn: "transfer",
    args: [new Address(treasury).toScVal(), new Address(to).toScVal(), i128(amount)],
  }),
  /** All the USDC that is there when it lands. A refill just before can't make it fail. */
  withdrawAll: (treasury: string, to: string): Call => ({ contract: treasury, fn: "withdraw_all", args: [new Address(to).toScVal()] }),
  setPurseLimits: (purse: string, limits: PurseLimits): Call => ({ contract: purse, fn: "set_limits", args: [purseLimitsVal(limits)] }),
  setPayee: (purse: string, payee: string, approved: boolean): Call => ({
    contract: purse,
    fn: "set_payee",
    args: [new Address(payee).toScVal(), bool(approved)],
  }),
  takeBack: (purse: string): Call => ({ contract: purse, fn: "take_back", args: [] }),
};

/** What signing `call` does, read back from the call itself. */
export function describe({ contract, fn, args }: Call): string {
  const [a, b, c] = args.map((x) => scValToNative(x));
  if (fn === "transfer" ? a === b : fn === "withdraw_all" && a === contract)
    throw new Error("This sends the money to the treasury itself, so nothing would move.");
  switch (fn) {
    case "set_policy":
      return `Set the limits to ${exact(a.per_transfer)} USDC per transfer, ${exact(a.per_day)} USDC per day and ${
        exact(a.max_exposure)} USDC outside at once, with a bridge fee of up to ${exact(a.max_fee)} USDC.`;
    case "set_destination": {
      const { name, isSolana } = chainOf(a);
      const wallet = `${isSolana ? "the USDC token account " : ""}${showAddress(a, b)} on ${name}`;
      return c ? `Let the agent send money to ${wallet}.` : `Stop the agent from sending money to ${wallet}.`;
    }
    case "set_frozen":
      return a ? "Freeze transfers." : "Unfreeze transfers. If someone may have the agent's key, change that key first.";
    case "set_agent":
      return `Give the agent a new key, ${toHex(a)}. Its old key stops working.`;
    case "record_return":
      return `Save ${exact(a)} USDC as the total that came back, was spent or went to fees. You can raise it later, but not lower it.`;
    case "transfer":
      return `Send ${exact(c)} USDC from the treasury to ${b}. This can't be undone.`;
    case "withdraw_all":
      return `Send all the USDC in the treasury to ${a}. This can't be undone.`;
    case "set_limits":
      return `Let the agent pay up to ${exact(a.per_payment)} USDC at once and ${exact(a.per_day)} USDC per day from the purse ${contract}.`;
    case "set_payee":
      return b ? `Let the agent pay ${a} from the purse ${contract}.` : `Stop the agent from paying ${a} from the purse ${contract}.`;
    case "take_back":
      return `Move all the USDC in the purse ${contract} back to the treasury.`;
    default:
      throw new Error(`This app does not sign ${fn}.`);
  }
}

export const invokeArgs = (call: Call) =>
  new xdr.InvokeContractArgs({
    contractAddress: new Address(call.contract).toScAddress(),
    functionName: call.fn,
    args: call.args,
  });

/** The other way round, for calls that arrive as text. Throws on anything else. */
export function readCall(base64: string): Call {
  const { contractAddress, functionName, args } = xdr.InvokeContractArgs.fromXdr(base64, "base64");
  return { contract: Address.fromScAddress(contractAddress).toString(), fn: String(functionName), args: [...args] };
}

const signatureVal = (key: Key, message: Uint8Array, context: Uint8Array) =>
  nativeToScVal(
    { public_key: key.publicKey, signature: ml_dsa65.sign(message, key.secretKey, { context }) },
    { type: { public_key: ["symbol", "bytes"], signature: ["symbol", "bytes"] } },
  );

/**
 * What the agent is for: a signed transfer to another chain. `sequence` must be the
 * treasury's usage.transfers. The call needs no other authorization.
 */
export function signTransfer(
  key: Key,
  treasury: string,
  t: { amount: bigint; domain: number; recipient: Uint8Array; maxFee: bigint; reason: string; sequence: bigint; ledger: number },
): Call & { validUntil: number } {
  const validUntil = t.ledger + VALID_LEDGERS;
  const transfer = nativeToScVal(
    {
      amount: t.amount, domain: t.domain, recipient: t.recipient, max_fee: t.maxFee, reason: t.reason,
      sequence: t.sequence, valid_until: validUntil,
    },
    {
      type: {
        amount: ["symbol", "i128"], domain: ["symbol", "u32"], recipient: ["symbol", "bytes"],
        max_fee: ["symbol", "i128"], reason: ["symbol", "symbol"], sequence: ["symbol", "u64"],
        valid_until: ["symbol", "u32"],
      },
    },
  );
  const message = xdr.ScVal.scvVec([new Address(treasury).toScVal(), transfer]).toXdr();
  return { contract: treasury, fn: "bridge", args: [transfer, signatureVal(key, message, TRANSFER_CONTEXT)], validUntil };
}

/** Everything a transfer says, as one text, to compare what was signed with what landed. */
export const terms = (
  t: { sequence: bigint; domain: number; recipient: Uint8Array; amount: bigint; max_fee: bigint; reason: string },
) => [t.sequence, t.domain, toHex(t.recipient), t.amount, t.max_fee, t.reason].join(" ");

/** The agent's emergency stop. Only the owner can undo it. */
export function signFreeze(key: Key, treasury: string, ledger: number): Call {
  const validUntil = u32(ledger + VALID_LEDGERS);
  const message = xdr.ScVal.scvVec([new Address(treasury).toScVal(), validUntil]).toXdr();
  return { contract: treasury, fn: "freeze", args: [validUntil, signatureVal(key, message, FREEZE_CONTEXT)] };
}

const invocation = (call: Call) =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invokeArgs(call)),
    subInvocations: [],
  });

/** Payload hash, then the account's address: see __check_auth. */
const authMessage = (payload: Uint8Array, account: string) => {
  const address = new Address(account).toScVal().toXdr();
  const message = new Uint8Array(payload.length + address.length);
  message.set(payload);
  message.set(address, payload.length);
  return message;
};

interface Network { passphrase: string; ledger: number }
const signAs = (key: Key, account: string, context: Uint8Array, call: Call, network: Network, ledgers: number) =>
  authorizeInvocation({
    publicKey: account,
    networkPassphrase: network.passphrase,
    validUntilLedgerSeq: network.ledger + ledgers,
    invocation: invocation(call),
    signer: async (_preimage, payload) => ({ signatureScVal: signatureVal(key, authMessage(payload, account), context) }),
  });

/** Signs `call` as the treasury account. Only the owner key is accepted. */
export const signCall = (key: Key, treasury: string, call: Call, network: Network): Promise<xdr.SorobanAuthorizationEntry> =>
  signAs(key, treasury, AUTH_CONTEXT, call, network, VALID_LEDGERS);

/** Signs a payment as the purse account. Only the agent's key is accepted, and only for a USDC transfer. */
export const signPayment = (key: Key, purse: string, call: Call, network: Network, ledgers: number): Promise<xdr.SorobanAuthorizationEntry> =>
  signAs(key, purse, PAY_CONTEXT, call, network, ledgers);

/** The last ledger that takes the signature. */
export const expires = ({ credentials }: xdr.SorobanAuthorizationEntry) =>
  credentials.type === "sorobanCredentialsAddressV2" ? credentials.addressV2.signatureExpirationLedger : 0;

/** Whether `entry` is a signature by the owner (a key hash) over exactly `call`, as made by `signCall`. */
export function ownerSigned(
  entry: xdr.SorobanAuthorizationEntry, call: Call, treasury: string, owner: Uint8Array, passphrase: string,
): boolean {
  try {
    if (entry.credentials.type !== "sorobanCredentialsAddressV2") return false;
    const { address, signature, signatureExpirationLedger } = entry.credentials.addressV2;
    const by = scValToNative(signature);
    const payload = hash(buildAuthorizationEntryPreimage(entry, signatureExpirationLedger, passphrase).toXdr());
    return Address.fromScAddress(address).toString() === treasury &&
      entry.rootInvocation.toXdr("hex") === invocation(call).toXdr("hex") &&
      toHex(keyHash(by.public_key)) === toHex(owner) &&
      ml_dsa65.verify(by.signature, authMessage(payload, treasury), by.public_key, { context: AUTH_CONTEXT });
  } catch {
    return false; // malformed
  }
}

/** Names the server, so that another one can't pass on its challenge and use the answer. */
const signInMessage = (host: string, challenge: string) => new TextEncoder().encode(`${host}\n${challenge}`);
/** Opens a session on the server at `host` with the owner key. It has a context of its own, so it can never move money. */
export const signIn = (key: Key, host: string, challenge: string) => ({
  challenge, key: toHex(key.publicKey),
  signature: toHex(ml_dsa65.sign(signInMessage(host, challenge), key.secretKey, { context: SIGN_IN_CONTEXT })),
});
export function signedIn({ challenge, key, signature }: ReturnType<typeof signIn>, host: string): boolean {
  try {
    return ml_dsa65.verify(fromHex(signature), signInMessage(host, challenge), fromHex(key), { context: SIGN_IN_CONTEXT });
  } catch {
    return false; // malformed
  }
}

export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const fromHex = (h: string) => {
  if (!/^([0-9a-f]{2})*$/i.test(h)) throw new Error("not hex");
  return Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
};
/** EIP-55: upper and lower case letters in an EVM address are a checksum. */
const checksummed = (hex: string) => {
  const sum = toHex(keccak_256(new TextEncoder().encode(hex)));
  return `0x${[...hex].map((c, i) => (parseInt(sum[i], 16) > 7 ? c.toUpperCase() : c)).join("")}`;
};
/** A 20-byte EVM address as the 32 bytes CCTP expects. */
export const evmToBytes32 = (address: string) => {
  if (!/^0x[0-9a-f]{40}$/i.test(address)) throw new Error(`invalid EVM address: ${address}`);
  const hex = address.slice(2).toLowerCase();
  const mixed = address.slice(2) !== hex && address.slice(2) !== hex.toUpperCase();
  if (mixed && address !== checksummed(hex)) throw new Error(`mistyped EVM address: ${address}`);
  return fromHex(hex.padStart(64, "0"));
};

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function toBase58(value: Uint8Array) {
  let text = "", zeros = 0;
  for (let n = BigInt(`0x${toHex(value)}`); n; n /= 58n) text = BASE58[Number(n % 58n)] + text;
  while (value[zeros] === 0) zeros++;
  return "1".repeat(zeros) + text;
}
/** A Solana address has no checksum. A mistyped wallet shows up later: it has no USDC token account. */
export function fromBase58(address: string) {
  const wrong = new Error(`invalid Solana address: ${address}`);
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) throw wrong;
  const n = [...address].reduce((sum, c) => sum * 58n + BigInt(BASE58.indexOf(c)), 0n);
  if (n >> 256n) throw wrong;
  const value = fromHex(n.toString(16).padStart(64, "0"));
  if (toBase58(value) !== address) throw wrong;
  return value;
}

/** An address in the chain's own format as the 32 bytes CCTP expects. On Solana it is the token account. */
export const toBytes32 = (domain: number, address: string) => (chainOf(domain).isSolana ? fromBase58 : evmToBytes32)(address);
/** The other way round. Throws when the bytes are no address on that chain. */
export function showAddress(domain: number, value: Uint8Array) {
  const { name, isSolana } = chainOf(domain);
  // An EVM address starts with 12 empty bytes here. No real Solana account does.
  const isEvm = value.slice(0, 12).every((x) => !x);
  if (value.length !== 32 || isEvm === Boolean(isSolana)) throw new Error(`This is not an address on ${name}.`);
  return isSolana ? toBase58(value) : checksummed(toHex(value.slice(12)));
}
