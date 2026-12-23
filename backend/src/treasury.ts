// Shared by the backend (agent key) and the browser (owner key): builds treasury
// calls and signs them with ML-DSA-65. Must match smart-contract/treasury.
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Address, authorizeInvocation, hash, nativeToScVal, xdr } from "@stellar/stellar-sdk";

const AUTH_CONTEXT = new TextEncoder().encode("quantum-safe-treasury-v1/auth");
const TRANSFER_CONTEXT = new TextEncoder().encode("quantum-safe-treasury-v1/transfer");
/** How long a signature stays valid: about five minutes. */
const VALID_LEDGERS = 60;

/** One USDC in Stellar's 7-decimal units. */
export const USDC = 10_000_000n;
export const BASE_DOMAIN = 6;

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

export interface Call {
  contract: string;
  fn: string;
  args: xdr.ScVal[];
}

/** Names for the contract's error codes, in order from 1. */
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

/** Every call the owner can sign as the treasury account. */
export const calls = {
  setPolicy: (treasury: string, policy: Policy): Call => ({
    contract: treasury,
    fn: "set_policy",
    args: [policyVal(policy)],
  }),
  setDestination: (treasury: string, recipient: Uint8Array, approved: boolean): Call => ({
    contract: treasury,
    fn: "set_destination",
    args: [u32(BASE_DOMAIN), bytes(recipient), bool(approved)],
  }),
  setFrozen: (treasury: string, frozen: boolean): Call => ({ contract: treasury, fn: "set_frozen", args: [bool(frozen)] }),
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
};

export const invokeArgs = (call: Call) =>
  new xdr.InvokeContractArgs({
    contractAddress: new Address(call.contract).toScAddress(),
    functionName: call.fn,
    args: call.args,
  });

const signatureVal = (key: Key, message: Uint8Array, context: Uint8Array) =>
  nativeToScVal(
    { public_key: key.publicKey, signature: ml_dsa65.sign(message, key.secretKey, { context }) },
    { type: { public_key: ["symbol", "bytes"], signature: ["symbol", "bytes"] } },
  );

/**
 * The agent's one power: a signed transfer to Base. `sequence` must be the
 * treasury's usage.transfers. The call needs no other authorization.
 */
export function signTransfer(
  key: Key,
  treasury: string,
  t: { amount: bigint; recipient: Uint8Array; maxFee: bigint; reason: string; sequence: bigint; ledger: number },
): Call {
  const transfer = nativeToScVal(
    {
      amount: t.amount, domain: BASE_DOMAIN, recipient: t.recipient, max_fee: t.maxFee, reason: t.reason,
      sequence: t.sequence, valid_until: t.ledger + VALID_LEDGERS,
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
  return { contract: treasury, fn: "bridge", args: [transfer, signatureVal(key, message, TRANSFER_CONTEXT)] };
}

/** Signs `call` as the treasury account. Only the owner key is accepted. */
export function signCall(
  key: Key,
  treasury: string,
  call: Call,
  network: { passphrase: string; ledger: number },
): Promise<xdr.SorobanAuthorizationEntry> {
  return authorizeInvocation({
    publicKey: treasury,
    networkPassphrase: network.passphrase,
    validUntilLedgerSeq: network.ledger + VALID_LEDGERS,
    invocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invokeArgs(call)),
      subInvocations: [],
    }),
    signer: async (_preimage, payload) => {
      // Payload hash, then the treasury's address: see __check_auth.
      const address = new Address(treasury).toScVal().toXdr();
      const message = new Uint8Array(payload.length + address.length);
      message.set(payload);
      message.set(address, payload.length);
      return { signatureScVal: signatureVal(key, message, AUTH_CONTEXT) };
    },
  });
}

export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const fromHex = (h: string) => {
  if (!/^([0-9a-f]{2})*$/i.test(h)) throw new Error("not hex");
  return Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
};
/** A 20-byte EVM address as the 32 bytes CCTP expects. */
export const evmToBytes32 = (address: string) => {
  if (!/^0x[0-9a-f]{40}$/i.test(address)) throw new Error(`invalid EVM address: ${address}`);
  return fromHex(address.slice(2).padStart(64, "0"));
};
