// Talks to Stellar. The sponsor is an ordinary Ed25519 account that only pays
// fees: it cannot move treasury money.
import {
  Address, Asset, Keypair, Operation, TransactionBuilder, hash, humanizeEvents, rpc, scValToNative, xdr,
} from "@stellar/stellar-sdk";
import { config } from "./config.ts";
import { invokeArgs, type Call } from "./treasury.ts";

export const server = new rpc.Server(config.rpcUrl, { allowHttp: config.local });

export class Rejected extends Error {}

/** Error names by contract, because every contract numbers its errors from 1. */
export const errorNames = new Map<string, string[]>();

/** The root cause of a failed simulation: its first error event. */
export function explain(sim: Pick<rpc.Api.SimulateTransactionErrorResponse, "error" | "events">): string {
  for (const { contractId, topics, data } of humanizeEvents(sim.events ?? [])) {
    if (topics[0] !== "error") continue;
    const error = topics[1] as { type: string; code: number; value?: string };
    const name = error.type === "contract" && errorNames.get(contractId ?? "")?.[error.code - 1];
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
