// The other side of the bridge: the Base wallet's balance, fees and arrivals.
import { nativeToScVal, type Keypair } from "@stellar/stellar-sdk";
import { view } from "./chain.ts";
import { config } from "./config.ts";
import { BASE_DOMAIN, bytes, evmToBytes32 } from "./treasury.ts";

export interface Remote {
  balance(): Promise<bigint>;
  fee(amount: bigint): Promise<bigint>;
  arrived(burnHash: string): Promise<boolean>;
}

/** Localnet: the mock bridge contract also plays the part of Base. */
export const mockRemote = (source: Keypair, messenger: string): Remote => ({
  balance: () =>
    view(source, {
      contract: messenger,
      fn: "minted",
      args: [nativeToScVal(BASE_DOMAIN, { type: "u32" }), bytes(evmToBytes32(config.baseWallet))],
    }),
  fee: async () => 200_000n,
  arrived: async () => true,
});

const json = async (url: string, init?: RequestInit) => {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} returned ${res.status}`);
  return res.json();
};

/** Circle's API works out what to charge. Stellar USDC has one more decimal. */
export function feeFromQuote(quotes: any[], amount: bigint): bigint {
  const quote = quotes.find((q) => q.finalityThreshold === 2000);
  const forward = quote?.forwardFee?.med ?? quote?.forwardFee?.medium;
  if (forward === undefined) throw new Error("Circle returned no standard fee quote");
  return (amount * BigInt(Math.ceil(quote.minimumFee * 100))) / 1_000_000n + BigInt(forward) * 10n;
}

/** Testnet: Base Sepolia and Circle's sandbox. */
export const circleRemote: Remote = {
  async balance() {
    const data = "0x70a08231" + config.baseWallet.slice(2).padStart(64, "0"); // balanceOf(address)
    const { result, error } = await json(config.circle.baseRpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: config.circle.baseUsdc, data }, "latest"],
      }),
    });
    if (error || !/^0x[0-9a-f]+$/i.test(result)) throw new Error("Base Sepolia did not return a balance");
    return BigInt(result) * 10n;
  },
  async fee(amount) {
    return feeFromQuote(await json(`${config.circle.iris}/v2/burn/USDC/fees/27/${BASE_DOMAIN}?forward=true`), amount);
  },
  async arrived(burnHash) {
    const res = await fetch(`${config.circle.iris}/v2/messages/27?transactionHash=${burnHash}`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) return false; // not indexed yet
    if (!res.ok) throw new Error(`Circle returned ${res.status}`);
    return Boolean((await res.json()).messages?.[0]?.forwardTxHash);
  },
};
