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

/** A whole number. Node takes a wait that is too long for none at all, so there is a most, too. */
const whole = (name: string, fallback: number, least: number, most: number) => {
  const value = Number(env[name]?.trim() || fallback);
  if (!Number.isInteger(value) || value < least || value > most) throw new Error(`${name} must be a whole number from ${least} to ${most}`);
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
  const floor = usdc("50", setting(chain, "FLOOR"), "AGENT_FLOOR"), target = usdc("100", setting(chain, "TARGET"), "AGENT_TARGET");
  if (target <= floor) throw new Error(`${setting(chain, "TARGET")} or AGENT_TARGET must be more than the floor of ${chain.name}`);
  return { chain, address, account: chain.isSolana ? tokenAccount(address) : address, floor, target };
}
const wallets = CHAINS.flatMap((chain) => env[setting(chain, "WALLET")] ? [read(chain, env[setting(chain, "WALLET")]!)] : []);
// The defaults below are everyone's burn address, so real money must not go there.
if (!local && !wallets.length) throw new Error("Set BASE_WALLET to your wallet on Base Sepolia, or a wallet on another chain (see .env.example)");
if (!wallets.length) wallets.push(...CHAINS.slice(0, 2).map((chain) => read(chain, "0x000000000000000000000000000000000000dEaD")));
/** The local network has private copies of these. */
const COPIES: Record<string, string> = { Base: "http://localhost:8545", Ethereum: "http://localhost:8546" };

const domain = env.DOMAIN?.trim().toLowerCase() || undefined;
if (domain && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) throw new Error("DOMAIN must be a name such as treasury.example.com, without https:// or a port");

const auth = env.SUPABASE_AUTH_URL?.trim().replace(/\/+$/, ""), key = env.SUPABASE_SERVICE_KEY?.trim();
if (!auth !== !key) throw new Error("Set both SUPABASE_AUTH_URL and SUPABASE_SERVICE_KEY, or neither");
if (auth && !/^https?:\/\/[^\s?#@]+$/.test(auth)) throw new Error("SUPABASE_AUTH_URL must be an address such as http://supabase-auth:9999");

export const config = {
  local,
  network,
  rpcUrl: local ? `${stellar}/rpc` : "https://soroban-testnet.stellar.org",
  passphrase: local ? Networks.STANDALONE : Networks.TESTNET,
  friendbot: local ? `${stellar}/friendbot` : "https://friendbot.stellar.org",
  host: env.HOST || "127.0.0.1",
  /** The name in the https address, when a proxy in front speaks https. Then it also tells who asks. */
  domain,
  /** Supabase Auth, which keeps the people who share this server. Without it there is one account, in a file. */
  team: auth && key ? { url: auth, key } : undefined,
  port: Number(env.PORT || 4000),
  wallets,
  /** By chain number, for all chains: money can still be on its way to one that has no wallet any more. */
  rpc: Object.fromEntries(CHAINS.map((c) => [c.domain, env[setting(c, "RPC")] || (local ? COPIES[c.name] ?? "" : c.rpc)])) as Record<number, string>,
  everyMs: whole("AGENT_INTERVAL_MS", 5_000, 100, 3_600_000),
  ai: {
    key: env.OPENROUTER_API_KEY,
    model: env.OPENROUTER_MODEL?.trim() || "deepseek/deepseek-v4.1-flash-1214",
    timeoutMs: whole("AI_TIMEOUT_MS", 60_000, 1_000, 600_000),
    maxRetries: whole("AI_MAX_RETRIES", 1, 0, 5),
    maxCalls: whole("AI_MAX_CALLS", 8, 1, 50),
    maxTokens: whole("AI_MAX_TOKENS", 4_000, 100, 100_000),
  },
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
