# Security

This is a hackathon project. **It has had no professional audit. Do not put real money in it.**

## Report a vulnerability

Use GitHub's private form: the **Security** tab of this repository, then **Report a vulnerability**. Please do not open a public issue first. Say what an attacker gains, and add the steps or a failing test.

Test only on your own copy, on a local network or on testnet. There is no bounty.

## Who can do what

The money is USDC, held by the treasury contract on Stellar. This is the worst case when one part is taken over, with the default limits (100 USDC per transfer, 250 per day, 400 outside Stellar at once). If you use the agent's purse, add what is in it.

| Taken over | Worst case | What stops more |
|---|---|---|
| Owner's key | Everything is gone | Nothing. Keep it in the signer app |
| Computer with the signer app | Everything is gone | The system's keychain, as long as the computer itself is clean |
| Agent's key | Up to 250 USDC a day and 400 in total goes to a wallet the owner approved, a tenth of it at most as bridge fees. Around midnight UTC that can be all 400 at once | The contract. This key can't add a wallet, raise a limit or sign for the account. The server freezes the treasury when it sees a transfer that it did not make. That took 2 to 6 seconds in tests, so it stops the following days, but not a thief who takes the whole day's limit at once |
| Agent's key, with a purse | Also what is in the purse, but only to payees the owner approved: at most 1 USDC per payment and 5 a day by default, or 10 around midnight UTC | The purse contract. The freeze of the treasury stops the purse too, but the server does not notice a theft from the purse |
| Sign-in password | Someone sees the balances and payments, can put a request into the signer app, can prepare a new agent key, and can make the agent open public `https` addresses and buy from an approved payee, inside the purse's limits. They can also change the password, which locks you out of the dashboard until you [reset it](README.md#signing-in) | The contract. Every request still needs the owner's signature, and the signer app says what it does before you sign. The signer app keeps working and can freeze |
| Server | The same as the agent's key, because it holds the agent's key, and without the automatic freeze. The key that pays the fees is there too. Without fees neither the server nor the page can freeze. It can also hold back what the owner signed and show wrong numbers | The signer app builds its text from the bytes it signs, so the server can't disguise a request. A signature pays at most once. But a server that lies about a failed withdrawal can make you sign a second one, so look up the address first |
| A web service the agent pays | The price of what the agent asks for, without delivering it. It can't take more than the offer that was checked, or take it twice | Approve only payees you trust. Limits per payment and per day |
| AI model that picks the amount | A lower or higher amount, inside a range that the server's fixed rule works out. It can also write a false reason, which the page shows | It has three tools and none takes an address. The run ends when it asks for anything else or for too much, and then the fixed rule decides |
| AI model that explains the books | A false explanation, such as calling a deposit a profit. It can't show a figure that is not in the books | The figures stand next to the text and come from the network. The model has no tools, and nothing acts on what it writes |
| Web page, with the owner's key in the browser | Everything is gone | Nothing. That mode is for demos |
| Circle's bridge contract | Each transfer the agent makes, inside the limits | The allowance covers one transfer and ends with the same ledger. One that you give it by hand is not covered by that |
| Circle as the issuer of USDC | The balance is frozen, for the owner too. Circle can't take it back: that feature is off today for its USDC on Stellar | Nothing. This is true for all USDC |
| A wallet on another chain | What it holds | `max_exposure`, if the owner records returns honestly |

## Thieves who don't break the contract

They come through a browser extension, a copy of the page, a hijacked package or a fake job offer. [`document/mitre`](document/mitre/README.md) lists those ways in the terms of MITRE D3FEND and ATT&CK, with the test for each defence and what is left. In short:

- **Use the signer app.** With the owner's key in the browser, any extension that may read the page can take everything.
- **Fill in the missing characters from your own wallet.** The app leaves them out so that a swapped address can't be signed by habit.
- **Compare the treasury's address** on the page with the one in the signer app before you send money to it.
- Keep the signer app on a computer where you don't run programs from strangers.

## What is quantum-safe and what is not

Safe against a quantum computer, as far as ML-DSA-65 (FIPS 204) is: every order to move or manage the treasury's money. The contract stores only hashes of the public keys.

Not safe, and not in our hands:

- USDC on other chains, and the keys of those wallets.
- The keys that Circle signs bridge messages with, and the keys that control USDC itself.
- Stellar's validators, which sign with Ed25519.
- The account that pays the transaction fees (Ed25519). It has no rights over the treasury.

