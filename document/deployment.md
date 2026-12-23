# Deployment

## Contract to testnet

Run from `smart-contract/`. Replace `deployer` and `CONTRACT_NAME` with your own names.

1. Create and fund a testnet identity, stored in the OS credential store:

```bash
stellar keys generate deployer --network testnet --fund --secure-store
```

2. Build:

```bash
stellar contract build
```

3. Deploy:

```bash
stellar contract deploy \
  --wasm target/wasm32v1-none/release/CONTRACT_NAME.wasm \
  --source-account deployer \
  --network testnet \
  --alias CONTRACT_NAME
```

4. Put the returned ID in `CONTRACT_ID` in `.env.local`, and record it in the [root README](../README.md#on-stellar).

Testnet is reset from time to time, which wipes accounts and contracts. Check that the deployment still exists before submitting.

Source: [Stellar deploy guide](https://developers.stellar.org/docs/build/smart-contracts/getting-started/deploy-to-testnet)

## On-chain proof for judges

Record contract IDs and transaction hashes in the [root README](../README.md#on-stellar).

## Frontend and backend

- Hosting: TODO
- Live URL: TODO

## Before submitting

- [ ] A fresh clone runs using only the README steps
- [ ] Contract ID and transaction hashes in the README resolve on the network
- [ ] No secrets in the repo or its git history
- [ ] Root README covers purpose, audience, how to run, and what is mocked
