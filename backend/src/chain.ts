// Talks to Stellar. The sponsor is an ordinary Ed25519 account that only pays
// fees: it cannot move treasury money.
import { NULL_ACCOUNT } from "@stellar/stellar-sdk/contract";
import {
  Account, Address, Asset, Keypair, Operation, TransactionBuilder, hash, humanizeEvents, rpc, scValToNative, xdr,
} from "@stellar/stellar-sdk";
import { config } from "./config.ts";
import { invokeArgs, terms, type Call } from "./treasury.ts";

export const server = new rpc.Server(config.rpcUrl, { allowHttp: config.local, timeout: 15_000 });

export class Rejected extends Error {}

/** Error names by contract, because other contracts have codes of their own. */
export const errorNames = new Map<string, string[]>();

/** Why Circle's contracts refuse a transfer. No other contract here uses these codes. */
const CIRCLE: Record<number, string> = {
  1000: "Circle has paused its bridge",
  6100: "Circle has banned this treasury from its bridge",
  6304: "Circle allows less than this per transfer",
  7105: "Circle now asks for a higher bridge fee",
  7106: "Circle does not deliver from Stellar to this chain",
};

/** The root cause of a failed simulation: its first error event. */
export function explain(sim: Pick<rpc.Api.SimulateTransactionErrorResponse, "error" | "events">): string {
  for (const { contractId, topics, data } of humanizeEvents(sim.events ?? [])) {
    if (topics[0] !== "error") continue;
    const error = topics[1] as { type: string; code: number; value?: string };
    const name = error.type === "contract" && (errorNames.get(contractId ?? "")?.[error.code - 101] ?? CIRCLE[error.code]);
    if (name) return name;
    const message = [data].flat().find((x) => typeof x === "string");
    if (message === "failed verification") return "InvalidSignature";
    if (message) return message;
  }
  return sim.error.split("\n")[0].slice(0, 200);
}

const invoke = (call: Call, auth: xdr.SorobanAuthorizationEntry[] = []) =>
  Operation.invokeHostFunction({
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(invokeArgs(call)),
    auth,
  });

async function build(source: Keypair, operation: xdr.Operation) {
  const account = await server.getAccount(source.publicKey());
  return new TransactionBuilder(account, { fee: "100000", networkPassphrase: config.passphrase })
    .addOperation(operation)
    .setTimeout(60)
    .build();
}

/** Read-only call. */
export async function view<T>(source: Keypair, call: Call): Promise<T> {
  const sim = await server.simulateTransaction(await build(source, invoke(call)));
  if (rpc.Api.isSimulationError(sim)) throw new Rejected(explain(sim));
  return scValToNative(sim.result!.retval) as T;
}

/**
 * What the treasury published about its bridge transfer number `sequence`, looked for from `startLedger` on.
 * `forgotten` when it is not there and the RPC no longer has all of those ledgers.
 */
export async function bridged(
  treasury: string, sequence: number, startLedger: number,
): Promise<{ terms?: string; hash?: string; forgotten?: boolean }> {
  const { oldestLedger, latestLedger } = await server.getHealth();
  // An RPC reads at most 10,000 ledgers per question.
  for (let from = Math.max(startLedger, oldestLedger); from <= latestLedger; from += 10_000) {
    const { events } = await server.getEvents({
      startLedger: from,
      filters: [{ type: "contract", contractIds: [treasury], topics: [[xdr.ScVal.scvSymbol("bridged").toXdr("base64"), "**"]] }],
    });
    for (const { topic: [, domain, recipient], value, txHash } of events) {
      const landed = scValToNative(value);
      if (Number(landed.sequence) === sequence)
        return { terms: terms({ ...landed, domain: scValToNative(domain), recipient: scValToNative(recipient) }), hash: txHash };
    }
  }
  return { forgotten: startLedger < oldestLedger };
}

/**
 * The transaction in which the network took the signature `auth` for a USDC call by `account`, from `startLedger` to
 * `endLedger`, when it expired. False if there is none. Undefined: this RPC no longer goes back that far. Throws when
 * it can't tell yet. Looks for the signature itself, because the transaction we know of may not be the one that used it.
 */
export async function usedIn(usdc: string, account: string, auth: string, startLedger: number, endLedger: number) {
  if ((await server.getHealth()).oldestLedger > startLedger) return undefined;
  const limit = 10_000;
  const filters: rpc.Api.EventFilter[] = [{ type: "contract", contractIds: [usdc], topics: [["*", new Address(account).toScVal().toXdr("base64"), "**"]] }];
  let page = await server.getEvents({ startLedger, endLedger: endLedger + 1, limit, filters });
  const wait = new Rejected("Stellar's server can't tell yet how the last try ended. Nothing was sent now. Try again in a minute.");
  if (page.latestLedger <= endLedger) throw wait;
  const hashes = new Set<string>();
  for (;;) {
    for (const { ledger, value, txHash } of page.events) {
      const paid = scValToNative(value);
      // Anyone can send nothing in anyone's name, as often as they pay for it. That must not hold up the owner.
      if (ledger <= endLedger && String(paid.amount ?? paid) !== "0") hashes.add(txHash);
    }
    if (page.events.length < limit || page.events.at(-1)!.ledger > endLedger) break;
    page = await server.getEvents({ cursor: page.cursor, limit, filters });
  }
  for (const hash of hashes) {
    const tx = await server.getTransaction(hash);
    if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw wait;
    if (took(tx, auth)) return hash;
  }
  return false;
}
/**
 * Whether this transaction used up the signature `auth`. The network writes down every nonce it takes. The bytes of the
 * signature say less: without any key, others can send it in another form, or send its bytes and not use it.
 */
