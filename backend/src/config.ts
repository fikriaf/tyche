import { Networks } from "@stellar/stellar-sdk";
import { USDC, type Policy } from "./treasury.ts";

const env = process.env;
const usdc = (name: string, fallback: number) => {
  const value = Number(env[name] ?? fallback);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a positive number`);
  return BigInt(Math.round(value * 1_000_000)) * 10n;
};

export const network = env.STELLAR_NETWORK ?? "local";
if (network !== "local" && network !== "testnet") throw new Error("STELLAR_NETWORK must be local or testnet");
const local = network === "local";
// The default below is everyone's burn address, so real money must not go there.
if (!local && !env.BASE_WALLET) throw new Error("Set BASE_WALLET to your wallet on Base Sepolia");

export const config = {
  local,
  network,
  rpcUrl: local ? "http://localhost:8000/rpc" : "https://soroban-testnet.stellar.org",
  passphrase: local ? Networks.STANDALONE : Networks.TESTNET,
  friendbot: local ? "http://localhost:8000/friendbot" : "https://friendbot.stellar.org",
  host: env.HOST ?? "127.0.0.1",
  port: Number(env.PORT ?? 4000),
  /** The wallet on Base that the agent keeps topped up. */
  baseWallet: env.BASE_WALLET || "0x000000000000000000000000000000000000dEaD",
  floor: usdc("AGENT_FLOOR", 50),
  target: usdc("AGENT_TARGET", 100),
  everyMs: Number(env.AGENT_INTERVAL_MS ?? 5_000),
  ai: { key: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL || "deepseek/deepseek-v4.1-flash-1214" },
  // Circle's testnet contracts, from developers.stellar.org/docs/tokens/cross-chain-transfers
  circle: {
    usdc: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    messenger: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
    /** On the local network the server fills this in when it starts its own attesters. */
    iris: local ? "" : "https://iris-api-sandbox.circle.com",
    /** The local one is a private copy of Base Sepolia, with the same contracts at the same addresses. */
    baseRpc: local ? "http://localhost:8545" : "https://sepolia.base.org",
    baseUsdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    /** Circle's MessageTransmitterV2 on Base Sepolia. */
    baseTransmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
  },
  /** Starting limits. The owner can change them later. */
  policy: { per_transfer: 100n * USDC, per_day: 250n * USDC, max_exposure: 400n * USDC, max_fee: USDC } as Policy,
};
