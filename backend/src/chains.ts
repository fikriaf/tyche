// The chains the agent can send to. This table is the only place that knows them, and signer/src/signing.rs has their
// numbers and names too. Domains and addresses are from Circle's GitHub (circle-cctp-crosschain-transfer), checked
// against each chain. All have received testnet transfers from Stellar with the treasury's own forwarding hook.
export interface Chain {
  /** Circle's number for the chain, the same on testnet and mainnet. */
  domain: number;
  /** In capitals it also names the chain's settings, such as BASE_WALLET. */
  name: string;
  /** The testnet's public RPC. */
  rpc: string;
  usdc: string;
  /** Circle's MessageTransmitterV2 and TokenMessengerV2. */
  transmitter: string;
  messenger: string;
  /** The explorer's page of an address on the testnet. */
  explorer: (address: string) => string;
  /** How many of its newest blocks the chain may still replace, by our own estimate. They are not read yet. */
  depth: number;
  isSolana?: true;
}

const evm = (domain: number, name: string, rpc: string, usdc: string, explorer: string, depth = 0): Chain => ({
  domain, name, rpc, usdc, depth, explorer: (address) => `${explorer}/address/${address}`,
  // Circle uses the same addresses on all of its EVM testnets.
  transmitter: "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275",
  messenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
});

export const CHAINS: Chain[] = [
  evm(6, "Base", "https://sepolia.base.org", "0x036CbD53842c5426634e7929541eC2318f3dCF7e", "https://sepolia.basescan.org"),
  evm(0, "Ethereum", "https://ethereum-sepolia-rpc.publicnode.com", "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", "https://sepolia.etherscan.io", 5),
  evm(1, "Avalanche", "https://api.avax-test.network/ext/bc/C/rpc", "0x5425890298aed601595a70AB815c96711a31Bc65", "https://testnet.snowtrace.io"),
  evm(2, "Optimism", "https://sepolia.optimism.io", "0x5fd84259d66Cd46123540766Be93DFE6D43130D7", "https://sepolia-optimism.etherscan.io"),
  evm(3, "Arbitrum", "https://sepolia-rollup.arbitrum.io/rpc", "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d", "https://sepolia.arbiscan.io"),
  evm(7, "Polygon", "https://polygon-amoy-bor-rpc.publicnode.com", "0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582", "https://amoy.polygonscan.com", 10),
  evm(26, "Arc", "https://rpc.testnet.arc.io", "0x3600000000000000000000000000000000000000", "https://explorer.testnet.arc.io"),
  {
    domain: 5, name: "Solana", rpc: "https://api.devnet.solana.com", usdc: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
    transmitter: "CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC", messenger: "CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe",
    explorer: (address) => `https://explorer.solana.com/address/${address}?cluster=devnet`, depth: 0, isSolana: true,
  },
];

export function chainOf(domain: number): Chain {
  const chain = CHAINS.find((c) => c.domain === domain);
  if (!chain) throw new Error(`This app does not know chain number ${domain}.`);
  return chain;
}