## Rules the contract keeps

Each has a test in [`test.rs`](smart-contract/treasury/src/test.rs), run with real ML-DSA signatures and Circle's own contract code.

| Rule | Test |
|---|---|
| Only the owner's key signs for the account, and only for this treasury | `agent_cannot_sign_for_the_account`, `forged_and_altered_owner_signatures_fail`, `an_owner_signature_for_another_treasury_fails` |
| A transfer signature works once, in order and in time | `a_transfer_signature_works_once_in_order_and_in_time` |
| No limit can be passed, not even by overflow | `limits_are_inclusive_and_enforced`, `huge_policy_values_cannot_overflow_into_success` |
| Circle is told exactly what to pay and to whom | `circle_is_told_exactly_what_to_pay_and_to_whom` |
| When Circle refuses, nothing changes: no money, no limit, no sequence number | `a_refusal_by_circle_changes_nothing` |
| The agent can't spoil a withdrawal of everything, and only the owner can sign one | `the_agent_cannot_spoil_a_withdrawal_of_everything`, `only_the_owner_withdraws_everything_and_only_when_there_is_something` |
| An allowance the owner gave by hand is not replaced or used up | `a_transfer_leaves_the_owners_allowance_alone` |
| A hijacked bridge contract gets no more than the transfer | `a_hijacked_circle_contract_gets_no_more_than_the_transfer` |
| The agent's key can freeze but not unfreeze, and that gets in the way of nothing the owner signed | `the_agent_can_freeze_but_only_the_owner_unfreezes`, `a_freeze_by_the_agent_does_not_get_in_the_owners_way`, `forged_and_altered_freezes_fail` |
| The agent can't block a freeze | `the_agent_cannot_cancel_the_owners_freeze` |
| The same return, signed twice, counts once | `a_retried_return_counts_once` |

The limits, the bookkeeping, the sequence numbers and the freeze are also proven, for every input and any sequence of calls, with Kani and Lean ([`smart-contract/verify`](smart-contract/verify/README.md)). The proofs are about the contract's source and a model of it. They assume that the signature checks, Stellar and Circle's contracts work as they should. A random test compares the model with the built contract. The proofs are no replacement for an audit.

The agent's purse is a contract of its own, with its own tests ([`test.rs`](smart-contract/purse/src/test.rs)), run with real ML-DSA signatures and the real treasury contract. It has no proofs, and the reviews in the README did not cover it.

| Rule | Test |
|---|---|
| The agent signs for one plain USDC transfer and nothing else, not even next to or below one | `nothing_but_one_plain_transfer_is_signed_for`, `a_payment_cannot_carry_another_order_below_it`, `an_allowance_never_comes_from_the_agent` |
| Only approved payees are paid, within the limits | `only_approved_payees_are_paid`, `limits_are_inclusive_and_enforced`, `zero_negative_and_huge_amounts_fail` |
| Only the owner gives orders, and the agent can't cancel them | `only_the_owner_gives_orders`, `the_agent_cannot_cancel_what_the_owner_signed` |
| A payment signature works once, in time, for this purse | `a_payment_signature_works_once_in_time_and_only_for_what_it_says`, `only_the_agents_key_pays_and_only_with_its_own_kind_of_signature` |
| A freeze or a new agent key in the treasury counts in the purse at once | `a_freeze_of_the_treasury_stops_the_purse_too`, `a_new_agent_key_retires_the_old_one_here_too` |

The server keeps two more. It opens no address on a private network for the agent, follows no redirect, and never pays twice for one request ([`x402.test.ts`](backend/test/x402.test.ts)). And a withdrawal is written down before it is sent. The same amount to the same address is held until Stellar says how the last try ended and the owner was told, also when one of the two was "everything" ([`withdraw.test.ts`](backend/test/withdraw.test.ts)). For both it asks which signatures the network has used up, because others can send what we signed in a transaction of their own.

The model was also attacked on purpose ([`injection.test.ts`](backend/test/injection.test.ts)). With the real `deepseek/deepseek-v4.1-flash-1214`, instructions planted in its data or in a message were followed 0 of 46 times. A false system prompt, which only a hacked server can send, made it lie in 2 of 5 tries. No USDC could go to another wallet in any of them. Those tries are from when there was one wallet. With several, the server's fixed rule picks the wallet, the model's tools take no address or chain, and tests with a scripted model check that.

