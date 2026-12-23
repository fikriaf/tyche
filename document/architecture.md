# Architecture

## Components

| Part | Folder | Responsibility | Stack |
|---|---|---|---|
| Smart contract | `smart-contract/` | Holds the USDC, checks every signature and enforces the limits | Rust, soroban-sdk 30 |
| Backend | `backend/` | One process: the agent, a JSON API and the built web pages. Pays the network fees | Node.js, TypeScript without a build step, Stellar SDK, Deep Agents JS |
| Frontend | `frontend/` | Landing page, dashboard and the documentation at `/docs` | React, Astryx, Vite, three.js |
| Signer app | `signer/` | Holds the owner's key. Shows what a request does and signs it | Rust, Tauri |
| Proofs | `smart-contract/verify/` | Proves the contract's rules | Kani, Lean |

`backend/src/treasury.ts` builds and signs every treasury call. The backend and the frontend both use it. The signer app has its own version in Rust.

## Main flow

The owner decides once, then the agent works inside that decision.

```mermaid
sequenceDiagram
    actor Owner
    participant App as Signer app
    participant Server as Backend with the agent
    participant Treasury as Treasury (Stellar)
    participant Circle as Circle CCTP
    participant Base as Wallet on Base
    Owner->>Server: Approve this wallet (dashboard)
    App->>Server: Reads the request
    App->>Owner: Shows it in plain words
    Owner->>App: Yes
    App->>Server: ML-DSA signature
    Server->>Treasury: set_destination
    loop Every 5 seconds
        Server->>Base: Read the balance
        Server->>Treasury: Read limits and usage
    end
    Note over Server: Below the floor: choose an amount
    Server->>Treasury: bridge, signed with the agent's ML-DSA key
    Note over Treasury: Checks signature, number, freeze, wallet and limits
    Treasury->>Circle: Burn USDC
    Circle->>Base: Mint USDC
```

A withdrawal takes the first half of this path: the owner signs a USDC `transfer` and the server passes it on.

## Trust boundaries

**Who holds the signing keys**

| Key | Where | What it can do |
|---|---|---|
| Owner (ML-DSA-65) | Signer app, in the system's keychain. For demos, in the browser | Everything |
| Agent (ML-DSA-65) | Server, in `.local/<network>.json` | Send to approved wallets inside the limits, and freeze |
| Fee payer (Ed25519) | Server, same file | Pay network fees. It has no rights in the treasury |

**What the backend can do without the owner's approval:** send USDC to a wallet the owner approved, inside the contract's limits, and freeze the treasury. It cannot withdraw, raise a limit, approve a wallet, unfreeze or change a key. [SECURITY.md](../SECURITY.md#who-can-do-what) lists the worst case for each part.

**External services and what happens when they fail**

| Service | Used for | When it fails |
|---|---|---|
| Stellar RPC | Everything on Stellar | The agent waits and tries again. The dashboard can't load the treasury |
| Circle's API | Bridge fee, and whether a transfer arrived | The agent sends nothing and says why. Withdrawals still work |
| Circle's contracts | The bridge | The transfer is refused and nothing changes. Withdrawals still work |
| Base RPC | The wallet's balance | The agent sends nothing. The dashboard shows the Stellar side without it |
| OpenRouter | The AI model that picks the amount | After an error, or a minute, the fixed rule picks it |
| Frankfurter | Exchange rates on the dashboard | The last rates stay, with their date. No limit or transfer uses them |

## Decisions

All from December 2026.

| Decision | Why | Alternatives rejected |
|---|---|---|
| The treasury is its own account (`__check_auth`) | The owner can use any token function, such as a plain `transfer`, with an ML-DSA signature | A vault with its own withdraw function: more code to get wrong |
| The agent never signs for the account. `bridge` and `freeze` check its signature themselves | Stellar keeps one list of used nonces per account. An agent that signs for the account could cancel the owner's pending transactions. Our own audit found that | Two signers in `__check_auth`, which was the first version |
| The contract enforces the limits | The server and the AI model can be hacked or wrong | Checks in the backend only |
| `max_exposure` limits the money outside Stellar | Money on Base is not quantum-safe, and the contract can't see it | Daily limits alone, which let the total outside grow without end |
| The owner records returns as a lifetime total | Signing the same return twice then counts once | Recording each amount, which counted a retry twice |
| The fixed rule sets a range, and the model only picks a number in it | The model can't choose an address or go over the range, whatever it reads | Letting the model build transactions |
| No upgrade function | Nobody can change the rules later, not even with the owner's key | An upgradable contract. The price: a new treasury when Circle moves its bridge |
| Circle's CCTP only | It burns and mints real USDC, and works on Stellar | LayerZero and Axelar: more parties to trust |
| Tests and the local network run Circle's real contract code | A stand-in would only prove that it fits our own idea of Circle | Our own mock contracts. Only the Kani proofs use a stand-in, for the Stellar host |
