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

- **Your own computer** is the place it was made for. `compose.yaml` opens its port only on `127.0.0.1`.
- **A server** works too, see below. [tyche.tantira.tech](https://tyche.tantira.tech) runs that way, on testnet. The server then holds the agent's key, and whoever takes it over can do what the agent can. The owner's key stays in the signer app.

### On a server

It needs Docker and a proxy that speaks https, such as Traefik, Caddy or [Coolify](https://coolify.io). Build the `Dockerfile` and set:

| Variable | Value |
|---|---|
| `STELLAR_NETWORK` | `testnet` |
| `HOST` | `0.0.0.0` |
| `DOMAIN` | The name in the https address. Without it the server answers 421 |
| `BASE_WALLET` | Your wallet on Base Sepolia, or another one from the [README](../README.md#settings) |

- **Keep `/app/.local` in a volume.** It has the agent's key, the key that pays the fees and the account. Without it, each new version starts with nothing.
- **Never let two versions run at once.** Each would take the other's transfers for a theft and freeze the treasury. In Coolify, set **Advanced > Container naming** to **Consistent name**: it stops the old version before it starts the new one.
- **Coolify can start the old code again.** It names the image `HEAD` when no commit is set, and **Redeploy** uses that image if it exists. After a push, choose **Redeploy (without cache)**.
- **Take away what the container doesn't need.** It runs with `--cap-drop ALL --security-opt no-new-privileges:true`, and also with `--read-only --tmpfs /tmp --memory 1g`. In Coolify, the first two go into **Custom Docker options**.
- **Look after the computer below it.** Whoever gets into it has the agent's key. Sign in with a key and never with a password, let updates install themselves, and open only the ports you need.
- **Limit Docker's logs** (`max-size` in Docker's settings). Without that they grow until the disk is full.
- **Don't publish the port.** Only the proxy may reach it, because the server believes the proxy about who asks.
- The code for the first sign up is in the server's log. Use it soon: whoever has it owns the account.
- Connect the signer app to the https address.

### A team

[Supabase Auth](../README.md#a-team) can keep several people for one server. It needs a Supabase of its own. Of a complete Supabase, this server uses only the auth container and the database.

1. In Supabase, turn off sign-ups (`DISABLE_SIGNUP=true`). Until then the server refuses to invite anyone. Give the auth container `GOTRUE_AUDIT_LOG_DISABLE_POSTGRES=true` too, or its audit table keeps the email address of everyone who was ever removed. In Coolify, add that line under `environment` of `supabase-auth` in the compose file.
2. Put both in one Docker network and give Supabase no public address. In Coolify, set **Predefined network** of the Supabase service to **Connect to the predefined Coolify network**, and delete its domain.
3. Set `SUPABASE_AUTH_URL` to the address of the auth container in that network, such as `http://supabase-auth-<id>:9999`, and `SUPABASE_SERVICE_KEY` to Supabase's service key.
4. Start the server again. Its log shows a code for the first admin, also when it had an account before. That account no longer signs in. The treasury and the keys stay as they are.

## Before submitting

- [ ] A fresh clone runs using only the README steps
- [ ] Contract ID and transaction hashes in the README resolve on the network
- [ ] No secrets in the repo or its git history
- [ ] Root README covers purpose, audience, how to run, and what is mocked
