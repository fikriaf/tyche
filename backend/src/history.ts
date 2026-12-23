// USDC that went in or out of the treasury, from the events the chain itself keeps.
import { Address, scValToNative, xdr, type rpc } from "@stellar/stellar-sdk";
import { server } from "./chain.ts";

export interface Movement {
  id: string;
  hash: string;
  at: number;
  amount: string;
  out: boolean;
  /** The address on the other side. Null when USDC was created or destroyed instead. */
  other: string | null;
}
export interface History {
  cursor: string;
  /** Nothing is known about the time before this. */
  since: number;
  list: Movement[];
}

type Event = Pick<rpc.Api.EventResponse, "id" | "txHash" | "ledgerClosedAt" | "topic" | "value">;

export function movement(event: Event, treasury: string): Movement | null {
  const [kind, first, second] = event.topic.map((topic) => scValToNative(topic));
  const from = kind === "mint" ? null : first;
  const to = kind === "mint" ? first : kind === "transfer" ? second : null;
  if (from === to) return null; // the treasury paid itself
  const value = scValToNative(event.value), amount = String(value.amount ?? value); // a map when the payment has a memo
  if (amount === "0") return null; // anyone can send nothing in anyone's name
  const out = from === treasury;
  return {
    id: event.id,
    hash: event.txHash,
    at: Date.parse(event.ledgerClosedAt),
    amount,
    out,
    other: out ? to : from,
  };
}

const symbol = (name: string) => xdr.ScVal.scvSymbol(name).toXdr("base64");
const ledgerOf = (cursor: string) => Number(BigInt(cursor.split("-")[0]) >> 32n);

/** Reads on from where `known` stopped. The network forgets events after about a week, so the caller keeps them. */
export async function readHistory(known: History | undefined, usdc: string, treasury: string): Promise<History> {
  const { oldestLedger } = await server.getHealth();
  // The oldest ledgers go away while this reads, except on a new network, which still has its first ones.
  const start = oldestLedger > 60 ? oldestLedger + 60 : oldestLedger;
  // Behind by more than a week: there is a gap, so what came before it no longer adds up.
  const last = known && ledgerOf(known.cursor) >= start ? known : undefined;
  const own = new Address(treasury).toScVal().toXdr("base64");
  const filters: rpc.Api.EventFilter[] = [{
    type: "contract",
    contractIds: [usdc],
    topics: [
      [symbol("transfer"), own, "*", "*"], [symbol("transfer"), "*", own, "*"],
      [symbol("mint"), own, "*"], [symbol("burn"), own, "*"],
    ],
  }];
  let cursor = last?.cursor;
  let since = last?.since;
  const fresh: Movement[] = [];
  // One answer covers at most 10,000 ledgers, about 14 hours.
  for (let page = 0; page < 60; page++) {
    const answer = await server.getEvents(cursor ? { cursor, filters, limit: 1_000 } : { startLedger: start, filters, limit: 1_000 });
    for (const event of answer.events) {
      const found = movement(event, treasury);
      if (found) fresh.push(found);
    }
    cursor = answer.cursor;
    since ??= Number(answer.oldestLedgerCloseTime) * 1_000;
    if (answer.events.length < 1_000 && ledgerOf(cursor) >= answer.latestLedger - 1) break;
  }
  const list = [...(last?.list ?? []), ...fresh];
  const kept = list.slice(-1_000);
  return {
    cursor: cursor!,
    since: kept.length < list.length ? kept[0].at : since!,
    list: kept,
  };
}
