# Architecture

A treasury on Stellar holds USDC. An agent keeps wallets on other chains filled from it, one per chain, inside limits that the contract enforces. The owner's post-quantum key decides everything else.

| To learn | Read |
|---|---|
| What the parts are and who talks to whom | [Overview](#overview), [Code map](#code-map) |
| How money leaves, and who has to sign | [The contract](#the-contract) |
| What happens, step by step | [Signing in](#signing-in), [Setup](#setup), [Owner actions](#owner-actions), [Agent loop](#agent-loop), [Withdrawals](#withdrawals), [Paying on the web](#paying-on-the-web) |
| What each part may do, and what happens when one fails | [Trust boundaries](#trust-boundaries) |
| Why it is built this way | [Decisions](#decisions) |

## Overview

```mermaid
flowchart LR
    subgraph computer["Owner's computer"]
        page["Dashboard<br/>in the browser"]
        app["Signer app<br/>owner's key"]
        subgraph process["Server: one Node.js process"]
            api["JSON API and<br/>built web pages"]
            loop["Agent loop<br/>agent's key"]
            file[(".local/#lt;network#gt;.json")]
        end
    end
    subgraph stellar["Stellar"]
        treasury["Treasury contract"]
        usdc["USDC contract"]
        circle["Circle's bridge contract"]
        purse["Purse contract<br/>(optional)"]
    end
    service["Paid web service<br/>and its facilitator"]
    subgraph base["Each other chain, such as Base"]
        mint["Circle's contracts"]
        wallet["Wallet"]
    end
    iris["Circle's API"]
    model["AI model<br/>(OpenRouter, optional)"]

    page -->|"reads state, leaves requests"| api
    app -->|"reads requests, sends signatures"| api
    api --- file
    loop --- file
    api -->|"what the owner signed"| treasury
    api -->|"withdrawal the owner signed"| usdc
    loop -->|"bridge, freeze"| treasury
    treasury -->|"approve"| usdc
    treasury -->|"burn"| circle
    circle -.->|"message"| iris
    iris -.->|"signs and delivers"| mint
    mint -->|"mint"| wallet
    loop -->|"fee, arrivals"| iris
    loop -->|"balance"| wallet
    loop -->|"how much?"| model
    api -->|"payment signed with<br/>the agent's key"| service
    service -->|"sends the payment"| usdc
    usdc -->|"may this leave?"| purse
    purse -->|"agent's key? frozen?"| treasury
```

The server sends its transactions to Stellar one at a time. The fee payer, an ordinary account without rights in the treasury, pays for every treasury call.

### Components

| Part | Folder | Responsibility | Stack |
|---|---|---|---|
| Smart contract | `smart-contract/` | Holds the USDC, checks every signature and enforces the limits | Rust, soroban-sdk 30 |
| Backend | `backend/` | One process: the agent, a JSON API and the built web pages. Pays the network fees | Node.js, TypeScript without a build step, Stellar SDK, Deep Agents JS |
| Frontend | `frontend/` | Landing page, dashboard and the documentation at `/docs` | React, Astryx, Vite, three.js |
| Signer app | `signer/` | Holds the owner's key. Shows what a request does and signs it | Rust, Tauri |
| Proofs | `smart-contract/verify/` | Proves the contract's rules | Kani, Lean |

### Main flow

The owner decides once, then the agent works inside that decision.

```mermaid
sequenceDiagram
    actor Owner
    participant App as Signer app
    participant Server as Backend with the agent
    participant Treasury as Treasury (Stellar)
    participant Circle as Circle CCTP
    participant Base as Wallets on other chains
    Owner->>Server: Approve this wallet (dashboard)
    App->>Server: Reads the request
    App->>Owner: Shows it in plain words
    Owner->>App: Yes
    App->>Server: ML-DSA signature
    Server->>Treasury: set_destination
    loop Every 5 seconds
        Server->>Base: Read each balance
        Server->>Treasury: Read limits and usage
    end
    Note over Server: One below its floor: choose an amount
    Server->>Treasury: bridge, signed with the agent's ML-DSA key
    Note over Treasury: Checks signature, number, freeze, wallet and limits
    Treasury->>Circle: Burn USDC
    Circle->>Base: Mint USDC
```

A withdrawal takes the first half of this path: the owner signs a USDC `transfer` and the server passes it on.

## Code map

The main files and what they import. Helpers, and some imports of `treasury.ts`, are left out.

```mermaid
flowchart TD
    subgraph fe["frontend/src"]
        landing["landing.ts"] --> machine["machine.ts<br/>3D vault"]
        dashboard["dashboard.tsx"] --> pages["pages.tsx, overview.tsx,<br/>flow.tsx, options.tsx, you.tsx"]
        pages --> fetreasury["treasury.ts<br/>API client, owner's key"]
        pages --> vault["vault.tsx"] --> machine
        docs["docs.tsx"] --> guide["docs/guide.tsx"] --> refill["docs/refill.tsx"]
    end
    subgraph be["backend/src"]
        server["server.ts<br/>API, agent loop, saved state"]
        server --> agent["agent.ts<br/>AI model, theft check"]
        agent --> rule["rule.ts<br/>fixed rule"]
        server --> chain["chain.ts<br/>Stellar RPC"]
        server --> remote["remote.ts<br/>other chains and Circle's API"]
        server --> history["history.ts<br/>money in and out"]
        server --> guard["guard.ts<br/>what to refuse"]
        server --> account["account.ts<br/>account, sessions, guessing"]
        account --> shared
        server --> local["local.ts<br/>local network only"]
        server --> rates["rates.ts<br/>exchange rates"]
        server --> x402["x402.ts<br/>buys on the web"]
        server --> shop["shop.ts<br/>test shop, local network only"]
        shop --> chain
        history --> chain
        local --> chain
        shared["treasury.ts<br/>calls, signatures, texts"]
        rule --> shared
        chain --> shared
        server --> shared
    end
    subgraph si["signer/src"]
        main["main.rs<br/>commands, keychain"] --> client["client.rs<br/>server, pairing"]
        client --> signing["signing.rs<br/>texts, signatures"]
    end
    fetreasury --> shared
    refill --> rule
    signing -.->|"same calls and texts,<br/>tested with calls.json"| shared
```

- `backend/src/treasury.ts` builds and signs every treasury call. The server, the dashboard and the scripts in `examples/` use the same file.
- The signer app has its own version in Rust. `signer/src/calls.json` holds calls with their texts, and the tests of both sides check that they match.
- `rule.ts` needs only `treasury.ts`, so the documentation at `/docs` runs the real rule in the browser.

## The contract

[smart-contract.md](smart-contract.md) lists every function, error and storage key. This is how they work together.

### Two keys, two ways in

```mermaid
flowchart TD
    ownerkey(["Owner's signature"]) --> auth["__check_auth<br/>hash of the key = Owner?<br/>signature valid?"]
    auth --> all["withdraw_all"]
    auth --> admin["set_policy, set_destination, set_frozen,<br/>record_return, set_agent, set_owner"]
    auth --> transfer["transfer on the USDC contract"]
    agentkey(["Agent's signature"]) --> own["Checked inside the function<br/>hash of the key = Agent?<br/>signature valid?"]
    own --> bridge["bridge"]
    own --> freeze["freeze"]
    admin --> state[("Limits, wallets, freeze,<br/>usage, keys")]
    all --> any
    transfer --> any["Any Stellar address"]
    bridge --> approved["Approved wallet<br/>on another chain"]
    bridge --> state
    freeze --> state
```

The treasury is a Stellar account whose rule for signatures is `__check_auth`. The agent's key fails there, so it can't authorize a `transfer` or an owner function. Each kind of signature also has its own context string, so one can't be used as another.

### What `bridge` checks

The order matters: the first check that fails names the error, and a refused call changes nothing.

```mermaid
flowchart TD
    start(["bridge(transfer, signature)"]) --> key{"Agent's key?"}
    key -->|no| e101["101 UnknownSigner"]
    key -->|yes| sig{"Signature valid?"}
    sig -->|no| abort["The network aborts the call"]
    sig -->|yes| seq{"Next number, not expired,<br/>valid for 720 ledgers at most?"}
    seq -->|no| e102["102 StaleTransfer"]
    seq -->|yes| frozen{"Not frozen?"}
    frozen -->|no| e103["103 Frozen"]
    frozen -->|yes| amount{"Above zero, and the amount<br/>and the fee multiples of 10?"}
    amount -->|no| e104["104 InvalidAmount"]
    amount -->|yes| fee{"Fee within max_fee and<br/>a tenth of the amount?"}
    fee -->|no| e106["106 FeeTooHigh"]
    fee -->|yes| dest{"Wallet approved?"}
    dest -->|no| e105["105 DestinationNotApproved"]
    dest -->|yes| one{"Within per_transfer?"}
    one -->|no| e107["107 OverTransferLimit"]
    one -->|yes| day{"Within per_day?"}
    day -->|no| e108["108 OverDailyLimit"]
    day -->|yes| out{"Within max_exposure?"}
    out -->|no| e109["109 OverExposureLimit"]
    out -->|yes| given{"No allowance by the owner<br/>that is still open?"}
    given -->|no| e112["112 AllowanceInUse"]
    given -->|yes| save["Save usage"] --> allow["Allow Circle this amount,<br/>until this ledger ends"] --> burn["Circle burns the USDC"] --> done(["Event: bridged"])
```

### How money outside is counted

The contract can't see other chains. It adds up what left for all of them, and relies on the owner to say what is no longer there.

| Counter | `bridge` | `record_return` | New UTC day |
|---|---|---|---|
| `sent_today` | + amount | | Back to 0 |
| `exposure` | + amount | − what is new in the total | |
| `returned` | | Set to the total | |
| `transfers` | + 1 | | |

So `exposure + returned` is always the sum of all transfers. The [proofs](../smart-contract/verify/README.md) show this for any sequence of calls, and the server uses it to [notice a theft](#when-someone-else-uses-the-agents-key).

## Signing in

One server has one treasury, and one account or a team that Supabase Auth keeps. The session opens the API; the owner's signature moves the money, and the contract knows nothing of sessions.

```mermaid
flowchart TD
    ask(["Request to /api"]) --> site{"Known name, and not<br/>from another site?"}
    site -->|no| refused["421 or 403"]
    site -->|yes| open{"A route that<br/>opens a session?"}
    open -->|yes| run["Run the route"]
    open -->|no| session{"Session cookie<br/>that has not ended?"}
    session -->|yes| run
    session -->|no| freeze{"A freeze that the owner signed<br/>and Stellar still takes?"}
    freeze -->|yes| run
    freeze -->|no| signin["401"]
```

- **The first sign up** takes a one-time code that the server prints when it has no account. A server that already had a treasury prints one too, and keeps the treasury.
- **The dashboard** signs in with the password. **The signer app and the scripts that hold the owner's key** sign a challenge with it, and do so again by themselves when the session has ended.
- **A server without a treasury knows no owner key,** so the signer app also needs the name and password for that one step.
- **The check stands in front of all routes,** in `handle` in `server.ts`. A new route needs a session unless `OPEN` in `account.ts` lists it.

## Setup

The server deploys the treasury, because the constructor needs the hashes of both keys. The signer app starts this when it connects to a server without a treasury. The dashboard can too, and then keeps the owner's key in the browser.

```mermaid
sequenceDiagram
    participant Client as Signer app or dashboard
    participant Server
    participant Stellar
    participant Base as Local copies of Base and Ethereum
    Client->>Client: Create the owner's key
    Client->>Server: Sign in with name and password
    Client->>Server: POST /api/setup with the public key
    Server->>Stellar: Get test XLM for the fee payer
    opt Local network
        Server->>Stellar: Create test USDC
        Server->>Stellar: Deploy Circle's own contracts
        Server->>Base: Connect Circle's contracts there to these
    end
    Server->>Stellar: Deploy the treasury with both key hashes and the first limits
    opt Local network
        Server->>Stellar: Mint 1,000 test USDC to the treasury
    end
    Server->>Server: Save the treasury's address
    Server-->>Client: Address
```

A server has one treasury. A second `/api/setup` gets a 409.

## Owner actions

Approving a wallet, changing limits, freezing, recording a return, replacing the agent's key and withdrawing all take the same path. The key decides where the signature is made.

```mermaid
sequenceDiagram
    actor Owner
    participant Page as Dashboard
    participant App as Signer app
    participant Server
    participant Stellar
    Owner->>Page: Chooses an action
    alt The key is in the signer app
        Page->>Server: POST /api/request with the call
        loop Every 2 seconds
            App->>Server: GET /api/state
        end
        App->>App: Builds the text from the bytes to sign
        App->>Owner: Shows the text
        Owner->>App: Approve
        App->>App: Signs with ML-DSA-65
        App->>Server: POST /api/owner with call and signature
    else The key is in the browser (demos)
        Page->>Page: Signs with ML-DSA-65
        Page->>Server: POST /api/owner with call and signature
    end
    Server->>Server: Is there a session, or is it a freeze? Is the call on the list? Did the owner sign exactly this?
    Server->>Stellar: Simulate with the signature
    Server->>Stellar: Send, signed by the fee payer
    Stellar->>Stellar: __check_auth, then the call
    Server-->>Page: Done, or the contract's reason
```

- **The signer app does not trust the server.** It signs only for the treasury it was connected to, and refuses any call that it can't describe completely. On testnet it asks Stellar itself for the current ledger, so the server can't stretch how long a signature lives.
- **A signature lives for 60 ledgers,** about five minutes.
- **A new agent key takes two steps.** `/api/agent-key` prepares it, and the server switches to it once the contract holds its hash.

## Agent loop

`tick` in `server.ts` runs, then waits 5 seconds (`AGENT_INTERVAL_MS`) and runs again. While it waits for a chain, a web service or the model, the check for a theft goes on every 5 seconds. A chain that Circle refuses is left out, and the next wallet gets its turn.

```mermaid
flowchart TD
    start(["tick"]) --> has{"Treasury exists?"}
    has -->|no| stop(["Wait for the next tick"])
    has -->|yes| read["Read the ledger and the treasury's status"]
    read --> mine{"Contract holds<br/>this server's agent key?"}
    mine -->|no| stop
    mine -->|yes| theft{"guard: did someone else<br/>use the key?"}
    theft -->|"yes, or not clear yet"| stop
    theft -->|no| look["look: settle open transfers,<br/>read each chain and its bridge fee"]
    look --> open{"A transfer with<br/>unknown outcome?"}
    open -->|yes| stop
    open -->|no| decide{"plan: a wallet below its floor,<br/>and room to send?"}
    decide -->|no| stop
    decide -->|"yes: a range"| advise["advise: the model picks a number<br/>in the range, or the rule does"]
    advise --> sign["Sign the transfer<br/>with the next number"]
    sign --> save["Save it as sending"]
    save --> send["Send it to Stellar"]
    send --> stop
```

A transfer is saved before it is sent. After a crash the server finds it in the file and waits for its outcome, so it can't pay twice.

### How the amount is chosen

`decide` in `rule.ts` is a pure function and sets the range:

- **Trigger:** the wallet plus what is on its way to it is below the floor (50 USDC by default).
- **Most:** what fills it up to the target (100 USDC by default) plus the fee, but never more than the limits per transfer, per day and outside, or the balance.
- **Least:** what brings it back to the floor plus the fee.
- **Too small to send:** under 1 USDC or ten times the fee, whichever is higher.

`plan` runs it for every wallet. All of them share the limits per day and outside, and the treasury's balance. When that doesn't cover every wallet that runs low, `plan` divides it so that they end up equally full, compared with their targets. The emptiest wallet comes first, and one transfer leaves per tick. A chain that can't be read is left out until it answers, so its wallet has no share meanwhile.

The model in `agent.ts` gets three tools: read the treasury, read past transfers and propose an amount for the wallet that `plan` chose. `read_treasury` includes the current time plus spend over the last 7 and 30 days, calculated by the server from its own history. The prompt requires reading the treasury before proposing. A proposal outside the range is refused. The rule's highest amount is used instead when there is no API key, when the range has only one amount, when the model fails or takes over a minute, and after a transfer that failed, until one goes through.

### What becomes of a transfer

```mermaid
stateDiagram-v2
    [*] --> sending: saved, then sent
    sending --> burned: landed on Stellar
    sending --> failed: expired, or its number went to another transfer
    burned --> arrived: Circle minted it on the other chain
    burned --> undelivered: Circle gave up delivering
    undelivered --> arrived: someone delivered it there
    arrived --> [*]
    failed --> [*]
```

`sending`, `burned` and `undelivered` all count as on the way, so the agent does not send the same money again. When the RPC no longer knows a transfer that landed, it goes straight from `sending` to `arrived` or `undelivered`.

Anyone can put a burn of their own into the same Stellar transaction. So a message from Circle counts only if it comes from Stellar, goes to the transfer's chain and token account or wallet, and says that this treasury's money was burned.

What is on the way counts for its own chain and wallet. If a wallet leaves the settings meanwhile, the server still follows the transfer until it arrives.

### Other chains

`chains.ts` lists them: Circle's number, the addresses, the RPC and how many blocks to stay behind the newest one. Adding an EVM chain is one more entry there, plus its name in `signer/src/signing.rs`. The signer app has its own list on purpose, so a server can't invent a chain.

On Solana, USDC goes to a token account and not to the wallet. `solana.ts` works out its address from the wallet. The contract always sends the same instruction to Circle's forwarding service, which has no room for Circle's "create the token account" option. So the agent sends nothing there until the account exists.

### When someone else uses the agent's key

The owner's key is offline, so the server stops a thief by itself. On every tick `guard` compares the contract's count and sum (`exposure + returned`) with the last tick.

```mermaid
flowchart TD
    tick(["Every tick"]) --> grew{"More transfers<br/>than last time?"}
    grew -->|no| fine(["Go on"])
    grew -->|yes| match{"Exactly one, with an amount<br/>this server signed?"}
    match -->|no| alarm["Alarm"]
    match -->|yes| event{"Its bridged event says<br/>the same as ours?"}
    event -->|yes| fine
    event -->|"the RPC has forgotten it"| fine
    event -->|"not visible yet"| wait(["Send nothing, look again"])
    event -->|no| alarm
    alarm --> freeze["Sign freeze with the agent's key,<br/>and try until it works"]
    freeze --> hold(["Send nothing until<br/>the owner unfreezes"])
```

The freeze limits the damage, but does not undo it: a thief can take the rest of the day's limit before it lands. [SECURITY.md](../SECURITY.md#in-an-emergency) says what the owner does next.

## Withdrawals

A withdrawal is the one owner action that does harm when it is repeated, because it pays again. So the server saves each one before it sends it, and checks how the last try of the same withdrawal ended before it sends another.

```mermaid
flowchart TD
    ask(["POST /api/owner<br/>with a USDC transfer"]) --> before{"Same address and amount<br/>tried before?"}
    before -->|no| send["Save it, then send<br/>the new signature"]
    before -->|yes| ended{"How did the last try end?"}
    ended -->|"it can still land"| old["Send the old signature again.<br/>It can't pay twice"]
    ended -->|"expired without landing"| send
    ended -->|"landed, or nobody<br/>can tell any more"| told{"Was the owner told before<br/>signing this one?"}
    told -->|yes| send
    told -->|no| refuse["409: says how it ended.<br/>Nothing is sent"]
```

To find out how a try ended, the server looks for the signature itself in the treasury's USDC transactions, because someone else may have sent it. While Stellar's server can't tell yet, nothing is sent and the owner is asked to try again in a minute. If an old signature turns out to have landed, the owner gets the same 409.

Withdrawing everything is a call of its own, `withdraw_all`. The page uses it when the amount is the whole balance, so a retry can arrive as the other call: 100 of 200 first, then "everything" when 100 is left. The server therefore remembers withdrawals by address and amount, and for `withdraw_all` the amount is the balance at that moment. If the earlier try can still land and was the other call, the new one waits until it can't.

## Paying on the web

Some web services ask for a small payment with each request, with a standard called [x402](https://github.com/x402-foundation/x402). `x402.ts` buys from them with USDC out of [the purse](smart-contract.md#the-purse), a small contract that the owner funds.

```mermaid
sequenceDiagram
    participant Server as Server with the agent's key
    participant Service as Web service
    participant Fac as Facilitator
    participant Stellar
    Server->>Service: GET the address
    Service-->>Server: 402 with an offer in PAYMENT-REQUIRED
    Server->>Server: Check version, network, USDC, address, payee, price, limits, balance
    Server->>Stellar: Simulate one USDC transfer, signed as the purse
    Server->>Server: Save the payment
    Server->>Service: GET again, with the transfer in PAYMENT-SIGNATURE
    Service->>Fac: Verify and settle
    Fac->>Stellar: Send it and pay the fee
    Stellar->>Stellar: Purse: agent's key, payee, limits
    Service-->>Server: The data, and the transaction in PAYMENT-RESPONSE
    Server->>Stellar: Did this transaction use our signature?
```

- **The purse contract has the last word.** The server checks the same rules first, to say in words why it won't pay.
- **Services are strangers.** Only `https` addresses on the public internet are opened, and the check is made on the address that the connection really uses. No redirect is followed. An answer may take 15 seconds, 90 after a payment, and 256 KB. The one exception is the test shop on the local network.
- **Nothing is paid twice.** A payment is saved before it is sent. While it can still land, a new try sends the same signature again, which the network takes once. The server looks on the chain for how it ended, and does not believe the service. It asks for the nonce of the signature, which the network writes down when it takes one, so it also finds a payment that somebody sent in another form. When it was taken but the answer got lost, the next try says so and pays nothing.
- **The offer must be x402 version 2,** scheme `exact`, in this network's USDC, with the fee paid by the facilitator. That is the only kind x402 defines for Stellar.

### The test shop

On the local network the server also starts `shop.ts`, which sells today's bridge fee for 0.01 USDC. It runs the facilitator from the x402 project's own package, `@x402/stellar` 2.33.0, without changes to it and with its own limits. Two things around it are ours, because the package knows only Stellar's testnet and mainnet:

- The network is called `stellar:local` in what goes over HTTP, which is not a name from the standard. The package is told `stellar:testnet`, with the addresses of the local network.
- The account that sends the payments signs for the local network.

What we measured there for one payment: the facilitator offers 29,882 stroops as the fee and the network takes 24,123. The package refuses more than 50,000, unless the facilitator sets another limit. **With mainnet's fee rates we estimate about 53,000, so there a payment may be refused.** We have not measured it. After about three months the network also asks rent for the purse's USDC balance, which comes on top. The `PAYMENT-SIGNATURE` header is about 12,000 bytes long, because an ML-DSA-65 key and signature are 5,261 bytes and the header packs them in base64 twice. Node.js accepts 16 KB of headers. **Servers that stop at 8 KB, which is a common default, will refuse the payment.** The standard itself advises to stay under that.

## Networks

The code is the same on both. Only the addresses and the bridge's delivery differ.

| | `local` (default) | `testnet` |
|---|---|---|
| Stellar | Private network in Docker | Stellar testnet |
| USDC | Test USDC, issued by the server | Circle's testnet USDC |
| Circle's Stellar contracts | Circle's own wasm, deployed by the server | Deployed by Circle |
| Other chains | Private copies (forks) of Base Sepolia and Ethereum Sepolia, run by Anvil. Solana runs only in `scripts/e2e-solana.ts` | The testnets in `chains.ts` |
| Who signs and delivers bridge messages | `local.ts`, with keys of its own | Circle |
| Wallets | Optional | At least one |

Mainnet is refused in `config.ts`.

## Where state lives

| State | Place | If it is lost |
|---|---|---|
| Money, limits, approved wallets, usage, key hashes | The contract | Expired entries are archived and can be restored |
| Owner's key | System keychain, or the browser's `localStorage` (encrypted if the owner set a password) | Only the recovery code or the backup file brings it back |
| Which treasury the signer app is connected to | `treasury.json` in the app's config folder | Connect again |
| Money, limits and payees of the agent's purse | The purse contract | Like the treasury |
| Agent's key, fee payer, transfers, withdrawals, payments, the purse's address, theft alarm, money history | `.local/<network>.json` on the server | The agent stops. A new server doesn't know the treasury: see [SECURITY.md](../SECURITY.md#in-an-emergency) |
| Name, password hash | `.local/<network>-account.json` on the server | Sign up again with a new code. Deleting it on purpose [resets the password](../README.md#signing-in) |
| Who did what | `.local/<network>-activity.jsonl` on the server | Nobody can tell any more who changed what. Nothing else depends on it |
| People of a team, their roles and passwords | Supabase's database | Without any admin in it, the server prints a new code when it starts. The owner's key still signs in |
| Sessions, wrong passwords, the setup code | The server's memory, sessions only as hashes | Sign in again |
| The request that waits for the signer app | The server's memory | Choose the action again |
| Name, picture, currency, alerts | `localStorage` | Set them again |

The dashboard reads `/api/state` every 2 seconds and keeps no treasury state of its own.

## Trust boundaries

**Who holds the signing keys**

| Key | Where | What it can do |
|---|---|---|
| Owner (ML-DSA-65) | Signer app, in the system's keychain. For demos, in the browser | Everything |
| Agent (ML-DSA-65) | Server, in `.local/<network>.json` | Send to approved wallets inside the limits, pay approved payees from the purse inside its limits, and freeze |
| Fee payer (Ed25519) | Server, same file | Pay network fees. It has no rights in the treasury |

**What a session can do:** read, ask the signer app for something, prepare an agent key, create the first treasury and its purse, and let the agent buy from an approved payee inside the purse's limits. Nothing else happens without the owner's signature.

**What the backend can do without the owner's approval:** send USDC to a wallet the owner approved, inside the contract's limits, pay an approved payee from the purse, and freeze the treasury. It cannot withdraw, raise a limit, approve a wallet, unfreeze or change a key. [SECURITY.md](../SECURITY.md#who-can-do-what) lists the worst case for each part.

**External services and what happens when they fail**

| Service | Used for | When it fails |
|---|---|---|
| Stellar RPC | Everything on Stellar | The agent waits and tries again. The dashboard can't load the treasury |
| Circle's API | Bridge fee, and whether a transfer arrived | The agent sends nothing and says why. Withdrawals still work |
| Circle's contracts | The bridge | The transfer is refused and nothing changes. Withdrawals still work |
| RPC of another chain | A wallet's balance, and what arrived there | The agent sends nothing to that chain and says so. The others go on |
| OpenRouter | The AI model that picks the amount, and the one that explains the books. Both get amounts only, no address and no text from strangers | After an error, or a minute, the fixed rule picks the amount or writes the words |
| Paid web services | Whatever the agent buys | Nothing is bought, or a payment waits until the chain shows how it ended. The treasury does not depend on it |
| Frankfurter | Exchange rates on the dashboard | The last rates stay, with their date. No limit or transfer uses them |

## Decisions

All from December 2026.

| Decision | Why | Alternatives rejected |
|---|---|---|
| The treasury is its own account (`__check_auth`) | The owner can use any token function, such as a plain `transfer`, with an ML-DSA signature | A vault with its own withdraw function: more code to get wrong |
| The agent never signs for the account. `bridge` and `freeze` check its signature themselves | Stellar keeps one list of used nonces per account. An agent that signs for the account could cancel the owner's pending transactions. Our own audit found that | Two signers in `__check_auth`, which was the first version |
| The contract enforces the limits | The server and the AI model can be hacked or wrong | Checks in the backend only |
| `max_exposure` limits the money outside Stellar | Money on other chains is not quantum-safe, and the contract can't see it | Daily limits alone, which let the total outside grow without end |
| The owner records returns as a lifetime total | Signing the same return twice then counts once | Recording each amount, which counted a retry twice |
| The fixed rule sets a range, and the model only picks a number in it | The model can't choose an address or go over the range, whatever it reads | Letting the model build transactions |
| One account per server, in a file of its own | One server holds one treasury. Deleting the file resets the password and touches nothing else | Many accounts in that file: links, resets and a second factor are work that Supabase Auth has done |
| A team is kept by Supabase Auth, and only the server talks to it | One place decides who may ask what, and Supabase needs no address on the internet. The demo still runs without it | Supabase's client in the browser: its tokens would be in reach of scripts, and a session could not be ended at once |
| A setup code from the server's log | Only whoever runs the server may claim it, also when it already has a treasury | The first visitor claims it. A code in a file or in the settings: one more secret to clean up |
| Sessions in memory | A restart ends them all, and no file holds them | Sessions on disk, or signed tokens that can't be ended |
| Without a session only an unused freeze is passed on | A lost password must not delay it. Any other call can wait for the key to sign in | Every call that the owner signed: used signatures are public, and one sent again could mark a new freeze as done or let a withdrawal be paid twice |
| Node's scrypt | It is built in and needs much memory per guess | Argon2 from a package: one more dependency for the same job |
| The agent pays on the web from a second contract | An x402 payment is signed by the account that pays. The treasury must not accept the agent there (see above), and stays as it was proven | The agent as a second signer of the treasury. An allowance from the treasury: x402 on Stellar has only `transfer` |
| The owner orders the purse as the treasury | The agent can't cancel an order with a nonce, and the purse needs no owner key | The purse checking the owner's key itself: both keys would share its nonces |
| No upgrade function | Nobody can change the rules later, not even with the owner's key | An upgradable contract. The price: a new treasury when Circle moves its bridge |
| Circle's CCTP only | It burns and mints real USDC, and works on Stellar | LayerZero and Axelar: more parties to trust |
| Tests and the local network run Circle's real contract code | A stand-in would only prove that it fits our own idea of Circle | Our own mock contracts. Only the Kani proofs use a stand-in, for the Stellar host |
