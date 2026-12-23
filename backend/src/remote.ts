// The other side of the bridge: the Base wallet's balance, fees and arrivals.
import { StrKey } from "@stellar/stellar-sdk";
import { config } from "./config.ts";
import { BASE_DOMAIN, toHex } from "./treasury.ts";

export interface Remote {
  /**
   * The wallet's balance and what became of the treasury's burns, all at one moment, so
   * money is never missing from both. `undelivered` needs someone to finish it.
   */
  read(burns: string[], treasury: string): Promise<{ balance: bigint; minted: string[]; undelivered: string[] }>;
  /** What to offer Circle so that `amount` arrives. */
  fee(amount: bigint): Promise<bigint>;
}

/** On its own, fetch only says "fetch failed". */
const reach = (url: string, init?: RequestInit) =>
  fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }).catch((e) => {
    throw new Error(`${new URL(url).host} did not answer: ${e.cause?.code ?? e.message}`);
  });

const json = async (url: string, init?: RequestInit) => {
  const res = await reach(url, init);
  if (!res.ok) throw new Error(`${new URL(url).host} returned ${res.status}`);
  return res.json();
};

/**
 * What it costs to let `amount` arrive. Circle takes its share of everything that leaves, the fee too, and drops
 * the seventh decimal of Stellar USDC, so this rounds up to the sixth.
 */
export function feeFromQuote(quotes: any[], amount: bigint): bigint {
  const quote = quotes.find((q) => q.finalityThreshold === 2000);
  const forward = quote?.forwardFee?.med ?? quote?.forwardFee?.medium;
  if (forward === undefined) throw new Error("Circle returned no standard fee quote");
  const delivery = BigInt(forward) * 10n, share = BigInt(Math.ceil(quote.minimumFee * 100)), rest = 1_000_000n - share;
  return delivery + (((amount + delivery) * share + rest * 10n - 1n) / (rest * 10n)) * 10n;
}

async function base(method: string, params: unknown[]): Promise<bigint> {
  const { result, error } = await json(config.circle.baseRpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (error || !/^0x[0-9a-f]+$/i.test(result)) throw new Error(`Base did not answer ${method}`);
  return BigInt(result);
}

/**
 * Circle's message for the treasury's burn, or undefined while it has not seen it. Others may have burned something in
 * the same transaction, because anyone can pass on what the agent signed. The layout is in Circle's MessageV2.sol and
 * BurnMessageV2.sol: bytes 248 to 280 say whose money was burned.
 */
async function messageOf(burnHash: string, treasury: string) {
  const res = await reach(`${config.circle.iris}/v2/messages/27?transactionHash=${burnHash}`);
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`Circle returned ${res.status}`);
  return (await res.json()).messages?.find((m: any) => String(m.message).slice(2 + 248 * 2, 2 + 280 * 2).toLowerCase() === treasury);
}

/** The newest block any server told us of. One that is behind would show a balance from before a refill arrived. */
let newest = 0n;

/** On testnet Base Sepolia and Circle's sandbox, on the local network local.ts. */
export const circleRemote: Remote = {
  async read(burns, treasury) {
    const id = burns.length ? toHex(StrKey.decodeContract(treasury)) : "";
    const messages = await Promise.all(burns.map((hash) => messageOf(hash, id)));
    // One block for every question. A server that does not have it yet fails, and we ask again later.
    const latest = await base("eth_blockNumber", []);
    if (latest > newest) newest = latest;
    const block = `0x${newest.toString(16)}`;
    const ask = (to: string, data: string) => base("eth_call", [{ to, data }, block]);
    const used = await Promise.all(messages.map(async (m) => {
      // Bytes 12 to 44 of an attested message are its nonce. usedNonces(bytes32) is 1 once it was minted.
      // It is zero until Circle attests the message, and Circle's contract counts zero as minted.
      const nonce = /^0x[0-9a-f]{24}([0-9a-f]{64})/i.exec(m?.message ?? "")?.[1];
      return nonce !== undefined && !/^0+$/.test(nonce) && (await ask(config.circle.baseTransmitter, `0xfeb61724${nonce}`)) === 1n;
    }));
    return {
      // balanceOf(address)
      balance: (await ask(config.circle.baseUsdc, `0x70a08231${config.baseWallet.slice(2).padStart(64, "0")}`)) * 10n,
      minted: burns.filter((_, i) => used[i]),
      undelivered: burns.filter((_, i) => !used[i] && messages[i]?.forwardState === "FAILED"),
    };
  },
  async fee(amount) {
    return feeFromQuote(await json(`${config.circle.iris}/v2/burn/USDC/fees/27/${BASE_DOMAIN}?forward=true`), amount);
  },
};
