# Quantum-safe cross-chain treasury agent

A USDC treasury on Stellar that obeys only post-quantum (ML-DSA-65) signatures, with an agent that keeps a wallet on Base topped up inside limits the contract enforces.

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail).

## What it does

The treasury is a smart account: a contract that holds USDC and checks every signature itself, using the ML-DSA check added in Protocol 30. It knows two keys.

- **Owner key:** controls everything: limits, approved wallets, freezing, withdrawals and key changes.
- **Agent key:** can only ask for a bridge transfer to a wallet the owner approved, within a limit per transfer, per day and in total outside Stellar. It cannot sign for the account, so whoever steals it cannot take the USDC directly, raise the limits or block the owner.

When the Base wallet runs low, the agent sends USDC through Circle's CCTP bridge. The dashboard shows how much money is behind quantum-safe keys and how much is outside.

## Who it is for

Teams that hold USDC on Stellar for the long term but pay for things on Base. They keep a small working balance there without giving a bot, or a future quantum computer, the keys to the rest.

## Status

Works on a local Stellar network. **It is not on testnet yet**, and no transfer has gone through Circle's live bridge.

| Feature | State | How to verify |
|---|---|---|
| Treasury contract: ML-DSA signatures, limits, freeze, key changes | Working | `npm run check:contract` |
| Agent tops up the wallet, stops at every limit | Working on the local network | `npm run demo`, then `node scripts/e2e-local.ts` |
| Dashboard with owner controls | Working on the local network | `npm run demo` |
| Money flow map, balance chart, other currencies, password for the owner key | Partial: tested against a fake server. The code that reads the history was also run against testnet | `npm run check` |
| Chat with the agent | Partial: it answers five kinds of questions from the numbers on screen, with fixed rules and no AI. It cannot sign or send | `npm run check` |
| Email alerts, several users per treasury | Not built | |
| Bridge on the local network | Mocked: Circle has no contracts there, so [a stand-in](smart-contract/mock-messenger/src/lib.rs) burns the USDC and plays the part of Base. The USDC is test money | |
| Bridge through Circle on testnet | Partial: the contract passes a test against a copy of Circle's real testnet code and state. The live route is written but has never been run | [Test against Circle's code](#test) |
| AI model picks the amount | Partial: tested with fake replies only. Without a working key, a fixed rule picks the amount | |
| Bringing money back from Base | Not built. The owner records returns by hand | |
| LayerZero, Axelar, mainnet | Not built | |

## On Stellar

These are from a run on a local network on 2026-12-23, so nobody else can look them up. Running the demo creates your own.

| What | Contract ID or transaction hash |
|---|---|
| Treasury | `CBYRKW5JCOEDLB5RC2M2WDNAVV44YXBFIFZOSV54BPUN6K67Q3PNPRAF` |
| Owner approves the Base wallet | `cc56bc42a6db650620c2636d35686df4343dc4149d3f72cde3dc7bcbc743cd92` |
| Agent sends 100 USDC | `fbb646ed285ac4d7366278fb45ae60d23f736c6faf20b257dfc3b466600200c7` |
| Owner freezes the treasury | `53b05ba860e60c3f5362aed62b850a27b8f2d0d4b746f55c79504ac68d391dd3` |

Treasury code (SHA-256 of the wasm): `f377426e7c70e1929f51924dc1f9f1824ae83cf5be1c1f139238749458cc97f8`

## How to run

You need macOS or Linux with:

- Docker, running. The first start downloads a Stellar image of about 3.4 GB
- Node.js 24.7 or newer
- Rust 1.91 or newer
- [Stellar CLI](https://developers.stellar.org/docs/tools/cli/install-cli) 30 (`brew install stellar-cli`)

```bash
git clone https://github.com/rade-nugroho/Stellar.git
```

```bash
cd Stellar
```

```bash
npm run demo
```

Then open <http://127.0.0.1:4000>. The landing page explains the product; **Open dashboard** leads to the app:

1. **Create treasury.** Your owner key is made in the browser, and a backup file downloads.
2. **Approve the Base wallet.** The agent sends its first transfer within seconds.
3. **Spend 40 USDC**, twice, to pull the wallet under its floor and watch the agent refill it.

To see the contract refuse a stolen agent key, run `node scripts/e2e-local.ts` against a fresh demo: it makes five real attempts.

To start over, stop the demo and delete `.local/local.json`.

### Settings

All optional. To change one, copy `.env.example` to `.env.local`, which git ignores.

| Variable | Purpose | Default |
|---|---|---|
| `STELLAR_NETWORK` | `local` or `testnet`. `npm run demo` always uses `local` | `local` |
| `BASE_WALLET` | Wallet on Base that the agent tops up | a burn address |
| `AGENT_FLOOR` | The agent acts below this many USDC | `50` |
| `AGENT_TARGET` | The agent fills up to this many USDC | `100` |
| `AGENT_INTERVAL_MS` | How often the agent looks | `5000` |
| `OPENROUTER_API_KEY` | **Secret.** Lets a model pick the amount | empty |
| `OPENROUTER_MODEL` | Which model | `anthropic/claude-haiku-5.5` |
| `HOST`, `PORT` | Where the app listens. Keep `127.0.0.1`: there is no login | `127.0.0.1`, `4000` |

## Test

Contract tests, with real ML-DSA signatures:

```bash
npm run check:contract
```

Types and agent tests:

```bash
npm ci && npm run check
```

The whole product on the local network. Start the demo without creating a treasury, then in a second terminal:

```bash
node scripts/e2e-local.ts
```

The contract against Circle's real testnet code. The first command downloads it:

```bash
node scripts/fetch-circle-fork.ts
```

```bash
cd smart-contract && cargo test -- --include-ignored
```

## Security

AI reviewers checked the contract, the server and the dependencies, and a second round checked the contract fixes. No way was found to steal funds or to forge or reuse a signature. **It has had no professional audit, so do not put real money in it.**

| Finding | Severity | State |
|---|---|---|
| The agent could cancel the owner's pending transactions, including a freeze. Both keys signed for the same account, and Stellar keeps one list of used nonces per account | Medium | Fixed: the agent no longer signs for the account. It signs a transfer that `bridge` checks itself, with its own sequence number and expiry |
| A return that was signed again after a failed send counted twice, which let more money out than the limit allows | Medium | Fixed: the owner signs the lifetime total, so the same total counts once |
| Approving a wallet did not extend how long the approval is stored | Low | Fixed |
| The first transfer made the contract's state bigger, so an owner transaction prepared just before it, such as a freeze, could be refused and had to be prepared again | Low | Fixed |
| The agent can make a withdrawal of the full balance fail by moving a tiny amount first | Medium | Open: freeze first, then withdraw. The agent cannot block a freeze |
| Any web page could crash the local server with one request to `//` | Medium | Fixed: odd paths are refused |
| The server relayed calls that nobody signed for the treasury. The fee payer's own signature then authorized them, and junk calls could delay a freeze | Medium | Fixed: it relays only owner actions and withdrawals signed for the treasury |
| A website could reach the local API by pointing its own name at this computer (DNS rebinding) | Medium | Fixed: the server answers only to its own name |
| Each agent transfer replaces an allowance the owner gave Circle's contract by hand | Low | Open: freeze first |

Each fix in the contract has a test that failed before it.

Known limits:

- **Protection ends at Stellar.** USDC on Base is as safe as that wallet. The contract caps how much can be there.
- **The contract cannot see Base.** The cap is only right if the owner records returns honestly, from their own books.
- **The daily limit resets at midnight UTC,** so up to twice the limit can move around midnight.
- **There is no upgrade function.** If Circle replaces its bridge contract, the owner withdraws and creates a new treasury.
- **An owner signature stays valid for about five minutes,** even if sending it failed. Anyone who has it can still send it in that time. This assumes the Stellar node reports the current ledger honestly.
- **The agent can pay twice in a rare case.** If someone else submits its signed transfer first, the money still goes to the approved wallet, but the agent counts its own try as failed and may top up again, inside the limits.
- **Test tools have known flaws.** The simulator that runs the contract tests pulls in [curve25519-dalek](https://rustsec.org/advisories/RUSTSEC-2026-0620.html) and [crypto-bigint](https://rustsec.org/advisories/RUSTSEC-2026-0387.html) versions with open advisories. The deployed contract does not contain them.
- **npm packages wait two weeks.** `.npmrc` refuses releases younger than 14 days and never runs install scripts. The Stellar SDK pins an axios with a [known crash bug](https://github.com/advisories/GHSA-6746-99mh-37fc), so `package.json` overrides it with a fixed one.
- **The dashboard sends owner actions through the app's server,** which also pays the fees. A server that is down cannot pass on a freeze. One that is taken over can also change the page and steal the owner key. The signature works from any Stellar account, but the app offers no second route yet.
- **The app is for one person on one machine.** The owner key sits in the browser's storage, and whoever opens a new instance first creates its treasury. A password can encrypt the key there. It does not help against a page that was tampered with, because that page sees the password too.
- **Money history starts about a week back at most.** Stellar's servers forget older events, so the app saves what it has read.
- **The server asks [Frankfurter](https://frankfurter.dev) for exchange rates** from the European Central Bank, and sends nothing about the user. They only show what USDC is worth: no limit or transfer uses them.

## Repository

| Folder | Contents |
|---|---|
| [`smart-contract/`](smart-contract) | Treasury contract, its tests and the local bridge stand-in |
| [`backend/`](backend) | Agent, API and shared signing code |
| [`frontend/`](frontend) | Landing page, dashboard, and the documentation at `/docs`: a guide, the developer portal and the API reference |
| [`examples/`](examples) | Scripts that watch a treasury, export its payments and sign owner actions. The documentation shows the same files |
| [`scripts/`](scripts) | Demo, end-to-end run, copy of Circle's testnet contracts |
| [`document/`](document/README.md) | Development documentation, still an outline |

## Credits

- [solana-winternitz-vault](https://github.com/blueshift-gg/solana-winternitz-vault) (MIT) showed the way for quantum-safe vaults: store only a hash of the public key and keep no upgrade authority. No code was copied. It uses one-time signatures. An agent signs again and again, so this project uses ML-DSA.
- The landing page's look is inspired by [animejs.com](https://animejs.com/), with its own code, text and graphics. The 3D machine on both pages uses [Three.js](https://threejs.org) (MIT) and [anime.js](https://github.com/juliangarnier/anime) (MIT).
- The dashboard is built with [React](https://react.dev) (MIT) and Meta's [Astryx](https://github.com/meta/astryx) components (MIT), which are in beta, in a theme of its own. Its icons are from [Lucide](https://lucide.dev) (ISC), the money map uses [React Flow](https://github.com/xyflow/xyflow) (MIT), the chart uses [D3](https://d3js.org) (ISC) and the QR code comes from [uqr](https://github.com/unjs/uqr) (MIT).

## License

[MIT](LICENSE)
