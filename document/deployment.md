# Deployment

## Contract to testnet

The server deploys the treasury itself, because the constructor needs the owner's and the agent's key hashes. It uses Circle's testnet USDC and bridge, whose addresses are in `backend/src/config.ts`.

1. Build the contract:

```bash
(cd smart-contract && stellar contract build)
```

2. In `.env.local`, set `STELLAR_NETWORK=testnet` and `BASE_WALLET` to your own wallet on Base Sepolia, or a wallet on [another chain](../README.md#chains).

3. Install the packages and start the server:

```bash
npm ci && npm start
```

4. Open <http://127.0.0.1:4000>, sign up with the code that the server printed and create the treasury, best with the [signer app](../README.md#the-signer-app). The server gets free test XLM for the fees.

5. Give the treasury 20 test USDC:

```bash
scripts/testnet-usdc.sh <treasury address>
```

6. Approve the wallet. The agent then needs to reach Circle's fee API.

`node scripts/e2e-testnet.ts --new` does all of this without the page, on port 4100 and with keys of its own.

Testnet is reset from time to time, which wipes accounts and contracts. Check that the deployment still exists before submitting.

## Mainnet

Not supported. `STELLAR_NETWORK` accepts only `local` and `testnet`, and the contract has had no professional audit.

## On-chain proof for judges

Contract IDs and transaction hashes are in the [root README](../README.md#on-stellar). To check that testnet runs this code, build the contract and compare the hash it prints with the one there.

## Frontend and backend

- **Hosting:** none. The app has one account, speaks plain http and holds the agent's key, so it is made to run on your own computer. `compose.yaml` opens its port only on `127.0.0.1`.
- **Live URL:** none. [How to run](../README.md#how-to-run) needs one command.

## Before submitting

- [ ] A fresh clone runs using only the README steps
- [ ] Contract ID and transaction hashes in the README resolve on the network
- [ ] No secrets in the repo or its git history
- [ ] Root README covers purpose, audience, how to run, and what is mocked