export function took({ resultMetaXdr: record }: Pick<rpc.Api.GetSuccessfulTransactionResponse, "resultMetaXdr">, auth: string) {
  const { credentials } = xdr.SorobanAuthorizationEntry.fromXdr(auth, "base64");
  // "No" can lead to a second payment, so never say it about something that can't be read.
  if (record.type !== "v4" || credentials.type !== "sorobanCredentialsAddressV2") throw new Error("this record of a transaction can't be read");
  const { address, nonce } = credentials.addressV2;
  return record.v4.operations.some(({ changes }) => changes.some((change) => {
    const data = change.type === "ledgerEntryCreated" && change.created.data;
    return data && data.type === "contractData" && data.contractData.key.type === "scvLedgerKeyNonce"
      && data.contractData.key.nonceKey.nonce === nonce && String(Address.fromScAddress(data.contractData.contract)) === String(Address.fromScAddress(address));
  }));
}

/** Whether the transaction `hash` went through and used the signature `auth`. */
export async function carried(hash: string, auth: string) {
  const tx = await server.getTransaction(hash);
  return tx.status === rpc.Api.GetTransactionStatus.SUCCESS && took(tx, auth);
}

/** A transaction that someone else will send and pay for. Its signatures are checked here, by simulating it. */
export async function forOthers(call: Call, auth: xdr.SorobanAuthorizationEntry[]): Promise<string> {
  const tx = new TransactionBuilder(new Account(NULL_ACCOUNT, "0"), { fee: "100", networkPassphrase: config.passphrase })
    .addOperation(invoke(call, auth)).setTimeout(300).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Rejected(explain(sim));
  return rpc.assembleTransaction(tx, sim).build().toXdr();
}

let queue: Promise<unknown> = Promise.resolve();

/** Sends one operation. Runs one at a time so sequence numbers never clash. */
export function send(
  source: Keypair,
  operation: xdr.Operation,
  beforeSend?: (hash: string) => void,
): Promise<{ hash: string; value: any }> {
  const job = queue.then(async () => {
    const tx = await build(source, operation);
    // With signed auth attached this also runs __check_auth, so bad signatures stop here.
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Rejected(explain(sim));
    const ready = rpc.assembleTransaction(tx, sim).build();
    ready.sign(source);
    const id = Buffer.from(ready.hash()).toString("hex");
    beforeSend?.(id);
    const sent = await server.sendTransaction(ready);
    if (sent.status !== "PENDING") throw new Error(`transaction not accepted: ${sent.status}`);
    const done = await server.pollTransaction(id, { attempts: 60 });
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`transaction ${id} ${done.status}`);
    return { hash: id, value: done.returnValue ? scValToNative(done.returnValue) : undefined };
  });
  queue = job.catch(() => {});
  return job;
}

export const submit = (
  source: Keypair,
  call: Call,
  auth: xdr.SorobanAuthorizationEntry[] = [],
  beforeSend?: (hash: string) => void,
) => send(source, invoke(call, auth), beforeSend);

/** Simulates with real signatures attached and returns why it was refused, or null. */
export async function refusal(source: Keypair, call: Call, auth: xdr.SorobanAuthorizationEntry[]) {
  const sim = await server.simulateTransaction(await build(source, invoke(call, auth)));
  return rpc.Api.isSimulationError(sim) ? explain(sim) : null;
}

export async function deploy(source: Keypair, wasm: Uint8Array, args: xdr.ScVal[]): Promise<string> {
  await send(source, Operation.uploadContractWasm({ wasm }));
  const { value } = await send(
    source,
    Operation.createCustomContract({
      address: new Address(source.publicKey()),
      wasmHash: hash(wasm),
      constructorArgs: args,
      salt: crypto.getRandomValues(new Uint8Array(32)),
    }),
  );
  return value;
}

/** Local test USDC: a classic asset wrapped as a contract, like the real one. */
export async function issueTestUsdc(issuer: Keypair): Promise<string> {
  const asset = new Asset("USDC", issuer.publicKey());
  await send(issuer, Operation.createStellarAssetContract({ asset }));
  return asset.contractId(config.passphrase);
}

export async function fund(address: string) {
  const res = await fetch(`${config.friendbot}?addr=${address}`);
  if (!res.ok) throw new Error(`friendbot returned ${res.status}`);
}
