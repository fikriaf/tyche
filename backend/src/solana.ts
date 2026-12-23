// The little of Solana that the agent needs: where a wallet's USDC is, and whether a transfer arrived.
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { CHAINS } from "./chains.ts";
import { fromBase58, toBase58 } from "./treasury.ts";

export const TOKENS = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_ACCOUNTS = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const { usdc } = CHAINS.find((c) => c.isSolana)!;

const isKey = (point: Uint8Array) => {
  try {
    ed25519.Point.fromBytes(point);
    return true;
  } catch {
    return false;
  }
};

/** An account a program owns, by its names. Solana takes the first number from 255 down that makes no public key. */
export function pda(program: string, ...seeds: (string | Uint8Array)[]): string {
  const parts = seeds.map((s) => (typeof s === "string" ? new TextEncoder().encode(s) : s));
  for (let bump = 255; bump >= 0; bump--) {
    const hash = sha256.create();
    for (const part of [...parts, Uint8Array.of(bump), fromBase58(program), new TextEncoder().encode("ProgramDerivedAddress")]) hash.update(part);
    const address = hash.digest();
    if (!isKey(address)) return toBase58(address);
  }
  throw new Error("no such account");
}

/** On Solana USDC goes to a token account that belongs to the wallet, not to the wallet itself. */
export const tokenAccount = (wallet: string) =>
  pda(TOKEN_ACCOUNTS, fromBase58(wallet), fromBase58(TOKENS), fromBase58(usdc));

/** What a token account holds, in USDC's 6 decimals. Undefined when Circle could not deliver to it. */
export function holds(account: { data: [string, string]; owner: string } | null, wallet: string): bigint | undefined {
  if (account?.owner !== TOKENS) return undefined;
  // The token program's own layout: mint, owner, amount, and at byte 108 the state (1: open, 2: frozen).
  const data = Buffer.from(account.data[0], "base64");
  if (toBase58(data.subarray(0, 32)) !== usdc || toBase58(data.subarray(32, 64)) !== wallet || data[108] !== 1) return undefined;
  return data.readBigUInt64LE(64);
}
