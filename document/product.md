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

Before the audience comes, on a machine with internet and without an AI key, so that the fixed rule picks the amounts:

1. Start the demo, sign up with the code from the server's log and create the treasury. It starts with 1,000 test USDC. Creating it took a minute on a busy laptop.
2. In **Rules**, set **Outside at once** to 100 and save. This is only for the demo: it makes the agent stop early.

Live. The steps themselves take about a minute, so there is time to talk. The menu says "Local network, test money" the whole time. The times are from a rehearsal on December 24, 2026:

1. **The agent refills.** Approve the wallet on Base. The agent sends 100 USDC by itself, and 14 seconds later 99.98 are there: Circle's fee is 0.02 on the local network. **Outside Stellar** shows 100 of 100.
2. **The limit stops it.** Press **Spend 40 USDC on Base** twice, and wait for the balance in between. Base falls to 19.98, and within 5 seconds the agent says that the wallet is low and which limit stops it. It sends nothing more.
3. **Only the owner can let it go on.** Press **Review it**. The page shows what left the wallet, the room for refills before and after, and the total the owner signs. Press **Record**. Exactly one new transfer of 80.02 USDC arrives within 10 seconds, and **Outside Stellar** is at 100 again.

To show the attacks, use a second, fresh demo, never the prepared one. Run `SETUP_CODE=<code> node scripts/e2e-local.ts`. It attacks the two contracts seven times with the agent's real key, and they refuse each time.

## Status

Tracked in the [root README](../README.md#status), where judges will look. Keep it honest: they treat unverifiable claims as not done.
