// The other side of the bridge: the wallets' balances, fees and arrivals.
import { StrKey } from "@stellar/stellar-sdk";
import type { Chain } from "./chains.ts";
import { config, type Wallet } from "./config.ts";
import { holds, pda } from "./solana.ts";
import { fromHex, toHex } from "./treasury.ts";

/** One of the treasury's transfers: the transaction on Stellar, and the 32 bytes it sends to. */
export interface Burn {
  hash: string;
  recipient: string;
}
export interface There {
  /** Zero without a wallet. */
  balance: bigint;
  /** Why nothing can arrive in the wallet. */
  trouble?: string;
  minted: string[];
  /** Circle gave up. Someone has to finish these. */
  undelivered: string[];
}
export interface Remote {
  /**
   * The wallet's balance on `chain` and what became of the burns for that chain, all at one moment, so money is never
   * missing from both.
   */
  read(chain: Chain, wallet: Wallet | undefined, burns: Burn[], treasury: string): Promise<There>;
  /** What to offer Circle so that `amount` arrives. */
  fee(chain: Chain, amount: bigint): Promise<bigint>;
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
export function feeFromQuote(quotes: any, amount: bigint): bigint {
  const quote = Array.isArray(quotes) ? quotes.find((q) => q?.finalityThreshold === 2000) : undefined;
  const forward = quote?.forwardFee?.med ?? quote?.forwardFee?.medium;
  if (!/^\d+$/.test(forward) || !(typeof quote.minimumFee === "number" && quote.minimumFee >= 0 && quote.minimumFee < 10_000))
    throw new Error("Circle returned no standard fee quote");
  const delivery = BigInt(forward) * 10n, share = BigInt(Math.ceil(quote.minimumFee * 100)), rest = 1_000_000n - share;
  return delivery + (((amount + delivery) * share + rest * 10n - 1n) / (rest * 10n)) * 10n;
}

async function ask(chain: Chain, method: string, params: unknown[]): Promise<any> {
  const url = config.rpc[chain.domain];
  if (!url) throw new Error(`There is no local copy of ${chain.name}`);
  const { result, error } = await json(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (error || result == null) throw new Error(`${chain.name} did not answer ${method}`);
  return result;
}

/**
 * Circle's message for one burn, or undefined while it has not seen it. Others may have burned something in the same
 * transaction, also for another chain, because anyone can pass on what the agent signed. The layout is in Circle's
 * MessageV2.sol and BurnMessageV2.sol.
 */
async function messageOf(chain: Chain, { hash, recipient }: Burn, treasury: string) {
  const res = await reach(`${config.circle.iris}/v2/messages/27?transactionHash=${hash}`);
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`Circle returned ${res.status}`);
  return (await res.json()).messages?.find((m: any) => {
    const part = (from: number, to: number) => String(m.message).slice(2 + from * 2, 2 + to * 2).toLowerCase();
    return parseInt(part(4, 8), 16) === 27 && parseInt(part(8, 12), 16) === chain.domain
      && part(184, 216) === recipient && part(248, 280) === treasury;
  });
}
/** Bytes 12 to 44, once Circle has attested the message. Until then they are zero, which its contract counts as minted. */
const nonceOf = (m: any): string | undefined => {
  const nonce = /^0x[0-9a-f]{24}([0-9a-f]{64})/i.exec(m?.message ?? "")?.[1];
  return nonce && !/^0+$/.test(nonce) ? nonce : undefined;
};

type Seen = Pick<There, "balance" | "trouble"> & { used: boolean[] };

/** The newest block of each chain that any server told us of. One that is behind would show a balance from before a refill arrived. */
const newest = new Map<number, bigint>();

async function readEvm(chain: Chain, wallet: Wallet | undefined, nonces: (string | undefined)[]): Promise<Seen> {
  const number = async (method: string, params: unknown[]) => {
    const result = await ask(chain, method, params);
    if (!/^0x[0-9a-f]+$/i.test(result)) throw new Error(`${chain.name} did not answer ${method}`);
    return BigInt(result);
  };
  // One block for every question. A server that does not have it yet fails, and we ask again later.
  const latest = await number("eth_blockNumber", []);
  if (latest > (newest.get(chain.domain) ?? 0n)) newest.set(chain.domain, latest);
  const block = `0x${(newest.get(chain.domain)! - BigInt(config.local ? 0 : chain.depth)).toString(16)}`;
  const view = (to: string, data: string) => number("eth_call", [{ to, data }, block]);
  const [balance, ...used] = await Promise.all([
    // balanceOf(address)
    wallet ? view(chain.usdc, `0x70a08231${wallet.account.slice(2).padStart(64, "0")}`) : 0n,
    // usedNonces(bytes32) is 1 once it was minted.
    ...nonces.map((nonce) => (nonce ? view(chain.transmitter, `0xfeb61724${nonce}`) : 0n)),
  ]);
  return { balance: balance * 10n, used: used.map((x) => x === 1n) };
}

async function readSolana(chain: Chain, wallet: Wallet | undefined, nonces: (string | undefined)[]): Promise<Seen> {
  // Circle's program makes an account for every nonce it has used.
  const marks = nonces.filter((x) => x !== undefined).map((nonce) => pda(chain.transmitter, "used_nonce", fromHex(nonce)));
  const accounts = [...(wallet ? [wallet.account] : []), ...marks];
  if (!accounts.length) return { balance: 0n, used: nonces.map(() => false) };
  const { value, context } = await ask(chain, "getMultipleAccounts", [
    accounts, { encoding: "base64", commitment: "finalized", minContextSlot: Number(newest.get(chain.domain) ?? 0) },
  ]);
  newest.set(chain.domain, BigInt(context.slot));
  const balance = wallet && holds(value.shift(), wallet.address);
  return {
    balance: (balance ?? 0n) * 10n,
    used: nonces.map((nonce) => nonce !== undefined && value.shift() !== null),
    ...(wallet && balance === undefined && { trouble: "The Solana wallet has no open USDC token account. Create one first" }),
  };
}

/** On testnet the public chains and Circle's sandbox, on the local network local.ts. */
export const circleRemote: Remote = {
  async read(chain, wallet, burns, treasury) {
    const id = burns.length ? toHex(StrKey.decodeContract(treasury)) : "";
    const messages = await Promise.all(burns.map((burn) => messageOf(chain, burn, id)));
    const { used, ...now } = await (chain.isSolana ? readSolana : readEvm)(chain, wallet, messages.map(nonceOf));
    const which = (is: (i: number) => boolean) => burns.filter((_, i) => is(i)).map((b) => b.hash);
    return { ...now, minted: which((i) => used[i]), undelivered: which((i) => !used[i] && messages[i]?.forwardState === "FAILED") };
  },
  async fee(chain, amount) {
    return feeFromQuote(await json(`${config.circle.iris}/v2/burn/USDC/fees/27/${chain.domain}?forward=true`), amount);
  },
};
