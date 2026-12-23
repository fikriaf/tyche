// Shared by the backend (agent key) and the browser (owner key): builds treasury
// calls and signs them with ML-DSA-65. Must match smart-contract/treasury.
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Address, authorizeInvocation, hash, nativeToScVal, xdr } from "@stellar/stellar-sdk";

const AUTH_CONTEXT = new TextEncoder().encode("quantum-safe-treasury-v1/auth");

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
  usage: { day: bigint; sent_today: bigint; exposure: bigint };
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
  "NotPermitted",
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

/** Every call the treasury account can be asked to authorize. */
export const calls = {
  bridge: (treasury: string, amount: bigint, recipient: Uint8Array, maxFee: bigint, reason: string): Call => ({
    contract: treasury,
    fn: "bridge",
    args: [i128(amount), u32(BASE_DOMAIN), bytes(recipient), i128(maxFee), nativeToScVal(reason, { type: "symbol" })],
  }),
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
  recordReturn: (treasury: string, amount: bigint): Call => ({
    contract: treasury,
    fn: "record_return",
    args: [i128(amount)],
  }),
  /** A plain USDC transfer out of the treasury. Only the owner key may sign it. */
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

/** Signs `call` as the treasury account. Valid for about five minutes. */
export function signCall(
  key: Key,
  treasury: string,
  call: Call,
  network: { passphrase: string; ledger: number },
): Promise<xdr.SorobanAuthorizationEntry> {
  return authorizeInvocation({
    publicKey: treasury,
    networkPassphrase: network.passphrase,
    validUntilLedgerSeq: network.ledger + 60,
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
      const signature = ml_dsa65.sign(message, key.secretKey, { context: AUTH_CONTEXT });
      return {
        signatureScVal: nativeToScVal(
          { public_key: key.publicKey, signature },
          { type: { public_key: ["symbol", "bytes"], signature: ["symbol", "bytes"] } },
        ),
      };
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
