# Quantum-safe cross-chain treasury agent

A USDC treasury on Stellar that obeys only post-quantum (ML-DSA-65) signatures, with an agent that keeps a wallet on Base topped up inside limits the contract enforces.

Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail).

## What it does

The treasury is a smart account: a contract that holds USDC and checks every signature itself, using the ML-DSA check added in Protocol 30. It knows two keys.

- **Owner key:** controls everything: limits, approved wallets, freezing, withdrawals and key changes. It belongs in the [signer app](#the-signer-app), not in a web page.
- **Agent key:** can only ask for a bridge transfer to a wallet the owner approved, within a limit per transfer, per day and in total outside Stellar. It cannot sign for the account, so whoever steals it cannot take the USDC directly, raise the limits or block the owner. It can also freeze the treasury, but not unfreeze it.

When the Base wallet runs low, the agent sends USDC through Circle's CCTP bridge. The dashboard shows how much money is behind quantum-safe keys and how much is outside, and has buttons that attack the live contract with the agent's real key.

## Who it is for

Teams that hold USDC on Stellar for the long term but pay for things on Base. They keep a small working balance there without giving a bot, or a future quantum computer, the keys to the rest.

## Status

Everything works on a local network that runs Circle's own contracts. On testnet, the treasury has sent USDC to Base through Circle's live bridge. **One part has not run there: the agent acting by itself.** Circle's fee API could not be reached from our network, so the [test script](scripts/e2e-testnet.ts) sent the transfer with the agent's key.

| Feature | State | How to verify |
|---|---|---|
| Treasury contract: ML-DSA signatures, limits, freeze, key changes | Working. The tests run Circle's own contract code from [`smart-contract/circle/`](smart-contract/circle) | `npm run check:contract` |
| Signer app for the owner key | Working on macOS. The Windows build has not been tried | [The signer app](#the-signer-app) |
| Owner withdrawals, also when a try seems to fail | Working on a local Stellar network | `npm run check` |
| Agent tops up the wallet, stops at every limit | Working on the local network | [Run the whole product](#test) |
| Automatic freeze: when a transfer lands that the agent did not make, the agent freezes the treasury | Working on the local network: about 2 to 6 seconds after a theft with the agent's real key. The freeze itself also ran on testnet | `npm run check` |
| Dashboard with owner controls and attack buttons | Working on the local network | [How to run](#how-to-run) |
| Bridge on the local network | Working. Circle's own contracts burn the USDC on a local Stellar network and mint it on a private copy of Base Sepolia. One part is ours: Circle's attesters sign with keys only Circle has, so [our own keys](backend/src/local.ts) sign there. The USDC is test money | [Run the whole product](#test) |
| Bridge through Circle on testnet | Working for the contract: 10 USDC burned on Stellar, 9.9 minted on Base Sepolia 5 seconds later. Circle kept 0.1 as its fee. Not run: the agent's own loop, see above | [Transactions](#on-stellar) |
| AI model picks the amount | Working: on 2026-12-23 `deepseek/deepseek-v4.1-flash-1214` made 6 of 6 decisions through OpenRouter, in 3 to 14 seconds each. When the model fails, a fixed rule decides. The contract's limits hold either way | Needs an `OPENROUTER_API_KEY` |
| Bringing money back from Base | Not built. The owner records returns by hand | |
| LayerZero, Axelar, mainnet | Not built | |

## On Stellar

On testnet since 2026-12-23. Every action is signed with ML-DSA-65, and the contract checks it.

| What | Contract ID or transaction hash |
|---|---|
| Treasury | [`CCDOIHQBL7NGXSWENTKVP53KU57MR4JOGGH5PUQJ5CUTN26ISUMSTBDN`](https://stellar.expert/explorer/testnet/contract/CCDOIHQBL7NGXSWENTKVP53KU57MR4JOGGH5PUQJ5CUTN26ISUMSTBDN) |
| Treasury created | [`c597b49fe7f3d1147562cac1fb0d4312e2b19fc5c6153093391b03ec87d22050`](https://stellar.expert/explorer/testnet/tx/c597b49fe7f3d1147562cac1fb0d4312e2b19fc5c6153093391b03ec87d22050) |
| Owner approves the Base wallet | [`cfa8b4a0492dccddd6d4d0709f913f26006aefd0dfa16503d0c29d5790e664a7`](https://stellar.expert/explorer/testnet/tx/cfa8b4a0492dccddd6d4d0709f913f26006aefd0dfa16503d0c29d5790e664a7) |
| Owner sets the limits | [`8074b6532fbf6b556d800f079beaa15d597847909a4c4a9e97d660cb2765853c`](https://stellar.expert/explorer/testnet/tx/8074b6532fbf6b556d800f079beaa15d597847909a4c4a9e97d660cb2765853c) |
| Owner freezes the treasury | [`072d2214906610a460163d1b78b506a13ba9243d068a78c013843c5937e741d8`](https://stellar.expert/explorer/testnet/tx/072d2214906610a460163d1b78b506a13ba9243d068a78c013843c5937e741d8) |
| Owner changes the agent's key | [`30b79b1cc54e91b030d8447c730d7432feab8c712197cb632f748567dc9393ee`](https://stellar.expert/explorer/testnet/tx/30b79b1cc54e91b030d8447c730d7432feab8c712197cb632f748567dc9393ee) |
| Owner unfreezes the treasury | [`659862198eab1fa8f243b0c35b3eda9be931c44e8a90d2bbc69ec12004ceede5`](https://stellar.expert/explorer/testnet/tx/659862198eab1fa8f243b0c35b3eda9be931c44e8a90d2bbc69ec12004ceede5) |
| Agent's key freezes the treasury | [`74b30b1f06b7745fd087a807b84136d5ef0598c24dbaa347a84d6996ddb45b41`](https://stellar.expert/explorer/testnet/tx/74b30b1f06b7745fd087a807b84136d5ef0598c24dbaa347a84d6996ddb45b41) |
| Owner unfreezes it again | [`aaba93c91ac974a18c566c80bcda8d8bc855fd6e87a42edf334a56429b854b83`](https://stellar.expert/explorer/testnet/tx/aaba93c91ac974a18c566c80bcda8d8bc855fd6e87a42edf334a56429b854b83) |
| Agent's key sends 10 USDC to Base | [`f0331e23deb25f9b8ec3449c24b9998526df598701f767dec6aa9149e92ee7ad`](https://stellar.expert/explorer/testnet/tx/f0331e23deb25f9b8ec3449c24b9998526df598701f767dec6aa9149e92ee7ad) |
| It arrives on Base Sepolia | [`0x9374dca88ffbdc67525f678307c7d9d650002fe62098630d89ddea6bfff76cde`](https://sepolia.basescan.org/tx/0x9374dca88ffbdc67525f678307c7d9d650002fe62098630d89ddea6bfff76cde) |

Treasury code there and here (SHA-256 of the wasm): `7b9031b04061364159cc3fcc3924c9dd83e4f1178cf6a0599dc98a3c5583b6b8`

## How to run

### With Docker only

Docker builds the contract and the dashboard, and runs the app next to its own private Stellar network and a private copy of Base Sepolia. The first start downloads several gigabytes. The copy reads from `sepolia.base.org` while it runs, so stay online.

```bash
git clone https://github.com/rade-nugroho/Stellar.git
```

```bash
cd Stellar
```

```bash
docker compose up --build
```

If port 4000 is taken, put `PORT=4001` in front. To start over, run `docker compose down`.

### Without building in Docker

You need macOS or Linux with:

- Docker, running, for the local Stellar network and the copy of Base
- Node.js 24.7 or newer
- Rust 1.91 or newer
- [Stellar CLI](https://developers.stellar.org/docs/tools/cli/install-cli) 30 (`brew install stellar-cli`)

Clone the repository as above, then:

```bash
npm run demo
```

To start over, stop the demo and delete `.local/local.json`.

### Then open <http://127.0.0.1:4000>

1. **Create the treasury** by connecting the [signer app](#the-signer-app) to `http://127.0.0.1:4000`. For a quick demo, the page can make a key in the browser instead.
2. **Approve the Base wallet** on the page, then in the signer app. The agent sends its first transfer within seconds.
3. **Spend 40 USDC**, twice, to pull the wallet under its floor and watch the agent refill it.
4. **Try to rob it** with the buttons at the bottom of the page.

### The signer app

A small desktop app (Tauri, in [`signer/`](signer)) that holds the owner key. **This is the recommended place for it.** The page only asks. The app shows in plain words what you would sign, worked out from the exact bytes, and signs when you click. The key stays in the macOS Keychain or the Windows Credential Manager. A key in the browser is for demos: whoever controls the page could take it.

You need Rust, Node.js and, on a Mac, Xcode's command line tools. The first build takes about four minutes.

```bash
cd signer && npx --yes @tauri-apps/cli@2 build --bundles app
```

```bash
open "target/release/bundle/macos/Treasury Signer.app"
```

On Windows, use `--bundles nsis` to make an installer. The app is not signed by Apple or Microsoft, so build it on the computer that will use it.

1. **Create a key** and write down the recovery code. If you lose both, nobody can move the money any more.
2. **Connect** to the server's address. If it has no treasury yet, this creates one that only your key controls.
3. Choose something on the page, then approve or refuse it in the app.

### Settings

All optional. To change one, copy `.env.example` to `.env.local`, which git ignores.

| Variable | Purpose | Default |
|---|---|---|
| `STELLAR_NETWORK` | `local` or `testnet`. Docker and `npm run demo` always use `local` | `local` |
| `BASE_WALLET` | Wallet on Base that the agent tops up | a burn address |
| `AGENT_FLOOR` | The agent acts below this many USDC | `50` |
| `AGENT_TARGET` | The agent fills up to this many USDC | `100` |
| `AGENT_INTERVAL_MS` | How often the agent looks | `5000` |
| `OPENROUTER_API_KEY` | **Secret.** Lets a deep agent pick the amount. `npm run demo` prefers a key your shell already exports | empty |
| `OPENROUTER_MODEL` | Which model | `deepseek/deepseek-v4.1-flash-1214` |
| `HOST`, `PORT` | Where the app listens | `127.0.0.1`, `4000` |

## Test

Contract tests, with real ML-DSA signatures:

```bash
npm run check:contract
```

Types, agent and withdrawal tests:

```bash
npm install && npm run check
```

The signer app:

```bash
cd signer && cargo test
```

The whole product on the local network. Start the demo without creating a treasury, then in a second terminal:

```bash
node scripts/e2e-local.ts
```

The product on Stellar testnet, with a new treasury. It needs the internet and about two minutes. Without USDC it tests everything but the bridge:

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

## Security

**This has had no professional audit, so do not put real money in it.** AI reviewers checked the contract, and a second round checked the fixes. They found no way to steal funds or to forge or reuse a signature. [SECURITY.md](SECURITY.md) says who can do what, what to do in an emergency and how to report a flaw.

### What is quantum-safe

Only the Stellar side: every order to move or manage the treasury's money needs an ML-DSA-65 signature, which the contract checks. These parts still use signatures that a large quantum computer could break:

- **Base:** the wallet there and everything it holds. The contract caps how much that can be.
- **Circle's attesters,** which confirm each bridge transfer (secp256k1).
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
| A withdrawal that landed but looked failed was paid again when the owner retried it | High | Fixed: the server writes each withdrawal down before it sends it. The same one again is held until Stellar says how the last try ended and the owner was told |
| The agent could cancel the owner's pending transactions, including a freeze. Both keys signed for the same account, and Stellar keeps one list of used nonces per account | Medium | Fixed: the agent no longer signs for the account. It signs a transfer that `bridge` checks itself, with its own sequence number and expiry |
| A return that was signed again after a failed send counted twice, which let more money out than the limit allows | Medium | Fixed: the owner signs the lifetime total, so the same total counts once |
| Approving a wallet did not extend how long the approval is stored | Low | Fixed |
| The first transfer made the contract's state bigger, so an owner transaction prepared just before it, such as a freeze, could be refused and had to be prepared again | Low | Fixed |
| The agent can make a withdrawal of the full balance fail by moving a tiny amount first | Medium | Open: freeze first, then withdraw. The agent cannot block a freeze |
| Each agent transfer replaces an allowance the owner gave Circle's contract by hand | Low | Open: freeze first |

Each fix has a test that failed before it.

### Known limits

- **The contract cannot see Base.** The cap is only right if the owner records returns honestly, from their own books.
- **The daily limit resets at midnight UTC,** so up to twice the limit can move around midnight.
- **There is no upgrade function.** If Circle replaces its bridge contract, the owner withdraws and creates a new treasury.
- **An owner signature stays valid for about five minutes,** even if sending it failed. Anyone who has it can still send it in that time, but only once.
- **The server's memory of withdrawals is a file in `.local/`.** If it is lost, look up the address before you repeat a withdrawal.
- **Circle may fail to deliver a transfer.** The dashboard says so. The money is not lost: anyone can finish it by passing Circle's message and attestation to `receiveMessage` on Circle's contract on Base. There is no button for that.
- **The dashboard sends owner actions through the app's server,** which also pays the fees. A server that is down or taken over can refuse to pass on a freeze. The signature works from any Stellar account, but the app offers no second route yet.
- **The app is for one person on one machine.** Whoever opens a new instance first creates its treasury.

## Repository

| Folder | Contents |
|---|---|
| [`smart-contract/`](smart-contract) | Treasury contract, its tests and Circle's own contracts to test against |
| [`backend/`](backend) | Agent, API and shared signing code |
| [`frontend/`](frontend) | Dashboard |
| [`signer/`](signer) | Desktop app that holds the owner key |
| [`scripts/`](scripts) | Demo, end-to-end run, copy of Circle's testnet contracts |
| [`document/`](document/README.md) | Development documentation, still an outline |

## Credits

- [solana-winternitz-vault](https://github.com/blueshift-gg/solana-winternitz-vault) (MIT) showed the way for quantum-safe vaults: store only a hash of the public key and keep no upgrade authority. No code was copied. It uses one-time signatures. An agent signs again and again, so this project uses ML-DSA.
- The dashboard's look is inspired by [qu.ai](https://www.qu.ai/), with its own code, text and graphics. It is built with [Three.js](https://threejs.org) (MIT) and [GSAP](https://gsap.com/licensing/) (GSAP's own free licence).

## License

[MIT](LICENSE)
