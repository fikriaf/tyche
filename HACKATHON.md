# Stellar Hacks: Full Orbit

Notes on the DoraHacks brief, condensed and paraphrased. Read on 2026-12-23.

- Details: https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail
- Ideas: https://dorahacks.io/hackathon/stellar-hacks-full-orbit/ideas
- Rules: https://dorahacks.io/hackathon/stellar-hacks-full-orbit/rules (updated 2026-12-09)

## At a glance

| | |
|---|---|
| Organizer | Stellar Development Foundation |
| Format | Virtual, open theme, no mandatory tech |
| Prize pool | $10,000, paid in XLM to the top 10 |
| Pre-registration | 2026-12-10 23:00 (UTC+7) |
| Submissions open | 2026-12-14 23:00 (UTC+7) |
| **Deadline** | **2026-12-30 03:00 (UTC+7) = 2026-12-29 20:00 UTC** |
| Tags | Blockchain, Soroban, Rust, DeFi, Payments, Stablecoins, AI Agents, ZK |
| Field on 2026-12-23 | 800 builds, 1,730 hackers |

## Theme

Year-end hackathon: build anything on Stellar, ideally using something that shipped in 2026.

Growth figures the organizers cite for 2026:

- Real-world assets: about $785M to over $5B
- Monthly payment volume: $1.8B (January) to $18.5B (October)

## What shipped in 2026

| Area | Names to know |
|---|---|
| Protocol upgrades (6) | X-Ray, Yardstick, Zipper, Adapter, Protocol 29, Bell. Added ZK-friendly crypto, smart-account delegated auth, quicker ledgers, post-quantum signature checks |
| Tokenized assets | SAFO, SWEEP, JQQQ |
| Stablecoins | New: USDT0, USDe, MGUSD, YLDS. Existing: USDC, EURC, PYUSD |
| Cross-chain | Axelar, Circle CCTP, LayerZero |
| Agent payments | x402 and MPP on mainnet; agent-oriented Stellar CLI commands |
| Privacy | Confidential Tokens library (audited), Stellar Private Payments (preview), Noir and RISC Zero verifiers |
| Oracles | New: RedStone, Pyth, Chainlink. Existing: Reflector |
| DeFi | Curve, Sushi, AXIS, Zenex, Templar, Blend v2.1 |
| Dev tooling | Smart Account Kit, OpenZeppelin Contracts v0.8, Stellar Registry, Scaffold Stellar, Stellar Skills, Raven MCP server |
| Wallets | Freighter is now Varial; MetaMask includes Stellar by default |

Versions and doc links are on the hackathon's Resources tab (not captured here).

## Submission checklist

