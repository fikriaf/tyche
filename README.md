# Quantum-safe cross-chain treasury agent

A USDC treasury on Stellar that obeys only post-quantum (ML-DSA-65) signatures, with an agent that keeps your wallets on other chains topped up inside limits the contract enforces.

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail).

It runs at [tyche.tantira.tech](https://tyche.tantira.tech) on Stellar testnet. The dashboard there has one account, its owner's. To try it yourself, [start your own](#how-to-run) with one command.

## What it does

The treasury is a smart account: a contract that holds USDC and checks every signature itself, using the ML-DSA check added in Protocol 30. It knows two keys.

- **Owner key:** controls everything: limits, approved wallets, freezing, withdrawals and key changes. It belongs in the [signer app](#the-signer-app), not in a web page.
- **Agent key:** can only ask for a bridge transfer to a wallet the owner approved, within a limit per transfer, per day and in total outside Stellar. It cannot sign for the account, so whoever steals it cannot take the USDC directly, raise the limits or block the owner. It can also freeze the treasury, but not unfreeze it.

When a wallet runs low, the agent sends USDC through Circle's CCTP bridge. There can be one on each of [several chains](#chains), and all of them share the same limits. The dashboard shows how much money is behind quantum-safe keys and how much is outside.

The agent can also pay for web services that use [x402](https://github.com/x402-foundation/x402), with the same quantum-safe key. For that the owner opens a **purse**: a small second contract with its own USDC, a list of payees and its own limits.

## Who it is for

Teams that hold USDC on Stellar for the long term but pay for things on Base, Ethereum or another chain. They keep a small working balance there without giving a bot, or a future quantum computer, the keys to the rest.

## Status

Everything works on a local network that runs Circle's own contracts. On testnet, the agent has refilled a wallet on Base through Circle's live bridge, [by itself](#on-stellar). It needs Circle's API for the fee. Some internet providers redirect that address to a block page. The app then refuses the page's certificate, as it should, and sends nothing.

| Feature | State | How to verify |
|---|---|---|
| Treasury contract: ML-DSA signatures, limits, freeze, key changes | Working. The tests run Circle's own contract code from [`smart-contract/circle/`](smart-contract/circle) | `npm run check:contract` |
| Signer app for the owner key | Working on macOS. The Windows build has not been tried | [The signer app](#the-signer-app) |
| Owner withdrawals, also when a try seems to fail | Working on a local Stellar network | `npm run check` |
| Agent tops up a wallet on each of two chains, shares the limits between them, stops at every limit | Working on the local network | [Run the whole product](#test) |
| Automatic freeze: when a transfer lands that the agent did not make, the agent freezes the treasury | Working on the local network: about 2 to 6 seconds after a theft with the agent's real key. The freeze itself also ran on testnet | `npm run check` |
| The agent pays web services over x402, from a purse with its own limits | Working on the local network only, against [our own test shop](backend/src/shop.ts), which runs the x402 project's facilitator package. **Not tested: testnet, any hosted facilitator, any service that is not ours.** The payment header is about 12 KB, so servers that stop at 8 KB will refuse it | [Run the whole product](#test) |
| Dashboard with owner controls | Working on the local network, with the key in the browser or in the signer app | [How to run](#how-to-run) |
| Signing in with a password or the owner key | Working on the local network. It opens the dashboard and moves no money | `npm run check` |
| A team on one server: invitations, admins and viewers, a link for a forgotten password. Supabase Auth keeps the people | Working against the real Supabase Auth in Docker. Not tried with a complete Supabase. The links are handed over by hand, because the server sends no email | `npm run check:team` |
| Money flow map, balance chart, other currencies, password for a key in the browser | Working on the local network. The code that reads the history was also run against testnet | `npm run check` |
| Chat helper | Partial: it answers five kinds of questions from the numbers on screen, with fixed rules and no AI, and says so. It cannot sign or send | `npm run check` |
| A file that says who changed what on the server | Working | `npm run check` |
| Email alerts, invitations by email, a second factor | Not built | |
| Bridge on the local network | Working. Circle's own contracts burn the USDC on a local Stellar network and mint it on private copies of Base Sepolia and Ethereum Sepolia. One part is ours: Circle's attesters sign with keys only Circle has, so [our own keys](backend/src/local.ts) sign there. The USDC is test money | [Run the whole product](#test) |
| Bridge through Circle on testnet | Working. On December 23, the agent sent 20 USDC by itself and 19.947633 arrived on Base Sepolia. Circle kept the rest as its fee. That treasury has older code: the newest one has not used the bridge yet | [Transactions](#on-stellar) |
| AI model picks the amount | Working: on 2026-12-23 `deepseek/deepseek-v4.1-flash-1214` made 6 of 6 decisions through OpenRouter, in 3 to 14 seconds each. When the model fails, a fixed rule decides. The contract's limits hold either way | Needs an `OPENROUTER_API_KEY` |
| AI accountant on the Overview: explains the last 24 hours, this month or last month, next to a small statement | Working on the local network. The server works out every figure. The model only writes the words, and its text is dropped when it holds a number that is not in the figures. In a test with 3 made-up months it wrote a usable text 8 of 9 times (one was empty, and is now asked for again). Without a model a fixed rule writes the text | `npm run check`, or open the **Overview** |
| Bringing money back from another chain | Not built. The owner records returns by hand | |
| LayerZero, Axelar, mainnet | Not built | |

### Chains

One wallet per chain, each with its own floor and target. The table in [`chains.ts`](backend/src/chains.ts) holds the addresses, from Circle's public repositories.

| Chain (testnet) | Circle's number | State |
|---|---|---|
| Base | 6 | Working on the local network. On testnet the contract has sent USDC there |
| Ethereum | 0 | Working on the local network. Not run on testnet |
| Avalanche, Optimism, Arbitrum, Polygon, Arc | 1, 2, 3, 7, 26 | Only configured: no transfer of ours has gone there. On each testnet we read that Circle's contracts accept USDC from Stellar, and found transfers by others that Circle's forwarding service delivered with the same instruction that our contract sends |
| Solana | 5 | Working on a local validator that runs Circle's own programs and their state, copied from devnet. Not run on devnet itself. USDC goes to the wallet's USDC token account, and that has to exist first: Circle can create it only for a longer instruction than our contract sends. Until then the agent sends nothing there |
| Unichain | 10 | Left out. The route is open, but in the blocks we searched nothing forwarded from Stellar had arrived |
| Others in Circle's list, such as Linea, Sonic and World Chain | | Left out. We have not checked them |
| Bitcoin, Zcash | | Not built. Circle's bridge carries only USDC and does not reach them. It would take a second bridge and a swap, and so trust in more companies than Circle |

## On Stellar

On testnet since 2026-12-23. Every action is signed with ML-DSA-65, and the contract checks it.

This treasury runs the code in this repository. The USDC transfers below it come from two treasuries with older code. **This one has not sent USDC over the bridge yet.**

| What | Contract ID or transaction hash |
|---|---|
| Treasury | [`CCTPQF7HL2HFQ74JIWOEXCWACVT3KNGOQGR43GGVBJNBFWB5YUFK3AIM`](https://stellar.expert/explorer/testnet/contract/CCTPQF7HL2HFQ74JIWOEXCWACVT3KNGOQGR43GGVBJNBFWB5YUFK3AIM) |
| Treasury created | [`c6628a4ef79224a81b131a97b7fbd9ae88a5c8f52a627ee06e3603dd8c70beb2`](https://stellar.expert/explorer/testnet/tx/c6628a4ef79224a81b131a97b7fbd9ae88a5c8f52a627ee06e3603dd8c70beb2) |
| Owner approves the Base wallet | [`56f6a7a5c70a8a09c1064b79686bc63feedb354ab72269a954b811f3e9740ca2`](https://stellar.expert/explorer/testnet/tx/56f6a7a5c70a8a09c1064b79686bc63feedb354ab72269a954b811f3e9740ca2) |
| Owner sets the limits | [`ab7b518141643e5b19b74d06ab271256381f9be427f06722e128dc736cee7d93`](https://stellar.expert/explorer/testnet/tx/ab7b518141643e5b19b74d06ab271256381f9be427f06722e128dc736cee7d93) |
| Owner freezes the treasury | [`cbee3b254e64c39e7081d1425a6d21ac9a4f3cd96d2f22b59e921efb3754c133`](https://stellar.expert/explorer/testnet/tx/cbee3b254e64c39e7081d1425a6d21ac9a4f3cd96d2f22b59e921efb3754c133) |
| Owner changes the agent's key | [`08fbdc392425d7d56287d2e4559fc753444ef30f315ab17367b419b9e33d0bf4`](https://stellar.expert/explorer/testnet/tx/08fbdc392425d7d56287d2e4559fc753444ef30f315ab17367b419b9e33d0bf4) |
| Owner unfreezes the treasury | [`049c0521630a9d8513ceca02bebf68190bc8538ff75f5ab73972985c4445c7ed`](https://stellar.expert/explorer/testnet/tx/049c0521630a9d8513ceca02bebf68190bc8538ff75f5ab73972985c4445c7ed) |
| Agent's key freezes the treasury | [`89669d8c43858d90af76802b61103218dfee37be4c87d8ccb449be7887a9737b`](https://stellar.expert/explorer/testnet/tx/89669d8c43858d90af76802b61103218dfee37be4c87d8ccb449be7887a9737b) |
| Owner unfreezes it again | [`3bb5b078b99cf48e0ffbfac2ec1709c9883a9aedbcd24d5de2888499b9ac80d0`](https://stellar.expert/explorer/testnet/tx/3bb5b078b99cf48e0ffbfac2ec1709c9883a9aedbcd24d5de2888499b9ac80d0) |

USDC over Circle's bridge, with the older code:

| What | Contract ID or transaction hash |
|---|---|
| First treasury | [`CCDOIHQBL7NGXSWENTKVP53KU57MR4JOGGH5PUQJ5CUTN26ISUMSTBDN`](https://stellar.expert/explorer/testnet/contract/CCDOIHQBL7NGXSWENTKVP53KU57MR4JOGGH5PUQJ5CUTN26ISUMSTBDN) |
| The test script sends 10 USDC to Base with the agent's key | [`f0331e23deb25f9b8ec3449c24b9998526df598701f767dec6aa9149e92ee7ad`](https://stellar.expert/explorer/testnet/tx/f0331e23deb25f9b8ec3449c24b9998526df598701f767dec6aa9149e92ee7ad) |
| It arrives on Base Sepolia | [`0x9374dca88ffbdc67525f678307c7d9d650002fe62098630d89ddea6bfff76cde`](https://sepolia.basescan.org/tx/0x9374dca88ffbdc67525f678307c7d9d650002fe62098630d89ddea6bfff76cde) |
| Second treasury | [`CCXCXTDD7X3ASC5Q5MUSFCWTJLOJBWENPC5TFEOEVD63L6ESUFJZHO4Y`](https://stellar.expert/explorer/testnet/contract/CCXCXTDD7X3ASC5Q5MUSFCWTJLOJBWENPC5TFEOEVD63L6ESUFJZHO4Y) |
| Its agent sends 20 USDC to Base by itself | [`b8a90bf0a8287cb0f0cbad3742d0cf0108939a66a5a8527a0cb7b0e874e6ed46`](https://stellar.expert/explorer/testnet/tx/b8a90bf0a8287cb0f0cbad3742d0cf0108939a66a5a8527a0cb7b0e874e6ed46) |
| 19.947633 of it arrive on Base Sepolia | [`0x2894459f34ee4932dc3f5f9c6dc8bd16d3e612c96df5e13880cc20b1b0399a24`](https://sepolia.basescan.org/tx/0x2894459f34ee4932dc3f5f9c6dc8bd16d3e612c96df5e13880cc20b1b0399a24) |

The signed transfer says why it was sent. The server's agent writes `low_balance` there, and the test script `e2e`.

SHA-256 of the wasm:

- In this repository and in the treasury at the top: `de2deaa4afbccec385408725870b2ccfa1c0760aa7bd2e46ac5cb53acbfa0eb7`
- In the two older treasuries: `7b9031b04061364159cc3fcc3924c9dd83e4f1178cf6a0599dc98a3c5583b6b8`
- The purse in this repository, which is not on testnet: `785ec2e93ad081bd8a30daeb7a697b7b137d1590d6a57ac8b16dd7368aa9a0b5`

The older treasuries have no `withdraw_all`, no check for the owner's own allowance, and none for a seventh decimal in the fee (see [Findings](#findings)). A contract without an upgrade function can't get new code: it takes a new treasury.

## How to run

### With Docker only

Docker builds the contract and the dashboard, and runs the app next to its own private Stellar network and private copies of Base Sepolia and Ethereum Sepolia. The first start downloads several gigabytes. The copies read from `sepolia.base.org` and `sepolia.drpc.org` while they run, so stay online.

```bash
git clone https://github.com/rade-nugroho/tyche.git
```

```bash
cd tyche
```

```bash
docker compose up --build
```

If port 4000 is taken, put `PORT=4001` in front. To start over, run `docker compose down`.

### Without building in Docker

You need macOS or Linux with:

- Docker, running, for the local Stellar network and the copies of Base and Ethereum
- Node.js 24.7 or newer
- Rust 1.91 or newer
- [Stellar CLI](https://developers.stellar.org/docs/tools/cli/install-cli) 30 (`brew install stellar-cli`)

Clone the repository as above, then:

```bash
npm run demo
```

To start over, stop the demo and delete `.local/local.json`.

### Then open <http://127.0.0.1:4000>

The landing page explains the product. **Open dashboard** leads to the app.

1. **Sign up** with the one-time code that the server printed when it started, a name and a password. With Docker, `docker compose logs app` shows the code.
2. **Create the treasury** by connecting the [signer app](#the-signer-app) to `http://127.0.0.1:4000`, with the same name and password. For a quick demo, the page can make a key in the browser instead.
3. **Approve the wallets** on Base and Ethereum on the page, then in the signer app. The agent sends its first transfers within seconds.
4. **Spend 40 USDC**, twice, to pull a wallet under its floor and watch the agent refill it.

4. **Open Agent's purse** in the menu to let the agent buy something: create the purse, fund it, approve the test shop and choose **Bridge fee**. The other two buttons show a payment over the limit and one to a payee you did not approve. Both are refused.

[A recording](document/demo/local-demo.mp4) of under two minutes shows the agent refill a wallet, stop at the owner's limit and go on after the owner has signed. The steps are in the [demo flow](document/product.md#demo-flow).

To see the contracts refuse a stolen agent key, run the [test of the whole product](#test) against a fresh demo: it makes seven real attempts.

### Signing in

A server has one treasury, and one account or [a team](#a-team). Signing in shows the dashboard and lets you ask for changes. **It moves no money:** that still takes the owner key's ML-DSA signature, which the contract checks.

- **A password** opens the dashboard. **The owner key** opens a session for the signer app and for scripts, with a signature that is good for nothing else.
- **A session** ends a day after its last use, after a week, or when the server restarts.
- **An older server that already has a treasury** asks for a sign up after the update. Nothing else changes. Build the signer app again too: the old one can't sign in.
- **To freeze in an emergency** you need no password. Press **Freeze transfers** in the signer app.

**Forgot the password?** Whoever controls the server's files can reset it. Stop the server, delete the account's file, start the server and sign up again with the new code. The treasury, the agent and the owner key stay as they are.

```bash
rm .local/local-account.json
```

On testnet the file is `.local/testnet-account.json`. With Docker:

```bash
docker compose exec app rm .local/local-account.json && docker compose restart app && docker compose logs app
```

### A team

With [Supabase Auth](https://github.com/supabase/auth), several people share one server, each with a password of their own. Set `SUPABASE_AUTH_URL` and `SUPABASE_SERVICE_KEY` ([Settings](#settings)) and start the server. The code in its log then makes the first admin, who signs up with an email address.

- **Admins** can ask the owner for changes, make the agent pay from the purse, and invite, change or remove people under **Access**.
- **Viewers** only look.
- **Nobody moves money by signing in.** That still takes the owner key.
- **Invitations and new passwords** are links that an admin copies and hands over. A link works once, and for a day unless Supabase is set otherwise.
- **Without Supabase** nothing changes: the server has one account, in a file.

Use a Supabase of its own for each server: everyone in it shows up in the team. [Deployment](document/deployment.md#a-team) says how to connect one, [SECURITY.md](SECURITY.md#signing-in) what it protects, and [Privacy](document/privacy.md) what is kept about people.

### The signer app

A small desktop app (Tauri, in [`signer/`](signer)) that holds the owner key. **This is the recommended place for it.** The page only asks. The app shows in plain words what you would sign, worked out from the exact bytes, and signs when you click. The key stays in the macOS Keychain or the Windows Credential Manager. A key in the browser is for demos: whoever controls the page could take it.

You need Rust, Node.js and, on a Mac, Xcode's command line tools. The first build takes about four minutes.

```bash
cd signer && npx --yes @tauri-apps/cli@2.13.1 build --bundles app
```

```bash
open "target/release/bundle/macos/Treasury Signer.app"
```

On Windows, use `--bundles nsis` to make an installer. The app is not signed by Apple or Microsoft, so build it on the computer that will use it.

1. **Create a key** and write down the recovery code. If you lose both, nobody can move the money any more.
2. **Connect** to the server's address. If it has no treasury yet, enter the name and password you signed up with too. This creates a treasury that only your key controls. After that the key signs the app in by itself.
3. Choose something on the page, then approve or refuse it in the app. When a request lets money go to an address, the app leaves out 8 characters of it. Fill them in from your own wallet, not from the web page: a hostile browser extension can change what the page shows and what it asks for.

### Settings

All optional. To change one, copy `.env.example` to `.env.local`, which git ignores.

| Variable | Purpose | Default |
|---|---|---|
| `STELLAR_NETWORK` | `local` or `testnet`. Docker and `npm run demo` always use `local` | `local` |
| `BASE_WALLET`, `ETHEREUM_WALLET`, `AVALANCHE_WALLET`, `OPTIMISM_WALLET`, `ARBITRUM_WALLET`, `POLYGON_WALLET`, `ARC_WALLET`, `SOLANA_WALLET` | Wallets that the agent tops up. Testnet needs at least one | a burn address on Base and Ethereum, on the local network only |
| `AGENT_FLOOR` | The agent acts below this many USDC. `BASE_FLOOR` and so on set it for one chain | `50` |
| `AGENT_TARGET` | The agent fills up to this many USDC. `BASE_TARGET` and so on set it for one chain | `100` |
| `BASE_RPC` and so on | Another server to read that chain from | a public one |
| `AGENT_INTERVAL_MS` | How often the agent looks | `5000` |
| `OPENROUTER_API_KEY` | **Secret.** Lets a deep agent pick the amount. `npm run demo` prefers a key your shell already exports | empty |
| `OPENROUTER_MODEL` | Which model | `deepseek/deepseek-v4.1-flash-1214` |
| `AI_TIMEOUT_MS`, `AI_MAX_RETRIES` | How long the model may take for one amount or one text, and how often a failed request is repeated | `60000`, `1` |
| `AI_MAX_CALLS`, `AI_MAX_TOKENS` | The most answers for one amount, and the longest answer in tokens | `8`, `4000` |
| `DOMAIN` | The server's name on the internet, such as `treasury.example.com`, when a proxy in front speaks https. See [Deployment](document/deployment.md#on-a-server) | empty |
| `SUPABASE_AUTH_URL` | Where Supabase Auth is, for [a team](#a-team), such as `http://supabase-auth:9999` or `https://example.supabase.co/auth/v1`. Only this server needs to reach it | empty: one account |
| `SUPABASE_SERVICE_KEY` | Secret. Supabase's service key, which can change every person in it | empty |
| `HOST`, `PORT` | Where the app listens. Keep `127.0.0.1`, or put https in front: over plain http others on the network can read your password | `127.0.0.1`, `4000` |

## Test

GitHub runs the first three below on every pull request, and checks that the contracts still build to the hashes [above](#on-stellar).

Contract tests, with real ML-DSA signatures:

```bash
npm run check:contract
```

Types, agent and withdrawal tests:

```bash
npm ci && npm run check
```

The signer app:

```bash
cd signer && cargo test
```

The whole product on the local network. Start the demo without signing up, then in a second terminal, with the code that the demo printed:

```bash
SETUP_CODE=<code> node scripts/e2e-local.ts
```

What happens when the server is lost for good: this deletes it with all its keys and takes the money out with the owner key alone.

```bash
scripts/e2e-lost.sh
```

A top-up on Solana. It needs the local Stellar network from `npm run demo`, no treasury in `.local/`, and `solana-test-validator`. Circle's programs come from devnet. The script changes three things in their state, because only Circle has the keys for that: who signs messages, which Stellar contract may send, and which token there is USDC. It delivers the message itself, in Circle's place:

```bash
node scripts/e2e-solana.ts
```

The product on Stellar testnet, with a new treasury. It needs the internet and about two minutes. Without USDC it tests everything but the bridge. It ends with `NOT PROVEN` and exit code 2 unless the agent itself sent a new transfer in this run and Base minted it:

```bash
node scripts/e2e-testnet.ts --new
```

It prints the treasury's address. This script gives it 20 test USDC. After that, run the test again without `--new`:

```bash
scripts/testnet-usdc.sh <treasury address>
```

The contract against Circle's real testnet code. The first command downloads it:

```bash
node scripts/fetch-circle-fork.ts
```

```bash
cd smart-contract && cargo test -- --include-ignored
```

The proofs of the contract's rules, with Kani and Lean. [Their README](smart-contract/verify/README.md) lists the tools they need, what they assume and what they leave out. This can take an hour:

```bash
smart-contract/verify/run.sh
```

## Security

**This has had no professional audit, so do not put real money in it.** AI reviewers checked the contract, the server and the dependencies, and a second round checked the contract fixes. They found no way to steal funds or to forge or reuse a signature. The agent's purse came later and has had no such review. [SECURITY.md](SECURITY.md) says who can do what, what to do in an emergency and how to report a flaw.

### What is quantum-safe

Only the Stellar side: every order to move or manage the money in the treasury and the purse needs an ML-DSA-65 signature, which the contract checks. These parts still use signatures that a large quantum computer could break:

- **The other chains:** the wallets there and everything they hold. The contract caps how much that can be, for all of them together.
- **Circle's attesters,** which confirm each bridge transfer (secp256k1).
- **Whoever is paid over x402.** The money is theirs then, on an ordinary account in most cases.
- **The account that pays the fees** (Ed25519). It has no rights over the treasury. Losing it costs the XLM in it.
- **Stellar's own validators** (Ed25519). If they fail, no contract on Stellar can help.

### Circle can stop the money

Circle issues USDC, and no key of ours can overrule it.

- **It can freeze a balance.** Its issuer account has `auth_revocable` on, on testnet and on mainnet. The treasury is a contract, and that does not protect it: while its balance is frozen it can't send or receive USDC, and the owner can't withdraw either. We tried this on a local network with a test coin that has the same settings.
- **It can't take the money back today.** `auth_clawback_enabled` is off on both networks. Checked on 2026-12-23.
- **It can stop the bridge.** Its contracts have functions to pause, to block single addresses and to replace the code. The owner can still withdraw on Stellar then.

### Findings

| Finding | Severity | State |
|---|---|---|
| A withdrawal that landed but looked failed was paid again when the owner retried it | High | Fixed: the server writes each withdrawal down before it sends it. The same amount to the same address is held until Stellar says how the last try ended and the owner was told. A later review found a way around this through "withdraw everything", which is closed too |
| The agent could cancel the owner's pending transactions, including a freeze. Both keys signed for the same account, and Stellar keeps one list of used nonces per account | Medium | Fixed: the agent no longer signs for the account. It signs a transfer that `bridge` checks itself, with its own sequence number and expiry |
| A return that was signed again after a failed send counted twice, which let more money out than the limit allows | Medium | Fixed: the owner signs the lifetime total, so the same total counts once |
| Approving a wallet did not extend how long the approval is stored | Low | Fixed |
| The first transfer made the contract's state bigger, so an owner transaction prepared just before it, such as a freeze, could be refused and had to be prepared again | Low | Fixed |
| The agent can make a withdrawal of the full balance fail by moving a tiny amount first | Medium | Fixed: `withdraw_all` sends what is there when it lands |
| Any web page could crash the local server with one request to `//` | Medium | Fixed: odd paths are refused |
| The server relayed calls that nobody signed for the treasury. The fee payer's own signature then authorized them, and junk calls could delay a freeze | Medium | Fixed: it relays only owner actions and withdrawals signed for the treasury |
| A website could reach the local API by pointing its own name at this computer (DNS rebinding) | Medium | Fixed: the server answers only to its own name and to plain IP addresses |
| Each agent transfer replaces an allowance the owner gave Circle's contract by hand | Low | Fixed: `bridge` refuses until that allowance is used or runs out |
| Anyone could submit the agent's signed transfer together with a burn of their own. The server then followed the wrong one, and could count money as arrived that was still on its way | Low | Fixed: it picks the message that says the treasury's money was burned. The contract's limits held either way |
| The fee offered to Circle was a tiny part too low: worked out for what arrives instead of what leaves, and with a seventh decimal that Circle drops | Low | Fixed: it is worked out for the whole amount and rounded up to the sixth decimal |
| The contract accepted a fee with a seventh decimal, which Circle drops. Circle was then offered less than the agent had signed, though never more | Low | Fixed: such a fee is refused, like such an amount. The agent never signed one |
| A wrong public key or demo amount made the server answer 500 | Low | Fixed: it answers 400 |
| A typing mistake in `BASE_WALLET` was saved before it was refused. The dashboard then stayed broken after it was corrected | Low | Fixed: it is checked first |
| A Base server that was one block behind made the agent refill a second time | Low | Fixed: the server never asks about an earlier block than before |
| A Stellar server that didn't answer stopped the agent for five minutes | Low | Fixed: it waits 15 seconds |
| The page counted a refill as spent when it was undelivered and 20 newer ones followed | Low | Fixed: it uses the server's own sum |
| A withdrawal to the treasury's own address went through and moved nothing | Low | Fixed: the page, the server and the signer app refuse it, also one to the USDC contract, where the money would be lost |
| The server passed on an order that gives the agent a key which the server does not have. Its alarm for thefts was then blind. A thief who had read the server's keys could use an order from before the theft, and an open session could swap the key in a waiting request. Each needed the owner's signature | Medium | Fixed: the server passes on only a key that it has, and a theft voids the waiting request |
| A session that the owner's key had opened went on after the owner got a new key | Low | Fixed: it ends within seconds |
| A stranger could send nothing in the treasury's name ten thousand times and so hold up the retry of a withdrawal whose end was unknown | Low | Fixed: transfers of nothing are skipped, and the search goes on after the first ten thousand |
| With the owner's key in the browser, another site could steal the second click of a double click, for example to approve a wallet | Medium | Fixed: the page signs nothing in the moment when its window comes to the front |

Each fix rated Medium or High has a test that failed before it.

### Known limits

- **The purse has limits of its own.** The theft alarm does not watch it, the signer app can't check that an address is the purse, and x402 has no refunds. [SECURITY.md](SECURITY.md#known-limits) has the details.
- **The contract cannot see other chains.** The cap is only right if the owner records returns honestly, from their own books.
- **The daily limits reset at midnight UTC,** so up to twice the limit can move around midnight.
- **One key is the owner.** There is no multisig, no waiting time for large withdrawals or new limits, and no second recovery key.
- **The agent believes one server per chain and Circle's API.** On most chains it reads the newest block, not a final one. A wrong answer makes it send too much or nothing, inside the contract's limits. While one chain can't be read, the others go on.
- **There is no upgrade function.** If Circle replaces its bridge contract, the owner withdraws and creates a new treasury.
- **An owner signature stays valid for about five minutes,** even if sending it failed. Anyone who has it can still send it in that time, but only once. An older unfreeze can undo a newer freeze that way: see [SECURITY.md](SECURITY.md#in-an-emergency).
- **The server's memory of withdrawals is a file in `.local/`.** If it is lost, look up the address before you repeat a withdrawal.
- **Circle may fail to deliver a transfer.** The dashboard says so. The money is not lost: anyone can finish it by passing Circle's message and attestation to `receiveMessage` on Circle's contract on that chain. There is no button for that.
- **The dashboard sends owner actions through the app's server,** which also pays the fees. A server that is down cannot pass on a freeze. One that is taken over can also change the page and steal an owner key that is in the browser. A second way is [a script](SECURITY.md#in-an-emergency) that freezes or withdraws everything with only the owner key. The apps have no button for it.
- **Signing in has no second factor, and the server sends no email.** Without Supabase there is one account per server. With it, an admin hands over the links for new passwords. [SECURITY.md](SECURITY.md#signing-in) says what signing in protects and what it does not.
- **There are two passwords.** One signs you in. The other, optional one can encrypt an owner key in the browser. It does not help against a page that was tampered with, because that page sees the password too.
- **Test tools have known flaws.** The simulator that runs the contract tests pulls in [curve25519-dalek](https://rustsec.org/advisories/RUSTSEC-2026-0620.html) and [crypto-bigint](https://rustsec.org/advisories/RUSTSEC-2026-0387.html) versions with open advisories. The deployed contract does not contain them.
- **npm packages wait two weeks.** `.npmrc` refuses releases younger than 14 days and never runs install scripts. The Stellar SDK pins an axios with a [known crash bug](https://github.com/advisories/GHSA-6746-99mh-37fc), so `package.json` overrides it with a fixed one.
- **Money history starts about a week back at most.** Stellar's servers forget older events, so the app saves what it has read.
- **The server asks [Frankfurter](https://frankfurter.dev) for exchange rates** from the European Central Bank, and sends nothing about the user. They only show what USDC is worth: no limit or transfer uses them.

## Repository

| Folder | Contents |
|---|---|
| [`smart-contract/`](smart-contract) | Treasury contract, purse contract, their tests and Circle's own contracts to test against |
| [`smart-contract/verify/`](smart-contract/verify) | Proofs of the treasury's rules, and a random test that compares them with the built contract |
| [`backend/`](backend) | Agent, API and shared signing code |
| [`frontend/`](frontend) | Landing page, dashboard, and the documentation at `/docs`: a guide, the developer portal and the API reference |
| [`examples/`](examples) | Scripts that watch a treasury, export its payments, sign owner actions, and take the money out when the server is gone. The documentation shows the same files |
| [`signer/`](signer) | Desktop app that holds the owner key |
| [`scripts/`](scripts) | Demo, end-to-end run, copy of Circle's testnet contracts |
| [`document/`](document/README.md) | Development documentation: product, architecture, contract, API and deployment |
| [`document/brand/`](document/brand/README.md) | Brand kit: logo, colours, type, voice and what we never claim |

## Credits

- [solana-winternitz-vault](https://github.com/blueshift-gg/solana-winternitz-vault) (MIT) showed the way for quantum-safe vaults: store only a hash of the public key and keep no upgrade authority. No code was copied. It uses one-time signatures. An agent signs again and again, so this project uses ML-DSA.
- The landing page's look is inspired by [animejs.com](https://animejs.com/), with its own code, text and graphics. The 3D machine on both pages uses [Three.js](https://threejs.org) (MIT) and [anime.js](https://github.com/juliangarnier/anime) (MIT).
- The dashboard is built with [React](https://react.dev) (MIT) and Meta's [Astryx](https://github.com/meta/astryx) components (MIT), which are in beta, in a theme of its own. Its icons are from [Lucide](https://lucide.dev) (ISC), the money map uses [React Flow](https://github.com/xyflow/xyflow) (MIT), the chart uses [D3](https://d3js.org) (ISC) and the QR code comes from [uqr](https://github.com/unjs/uqr) (MIT).

- Payments over x402 use the official [`@x402/core` and `@x402/stellar`](https://github.com/x402-foundation/x402) packages (Apache-2.0).

## License

[MIT](LICENSE)