## Signing in

Signing in decides who may look and ask. It is no part of what protects the money: the contract does not know about it.

- **Every route needs a session** except the six that open one. One check in front of all of them says so, and [`account.test.ts`](backend/test/account.test.ts) goes through every route.
- **The first sign up takes a one-time code** of 80 random bits that only the server's log shows. After that there is no second sign up.
- **Passwords** are stored with scrypt (64 MB, a salt of their own), in `.local/<network>-account.json`, which only the server's user can read. They have 12 to 256 characters.
- **A session** is a random 256-bit token in a cookie that scripts can't read and other sites can't send. The server keeps only its hash, in memory. It ends after a day without use, after a week, at sign out, when the server restarts, and in every other browser when the password changes.
- **Guessing:** after five wrong passwords an address waits a minute per try. A browser that signed in before has a count of its own, and the owner key none, so a stranger's guesses don't lock you out there. A new browser behind the same address does wait.
- **The owner key signs in** with a context string of its own (`quantum-safe-treasury-v1/sign-in`), over a challenge that works once, for a minute and only for that server's address. The server takes only its own address, `localhost` or the name in `HOST`, so another server can't pass a sign-in on. The contract refuses such a signature, and an owner's order does not sign in.
- **A freeze needs no session,** so that a lost password never delays it. The server passes on a freeze that the owner signed and that Stellar still takes. It passes on nothing else without a session: signatures that were used are public, and sending an old one again could make a new freeze look done.