- [ ] Public GitHub, GitLab or Bitbucket repo with all source code
- [ ] README covering purpose, audience and how to run it
- [ ] Unfinished or mocked parts disclosed
- [ ] Runs on Stellar testnet or mainnet
- [ ] Contract IDs or some transaction hashes included as proof
- [ ] "How to run" section in the README, or an `AGENTS.md`: setup, env vars (no secrets), single demo command. A live link is also accepted
- [ ] Every team member meets the [eligibility rules](#official-rules)
- [ ] Demo video (optional)

## Judging (100 points)

| Criterion | Points | What it tests |
|---|---|---|
| Working product | 30 | Builds, runs and matches the README |
| Innovation | 25 | New to Stellar, or a genuine twist |
| Market fit | 25 | A clear user who would really use it |
| Code quality | 20 | Other developers could rely on and extend it |

- Only work from the hackathon period is scored.
- Claims judges cannot verify are treated as not done.
- Working product breaks ties.
- Trying to game the judging means disqualification.

## Prizes

| Place | Prize |
|---|---|
| 1st | $3,000 |
| 2nd | $2,000 |
| 3rd | $1,250 |
| 4th | $1,000 |
| 5th | $750 |
| 6th to 10th | $400 each |

## Official rules

A summary, not a substitute: the Rules page is what binds you, and submitting means the whole team accepts it.

### Eligibility

Applies to every team member, both at entry and at payout:

- 18 or older, and an adult under local law
- Not a citizen of, located in or resident in Cuba, Iran, North Korea, Syria, Russian-controlled regions of Ukraine, or anywhere else under comprehensive US sanctions
- Not on, or controlled by someone on, a US, UN, EU or UK sanctions list
- Allowed to receive and hold crypto where they live
- Not SDF staff, the Stellar Hacks team, a judge, or their close family or household
- Not breaching an employer or other agreement by taking part

### Entry

- The DoraHacks countdown is the official clock. No late entries.
- Judges look at the repo as it stood at the deadline.
- Work must be original, or use third-party material within its license.
- No leaked secrets or keys, malware, or anything built to harm users.
- One prize per project.

### What gets a project disqualified

- Hidden or misleading content aimed at swaying the evaluation
- Fake or borrowed on-chain evidence
- Multiple accounts
- Plagiarism, misrepresentation, fraud or harassment

### If you win

1. The project names one payee, who receives the full prize and shares it with the team.
2. The payee passes a Didit identity check: government photo ID, live selfie and watchlist screening.
3. The payee supplies a Stellar address they control and any tax form requested (W-9 for US persons, W-8BEN for others). Exchange addresses need the right memo.
4. All of this is due **within 14 days of notice**, or the prize is forfeited.

Payment is in XLM at the market rate on the day it is sent, normally within 30 days. Taxes are the winner's responsibility.

### Rights and risk

- You keep ownership and choose the license. SDF and the organizer may show and describe the project for promotion.
- Submissions are public, and others may build similar ideas.
- You carry the risk of what you deploy, mainnet included, and indemnify the organizers against claims over your submission.
- The rules can change; changes apply once posted.

## Ideas

Suggestions only. The organizers favor a small project that works over an ambitious one left incomplete.

### 🟢 Mild: focused builds

| Idea | Gist | Tech |
|---|---|---|
| Price guard | Contract returning the median of 2-3 oracles, rejecting stale or divergent prices | Reflector, RedStone, Chainlink |
| Deposit from any chain | One-step USDC onboarding from another chain | Circle CCTP |
| No seed phrase, no fees | Passkey signup and sponsored transactions inside an app with existing users | Smart accounts |
| Paid API, choice of dollar | Paywalled endpoint settling in something other than USDC | x402, EURC, USDT0 |
| Name it and prove it | Reproducible contract build with a verified-source badge | Stellar Registry |

### 🟡 Medium: larger builds

| Idea | Gist | Tech |
|---|---|---|
| Agent wallet with limits | Agent spending capped by daily budget and merchant allowlist | Smart accounts, x402, MPP |
| CLI checkout | Plugin for paying paid endpoints from the terminal | Stellar CLI, x402, MPP |
| Tokenized assets in DeFi | Borrow against, or exit, tokenized funds and treasuries; largely untapped today | Blend, Templar, Curve, AXIS |
| Agent payments dashboard | Index and chart x402/MPP activity, which public trackers miss | x402, MPP |
| Yield router | Shift funds between vaults and pools by live rate, with risk labels | DeFindex, Blend, Spectra |

### 🟠 Spicy: more moving parts

| Idea | Gist | Tech |
|---|---|---|
| Quantum-safe account | Smart account checking ML-DSA signatures | Protocol 30 |
| Confidential token wallet | In-browser proofs, balance tracking, auditor view key | Confidential Tokens |
| Fleet upgrade | Factory that upgrades all its instances together | Protocol 28 shared executables |
| Million deposit addresses | Per-user deposit addresses on one contract | Muxed contract addresses |

### 🔴 Wild: moonshots

| Idea | Gist | Tech |
|---|---|---|
| A missing market | Prediction market, options venue or collateralized stablecoin, with oracle safeguards | Oracles |
| Pay per token | Streaming AI inference payments, metered by time or token | MPP payment channels |
| Cross-chain treasury agent | Agent moving funds across chains within a human-set policy | CCTP, LayerZero, Axelar |

### Crowded categories

Still eligible, but originality is judged against the many existing versions:

- Shielded pools and mixers
- x402 paywalls
- Agent registries and marketplaces
- ZK KYC gates
- Proof-of-reserves demos
- Battleship and poker clones

## Support

- Telegram: https://t.me/+xbR70co9lYU1YmQx
- Discord: https://discord.gg/stellardev
- Scam warning: staff never open a DM asking for keys, seed phrases or payment.
