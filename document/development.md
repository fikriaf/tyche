# Development

## Prerequisites

- Docker, running
- Node.js 24.7 or newer
- Rust 1.91.0 or newer (needed by soroban-sdk 30)
- Stellar CLI, with the same major version as soroban-sdk (30)

Install the contract tooling (macOS):

```bash
rustup target add wasm32v1-none
```

```bash
brew install stellar-cli
```

Source: [Stellar setup guide](https://developers.stellar.org/docs/build/smart-contracts/getting-started/setup)

`npm ci` installs the packages. `.npmrc` refuses releases younger than two weeks and never runs install scripts, so a brand new version of a package can't be added yet.

## Environment

Everything has a default, so the demo needs no `.env.local`. To change something, run this from the repo root:

```bash
cp -n .env.example .env.local
```

The [root README](../README.md#settings) lists the variables. `OPENROUTER_API_KEY` and `SUPABASE_SERVICE_KEY` are the only secrets among them. Add new variables to `.env.example` without real values. Secrets go only in `.env.local`, and never in variables the frontend bundles.

The server keeps its own keys in `.local/`, which git ignores. The account to sign in with is in `.local/<network>-account.json`, and [deleting that file resets it](../README.md#signing-in). Deleting `.local/testnet.json` loses the agent's key and the account that pays the fees for that treasury.

## Run

One command starts the demo, and Docker is all it needs:

```bash
docker compose up --build
```

With the tools above, this starts faster after a change:

```bash
npm run demo
```

| Part | URL |
|---|---|
| Landing page | <http://127.0.0.1:4000> |
| Dashboard | <http://127.0.0.1:4000/dashboard> |
| Documentation | <http://127.0.0.1:4000/docs> |
| API | <http://127.0.0.1:4000/api/state> |

One process serves all of them. There is no hot reload: stop it and run `npm run demo` again. The networks and the treasury stay.

## Test

| Part | Command (from the repo root) |
|---|---|
| Smart contract | `npm run check:contract` |
| Backend and frontend: types and tests | `npm run check` |
| Offline AI golden scenarios (inside `npm run check`) | `node --test backend/test/eval.test.ts` |
| Signer app | `cd signer && cargo test` |
| Whole product on the local network | `SETUP_CODE=<code> node scripts/e2e-local.ts`, next to a fresh demo without an account |
| A top-up on Solana, with Circle's programs on a local validator | `node scripts/e2e-solana.ts`, with a local Stellar network and `solana-test-validator` |
| The way out when the server is lost | `scripts/e2e-lost.sh` |
| Whole product on testnet | `node scripts/e2e-testnet.ts --new` |
| Proofs | `smart-contract/verify/run.sh`, see [its README](../smart-contract/verify/README.md) |

When you change a rule in the contract, change these too:

- `ERRORS` or `PURSE_ERRORS`, and the calls, in `backend/src/treasury.ts`
- the signer app, in `signer/src/signing.rs`
- both models in `smart-contract/verify/`, or the proofs fail. They cover the treasury, not the purse
- the tables in [smart-contract.md](smart-contract.md) and in `frontend/src/docs/reference.tsx`
