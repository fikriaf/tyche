# Development

## Prerequisites

- Rust 1.91.0 or newer (needed by soroban-sdk 30)
- Stellar CLI, with the same major version as soroban-sdk
- Node.js: TODO version, once the frontend and backend stacks are chosen

Install the contract tooling (macOS):

```bash
rustup target add wasm32v1-none
```

```bash
brew install stellar-cli
```

Source: [Stellar setup guide](https://developers.stellar.org/docs/build/smart-contracts/getting-started/setup)

## Environment

From the repo root:

```bash
cp -n .env.example .env.local
```

| Variable | Purpose | Secret |
|---|---|---|
| `STELLAR_NETWORK` | Network name | No |
| `STELLAR_RPC_URL` | Stellar RPC endpoint | No |
| `STELLAR_NETWORK_PASSPHRASE` | Identifies the network when signing | No |
| `CONTRACT_ID` | Deployed contract address | No |

Add new variables to `.env.example` without real values. Secrets go only in `.env.local`, and never in variables the frontend bundles.

## Run

| Part | Command | URL |
|---|---|---|
| Frontend | TODO | TODO |
| Backend | TODO | TODO |

Judges need one command that starts the demo: TODO

## Test

| Part | Command (run in its folder) |
|---|---|
| Smart contract | `cargo test` |
| Backend | TODO |
| Frontend | TODO |
