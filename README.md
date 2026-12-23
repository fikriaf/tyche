# Stellar

> TODO: project name, and one sentence on what it does.

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail).

## What it does

TODO

## Who it is for

TODO

## Status

Early scaffold: nothing runs yet.

| Feature | State (working / partial / mocked) | How to verify |
|---|---|---|
| TODO | TODO | TODO |

## On Stellar

Not deployed yet.

| Network | Contract ID | Transaction hash | What it shows |
|---|---|---|---|
| TODO | TODO | TODO | TODO |

## How to run

1. Install the [prerequisites](document/development.md#prerequisites).
2. Clone the repo and create your env file:

```bash
git clone https://github.com/rade-nugroho/Stellar.git
cd Stellar
cp -n .env.example .env.local
```

3. Start the demo: TODO, one command.

| Variable | Purpose |
|---|---|
| `STELLAR_NETWORK` | Network name |
| `STELLAR_RPC_URL` | Stellar RPC endpoint |
| `STELLAR_NETWORK_PASSPHRASE` | Identifies the network when signing |
| `CONTRACT_ID` | Deployed contract address |

None of these are secret. `.env.example` holds the testnet defaults.

Live demo: TODO, optional.

## Repository

| Folder | Contents |
|---|---|
| `frontend/` | Web app |
| `backend/` | API |
| `smart-contract/` | Stellar smart contract |
| [`document/`](document/README.md) | Development documentation |

## License

[MIT](LICENSE)