With [a team](README.md#a-team), Supabase Auth keeps the people and their passwords:

- **The browser never talks to Supabase.** This server asks it, and gives out sessions of its own. It takes no token of Supabase's, so Supabase needs no address on the internet.
- **Someone's role is in `app_metadata`,** which only the service key can write. Whoever is in Supabase without a role has no access here. Nobody can be invited while sign-ups are open there, because a stranger could sign up with the invited address first. Don't open them later either.
- **Viewers may only read,** and can't see the team. The same check in front of all routes says so, and [`team.test.ts`](backend/test/supabase/team.test.ts) goes through every route that changes something.
- **A session ends** at once with a new role, a new password or a removal here, also when Supabase's answer is lost, and a sign-in that was under way opens nothing. It ends within a minute when someone is shut out or loses the role in Supabase itself. A password that is changed there ends no session here. While Supabase does not answer, sessions go on for five minutes. The owner's key signs in without Supabase, a freeze needs no session, and the agent and its alarm don't need Supabase at all.
- **A link for a password is a password.** Whoever opens it first gets in, so send it in a private message. It works once, and a newer one replaces it. It is behind a `#`, which browsers don't send to any server.
- **Admins trust each other.** One can make a link for another's password and sign in as them. Nobody can change their own role, so one admin is always left.
- **Guessing** is counted per address, and a browser's own count is good for one person. Someone with an account gets no more guesses at the others than a stranger. A refusal takes half a second, whether the address has an account or not. Made-up links are counted the same way.
- **`SUPABASE_SERVICE_KEY` opens the dashboard for whoever has it,** and so does Supabase's database. That person sees everything and can ask for changes, but can't move money.

The server writes down who signed in and who changed what, in a [file of its own](document/risks.md#the-activity-file). [Risks and controls](document/risks.md) lists what is open. [Privacy](document/privacy.md) says what is kept about people, and what stays after someone is removed.

What it does not protect against: someone who controls the server or its files, someone who reads your traffic because the server is reached over plain http, and a page that was tampered with.

## Known limits

- **The contract can't see other chains.** `max_exposure` is only right if the owner records returns from their own books. A total that is too high can't be lowered: reduce `max_exposure` by the difference. A total the contract refused as too high can still count within five minutes, if the agent sends enough in between.
- **The daily limits start again at midnight UTC,** so up to twice the limit can move around midnight.
- **Withdrawing everything takes what is there when it lands.** If you sign it twice, the second one also sends what came in since.
- **An allowance you give Circle's bridge by hand stops the agent** until it is used or runs out.
- **One key is the owner.** There is no multisig, no waiting time for large withdrawals or new limits, and no second recovery key.
- **The agent believes one server per chain and Circle's API.** It reads the newest block, five blocks back on Ethereum, ten on Polygon and the last final one on Solana. A wrong answer makes it send too much or nothing, inside the limits. No limit uses a price.
- **All wallets share the limits.** Someone with the agent's key can send everything they allow to one of them, and leave the others empty. An approval counts for one address on one chain, also when you own the same address elsewhere.
- **A wallet that you take out of the settings stays approved** until you remove it. The dashboard lists such wallets under Rules. Money that was on its way still arrives there.
- **Two older treasuries on testnet have no `withdraw_all`** ([README](README.md#on-stellar)). Freeze them, then withdraw the balance with a plain transfer. A contract can't be upgraded: a fix needs a new treasury.
- **The server's memory of withdrawals and web payments is a file in `.local/`.** If it is lost, look up the address before you repeat one.
- **The automatic freeze needs the server.** It does not work while the server is down. It does not wait for another chain, a web service or the model. Two servers with one key, or an old backup of `.local/`, set it off by mistake.
- **A freeze signature works for about five minutes.** Until then anyone can send it again after you unfreeze. Changing the agent's key ends that.
- **The signer app can't know which contract is the purse.** The server names it, and the app shows the address. An order for a false purse does nothing to the treasury. Money sent to a false purse is lost, so a hacked server could try that: compare the address with one you know before you fund it.
- **The server chooses the purse's first limits,** 1 USDC per payment and 5 a day. The owner signs only later changes. Until then they protect against a stolen agent key, not against a hacked server: look at them before you fund the purse.
- **Send only USDC to the purse.** Its owner can take back all of that, but no other token and no XLM.
- **A payment that was taken without an answer is lost.** x402 has no refund. The page says "Paid, nothing came back".
- **A payment signature lives as long as the service asks, at most five minutes.** Until then the service can still take it, also after an error.
- **There is no upgrade.** If Circle moves its bridge, or ML-DSA-65 is no longer enough, withdraw and create a new treasury.
- **A burn that Circle does not deliver** stays unpaid until someone delivers it on the other chain. If Circle bans the wallet there, nobody can.
- **Approve wallets only with the page or the signer app.** They refuse a chain they don't know and an address in another chain's format. The contract accepts any 32 bytes, because it does not know every chain's format. The EVM chains share one format, so compare the chain's name too.
- **A Solana address has no checksum.** The owner approves the wallet's USDC token account, which the dashboard shows next to the wallet. The signer app can't work out whose account it is, so compare it with an explorer before you sign.
- **Changing the owner's key needs a script.** The contract can do it, but neither app has a button.
- **Signing in has no second factor.** Without a team there is one account, and people who share it can't be told apart. Wrong passwords are counted in memory, so a restart forgets them.
- **The server does not speak https.** If you must reach it from another computer, put a proxy with https in front that keeps the `Host` header, and set `DOMAIN` to its name ([Deployment](document/deployment.md#on-a-server)). With `DOMAIN` set, the server believes the proxy about who asks, so nobody else may reach its port.

## In an emergency

**You don't recognise a transfer, or the server may be hacked:**

1. Freeze transfers, unless the page says that the server already did. If you can't sign in, press **Freeze transfers** in the signer app: it needs no password.
2. Clean the server first. A new agent key made on a hacked server is stolen too. A new one has to be given the treasury's address by hand, in `.local/<network>.json`.
3. Change the agent's key. Signatures by the old key stop working at once.
4. Unfreeze.

An owner signature that was never used works for about five minutes, even if sending it failed. So if you signed an unfreeze or new limits just before you froze, whoever has that signature can undo the freeze. Changing the agent's key makes that harmless. Look at the page again after five minutes.

If the page can't freeze because the account that pays the fees is empty, send XLM to that account. Its address is `sponsor` in `/api/state`, which opens in a browser that is signed in.

**The server is gone, or you can't trust it:** you don't need it. With the owner key and nothing else, [`examples/alone.ts`](examples/alone.ts) asks Stellar directly:

```bash
node examples/alone.ts <key file> <treasury> withdraw-all <Stellar address>
```

`look` and `freeze` work the same way. The key file is the backup from the page, or a text file with the recovery code of the signer app. The treasury's address is in the signer app. Write it down somewhere else too. The receiving account has to be able to take USDC. Money in the purse stays there: this script does not take it back.

**You may have lost control of the owner's key:** freeze, then withdraw everything to an account with a new key, before someone else does. The treasury can't be saved by waiting.

**Circle has frozen the balance:** nobody can move it, the owner included. Only Circle can undo that.
