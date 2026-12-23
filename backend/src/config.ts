import { Networks } from "@stellar/stellar-sdk";
import { CHAINS, type Chain } from "./chains.ts";
import { tokenAccount } from "./solana.ts";
import { USDC, showAddress, toBytes32, toUnits, type Policy, type PurseLimits } from "./treasury.ts";

const env = process.env;
/** The first setting that is there. */
const usdc = (fallback: string, ...names: string[]) => {
  const name = names.find((n) => env[n]);
  try {
    return toUnits(name ? env[name]! : fallback);
  } catch (error) {
    throw new Error(`${name}: ${(error as Error).message}`);
  }
};
const numberAtLeast = (name: string, fallback: number, min: number) => {
  const value = Number(env[name] ?? fallback);
  if (!Number.isFinite(value) || value < min) throw new Error(`${name} must be a number of at least ${min}`);
  return value;
};
const integerAtLeast = (name: string, fallback: number, min: number) => {
  const value = numberAtLeast(name, fallback, min);
  if (!Number.isSafeInteger(value)) throw new Error(`${name} must be a whole number`);
  return value;
};

export const network = env.STELLAR_NETWORK || "local";
if (network !== "local" && network !== "testnet") throw new Error("STELLAR_NETWORK must be local or testnet");
const local = network === "local";
const stellar = env.LOCAL_STELLAR || "http://localhost:8000";

/** A wallet the agent keeps topped up. */
export interface Wallet {
  chain: Chain;
  address: string;
  /** Where its USDC is: the wallet itself, or on Solana its token account. */
  account: string;
  floor: bigint;
  target: bigint;
}
const setting = ({ name }: Chain, what: string) => `${name.toUpperCase()}_${what}`;
function read(chain: Chain, address: string): Wallet {
  try {
    address = showAddress(chain.domain, toBytes32(chain.domain, address));
  } catch (error) {
    throw new Error(`${setting(chain, "WALLET")}: ${(error as Error).message}`);
  }
  return {
    chain, address, account: chain.isSolana ? tokenAccount(address) : address,
    floor: usdc("50", setting(chain, "FLOOR"), "AGENT_FLOOR"), target: usdc("100", setting(chain, "TARGET"), "AGENT_TARGET"),
  };
}
const wallets = CHAINS.flatMap((chain) => env[setting(chain, "WALLET")] ? [read(chain, env[setting(chain, "WALLET")]!)] : []);
// The defaults below are everyone's burn address, so real money must not go there.
if (!local && !wallets.length) throw new Error("Set BASE_WALLET to your wallet on Base Sepolia, or a wallet on another chain (see .env.example)");
if (!wallets.length) wallets.push(...CHAINS.slice(0, 2).map((chain) => read(chain, "0x000000000000000000000000000000000000dEaD")));
/** The local network has private copies of these. */
const COPIES: Record<string, string> = { Base: "http://localhost:8545", Ethereum: "http://localhost:8546" };

const floor = usdc("AGENT_FLOOR", 50);
const target = usdc("AGENT_TARGET", 100);
if (target <= floor) throw new Error("AGENT_TARGET must be greater than AGENT_FLOOR");
const model = env.OPENROUTER_MODEL?.trim();
if (env.OPENROUTER_MODEL !== undefined && !model) throw new Error("OPENROUTER_MODEL must not be empty");

export const config = {
  local,
  network,
  rpcUrl: local ? `${stellar}/rpc` : "https://soroban-testnet.stellar.org",
  passphrase: local ? Networks.STANDALONE : Networks.TESTNET,
  friendbot: local ? "http://localhost:8000/friendbot" : "https://friendbot.stellar.org",
  host: env.HOST ?? "127.0.0.1",
  port: Number(env.PORT ?? 4000),
  /** The wallet on Base that the agent keeps topped up. */
  baseWallet: env.BASE_WALLET || "0x000000000000000000000000000000000000dEaD",
  floor,
  target,
  everyMs: numberAtLeast("AGENT_INTERVAL_MS", 5_000, 100),
  ai: {
    key: env.OPENROUTER_API_KEY || undefined,
    model: model || "deepseek/deepseek-v4.1-flash-1214",
    timeoutMs: numberAtLeast("AI_TIMEOUT_MS", 60_000, 1_000),
    maxRetries: integerAtLeast("AI_MAX_RETRIES", 1, 0),
    runLimit: integerAtLeast("AI_MAX_CALLS", 8, 1),
    maxTokens: integerAtLeast("AI_MAX_TOKENS", 4_000, 100),
  },
  friendbot: local ? `${stellar}/friendbot` : "https://friendbot.stellar.org",
  host: env.HOST || "127.0.0.1",
  port: Number(env.PORT || 4000),
  wallets,
  /** By chain number, for all chains: money can still be on its way to one that has no wallet any more. */
  rpc: Object.fromEntries(CHAINS.map((c) => [c.domain, env[setting(c, "RPC")] || (local ? COPIES[c.name] ?? "" : c.rpc)])) as Record<number, string>,
  everyMs: Number(env.AGENT_INTERVAL_MS || 5_000),
  ai: { key: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL || "deepseek/deepseek-v4.1-flash-1214" },
  // Circle's testnet contracts, from developers.stellar.org/docs/tokens/cross-chain-transfers
  circle: {
    usdc: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    messenger: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
    /** On the local network the server fills this in when it starts its own attesters. */
    iris: local ? "" : "https://iris-api-sandbox.circle.com",
  },
  /** Starting limits. The owner can change them later. */
  policy: { per_transfer: 100n * USDC, per_day: 250n * USDC, max_exposure: 400n * USDC, max_fee: USDC } as Policy,
  /** The same for the purse the agent pays from. */
  purse: { per_payment: USDC, per_day: 5n * USDC } as PurseLimits,
  x402: {
    /** How x402 calls the network. It has no name for a local one, so that one is ours. */
    network: `stellar:${network}` as const,
    /** What its packages are told instead, since they know no local network: testnet, at these addresses. */
    as: "stellar:testnet" as const,
    rpc: local ? { url: `${stellar}/rpc`, horizonUrl: stellar } : undefined,
  },
};
