# Product

## Summary

The treasury helps teams that keep USDC on Stellar pay for things on other chains, by letting an agent top up small wallets there while the rest stays behind post-quantum keys.

## Problem and user

- **User:** a team that holds USDC on Stellar for years and has regular costs on Base, Ethereum or another chain.
- **Problem today:** somebody has to move the money by hand, or a bot gets a key that can take all of it. Either way an ordinary Stellar account is guarded by an Ed25519 key, which a large enough quantum computer could forge.
- **Why now:** Stellar contracts can check ML-DSA signatures on mainnet since [late November 2026](https://stellar.org/quantum-readiness). NIST published its [final transition report](https://csrc.nist.gov/pubs/ir/8547/final) in October 2026. According to [this summary](https://www.encryptionconsulting.com/nist-ir-8547-final-pqc-transition/), it deprecates ECDSA and EdDSA after 2030 and disallows them after 2035.
- **Evidence that they would use this:** none from users yet. We have not interviewed any team or run a pilot. The dates above show that the change is coming, not that this product is wanted.

## Why it is new on Stellar

Neither half is new. Going by their READMEs on 2026-12-23:

| Project | What it has | What differs here |
|---|---|---|
| [Quasar](https://github.com/gifarz/quasar) | A treasury with an ML-DSA root key and spending limits for agents | The daily keys that its README describes are passkeys and Ed25519, and payments stay on Stellar. Here the agent signs with ML-DSA too, and the money goes to another chain |
| [AegisQ](https://github.com/murat48/AegisQ) | An ML-DSA account with limits, a scam list and approvals | It protects payments that a person makes. There is no bridge |
| [Bellwether](https://github.com/UranusLin/bellwether) | An ML-DSA signer for existing OpenZeppelin accounts | It is a building block, not a treasury |
| [Wallets and accounts that Stellar lists](https://developers.stellar.org/docs/build/quantum-readiness/ecosystem) | ML-DSA keys for people's wallets, and frameworks to build on | They are for general use. This is one job: a treasury that feeds a wallet elsewhere |
| [Fisc](https://github.com/Ultraviolet01/Fisc) | An AI treasury agent that pays listed bills, and transfers over CCTP | Its agent does not start the cross-chain transfers, and its README does not mention post-quantum keys |
| [Orrery](https://github.com/astrorehan/orrery) | A treasury on several chains that anyone may rebalance over CCTP | Its README does not mention post-quantum keys |

What we have not seen elsewhere is the combination, and one rule that follows from it. Money that leaves for another chain is no longer quantum-safe, so the contract limits **how much may be outside at once** (`max_exposure`), next to the limits per transfer and per day. The dashboard shows both sides of that line.

## Scope

| Must work for the demo | Later | Not doing |
|---|---|---|
| Treasury contract with ML-DSA keys and limits | Bringing money back from other chains | LayerZero and Axelar |
| Agent that tops up one wallet per chain over Circle's CCTP | Several accounts per server, email alerts | An upgrade function in the contract |
| Dashboard, and a signer app for the owner's key | A button that changes the owner's key | Hosting it for others: a server has one account and one treasury |
| A purse from which the agent pays for web services over x402 | Paying over x402 on testnet and mainnet | |
| Freeze by the owner, and by the agent after a theft | A professional audit, then mainnet | Letting the AI model choose an address |

## Demo flow

[How to run](../README.md#how-to-run) starts it with one command.

1. Sign up with the code from the server's log and create the treasury. On the local network it starts with 1,000 test USDC.
2. Approve the wallets on Base and Ethereum. The agent sends its first transfers within seconds.
3. Spend 40 USDC on Base, twice. The wallet falls under its floor and the agent fills it up again.
4. Run `SETUP_CODE=<code> node scripts/e2e-local.ts` against a fresh demo. It attacks the two contracts seven times with the agent's real key, and they refuse each time.

## Status

Tracked in the [root README](../README.md#status), where judges will look. Keep it honest: they treat unverifiable claims as not done.
