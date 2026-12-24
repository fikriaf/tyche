# Risks and controls

What can go wrong with a Tyche server, what stands against it, and what is open. We used ISO/IEC 27001:2022, the standard for managing information security, as a checklist, and the criteria for SOC 2. **This is a self-assessment by the project. Tyche is not certified, nobody from outside has audited it, and a certificate would be for an organization, not for code.**

**In scope:** this repository, the image that its `Dockerfile` builds, and a server that runs it as [Deployment](deployment.md#on-a-server) says. **Not in scope:** the computer below it, Supabase, Circle, Stellar and the other chains.

## Risks

Likelihood and impact are our own judgement, for a server on the internet with test money.

| Risk | Likelihood | Impact | What stands against it | What is left |
|---|---|---|---|---|
| The owner's key is stolen or lost | Low | All the money | The key stays in the signer app and the system keychain, with a recovery code. No server ever has it | One key is the owner. No second person has to agree |
| The server is taken over | Low | The agent's limits, and what the page shows | The contract checks every order. The signer app shows the exact order, and the owner fills in part of the address | Money up to the limits can go to approved wallets only |
| The agent's key is stolen | Low | The agent's limits | The same limits. An alarm freezes the treasury within seconds | The alarm needs the server |
| Someone gets in with another's password | Medium | They see everything and can ask for changes | Slow guessing, roles, sessions that can be ended | **No second factor** |
| Someone in the team does harm and denies it | Low | Wrong requests, people let in or removed | The activity file names who did what, by their id | Whoever controls the server can change the file |
| A package brings harmful code | Medium | The server | Packages wait two weeks, exact versions, no install scripts, images fixed by hash, alerts by GitHub | A flaw that nobody knows yet |
| Bad code gets into `main` | Low | Everyone who builds from it | `main` takes only pull requests with green tests, from admins too | **Nobody else has to look.** Whoever opens a pull request can merge it |
| The server is lost | Medium | The agent stops | The money is on Stellar, and the owner takes it out [without the server](../SECURITY.md#in-an-emergency). `scripts/e2e-lost.sh` does that on a local network | The purse's money has no such script. A new server needs a new agent key, signed by the owner |
| Personal data leaks | Low | Email addresses of the team | See [Privacy](privacy.md) | No plan for whom to tell |

## Controls

Only those that a project like this can show something for. The others in Annex A need an organization: its people, rooms, contracts and policies.

| Control | State | Where |
|---|---|---|
| Access, roles and rights (5.15, 5.18, 8.2, 8.3) | Done | [SECURITY.md](../SECURITY.md#signing-in) and `mayAsk` in [`account.ts`](../backend/src/account.ts) |
| Safe sign-in (8.5) | Partly: no second factor | [SECURITY.md](../SECURITY.md#signing-in) |
| Cryptography (8.24) | Done: ML-DSA-65 on Stellar. The other chains and https are not quantum-safe on their own | [Architecture](architecture.md) |
| Logging (8.15) | Done for what people change. Reading is not written down | [`activity.ts`](../backend/src/activity.ts) |
| Watching (8.16) | Partly: theft alarm and a health check. Nobody is called when they go off | [Architecture](architecture.md#when-someone-else-uses-the-agents-key) |
| Known flaws (8.8) | Done: GitHub's alerts for packages and secrets. The image has no serious known flaw that has a fix, scanned on 2026-12-24 | Below |
| Configuration (8.9) | Done for the image. The container's limits are up to whoever runs it | [Deployment](deployment.md#on-a-server) |
| Safe development and tests (8.25, 8.28, 8.29) | Done: tests, proofs of the contract, and reviews whose findings are public | [README](../README.md#findings) |
| Changes and access to the code (8.4, 8.32) | Partly: since 2026-12-24 `main` takes only pull requests with green tests. No review is required | [The rule](https://github.com/rade-nugroho/tyche/rules) |
| Suppliers and cloud services (5.19 to 5.23) | Partly: listed, without contracts | [Privacy](privacy.md#who-gets-data) |
| Incidents (5.24 to 5.28) | Partly: steps for the money, and a private way to report flaws. No plan for people's data | [SECURITY.md](../SECURITY.md#in-an-emergency) |
| Backup and recovery (8.13, 5.30) | No backup, on purpose: the money needs none, and an old copy of `.local/` sets off the alarm. The way out without a server is tested | [SECURITY.md](../SECURITY.md#known-limits) |
| Deletion (8.10) | Partly | [Privacy](privacy.md#what-is-kept) |

## If someone asks for SOC 2

SOC 2 is a report by an independent accountant about a company that runs a service. **There is none for Tyche, and there can't be one for code alone.** Whoever offers Tyche as a service would be the one to ask for it. A report on a period (Type II) needs months of evidence, and this project started on December 23, 2026.

Where this project stands against the [Trust Services Criteria](https://www.aicpa-cima.com/news/article/aicpa-proposes-update-of-soc-2-r-trust-services-criteria-to-enhance-the-relevance-usability-and-value-of-cpas-reports) of 2017. New ones are proposed for the end of 2027.

| Criteria | Evidence there is | What is missing |
|---|---|---|
| Access (CC6.1 to CC6.3) | Roles, invitations, sessions that end at once with a removal, and [tests](../backend/test/supabase/team.test.ts) of all that | A second factor. A regular look at who still needs access |
| Changes (CC8.1) | Since 2026-12-24 GitHub refuses a change to `main` without a pull request and green tests | **A second person.** None of the first 13 merged pull requests has a review, and before the rule one change went into `main` without a pull request |
| Risks (CC3) | This page | Someone who goes through it again, with a date |
| Watching (CC7.1 to CC7.3) | Alerts by GitHub, the theft alarm, the health check, the activity file | Someone who is called, and who reads the file |
| Incidents (CC7.4, CC7.5) | Steps in [SECURITY.md](../SECURITY.md#in-an-emergency), and a recovery that is tested | Practice with the people who would do it, and a plan for leaks of personal data |
| Recovery (A1.2, A1.3) | `scripts/e2e-lost.sh` | How long the service may be down, decided by whoever runs it |
| Suppliers (CC9.2) | [Who gets data](privacy.md#who-gets-data) | A look at each supplier's own report, and contracts |
| Right amounts (PI1) | Proofs of the contract, and limits that it enforces | |
| Company, people, training (CC1, CC2, CC5) | | Everything. These are not in a repository |

## The activity file

`.local/<network>-activity.jsonl` has one line for each sign-in, each change and each request that people make, also the ones that failed. It names people by their id in Supabase, and the owner's key or the only account by that. There are no passwords, codes, links or signatures in it. When an address has used up its free tries at a password, that address is written down. At one megabyte the file becomes `.old`, and the one before that is deleted.

```bash
docker exec <container> cat .local/testnet-activity.jsonl
```

## Scan the image yourself

```bash
docker build -t tyche . && trivy image --severity HIGH,CRITICAL --ignore-unfixed tyche
```

Without `--ignore-unfixed` it lists flaws in Debian's own packages that Debian has not fixed. The app does not call those programs.

## Open

In the order in which they matter. Whoever takes one writes a name and a date next to it.

| What | Who can do it | By when |
|---|---|---|
| Require one review from someone else before a merge into `main`. The rule for pull requests and green tests is in place | An admin of the repository on GitHub | |
| A message to someone when the alarm goes off or the health check fails | The project | |
| A second factor for signing in | The project | |
| Whom to tell when personal data leaks, and how to reach whoever runs the server | Whoever runs the server | |
| A script that takes the purse's money back without a server | The project | |
| An audit by professionals, before any real money | The project | |
