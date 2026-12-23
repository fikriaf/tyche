# Smart contract

Source: [`smart-contract/treasury/src/lib.rs`](../smart-contract/treasury/src/lib.rs)

## Purpose

A treasury that holds USDC and is its own account. It accepts only ML-DSA-65 signatures and knows two keys. The owner can do everything. The agent can send USDC to approved addresses on other chains, inside limits, and can freeze.

## Functions

| Function | Arguments | Returns | Who must authorize |
|---|---|---|---|
| `__constructor` | `owner`, `agent`, `usdc`, `messenger`, `policy` | nothing | Runs once, when the contract is created |
| `bridge` | `transfer`, `signature` | nothing | Agent: signature checked in the function |
| `freeze` | `valid_until`, `signature` | nothing | Agent: signature checked in the function |
| `set_policy` | `policy` | nothing | Owner |
| `set_destination` | `domain`, `recipient`, `approved` | nothing | Owner |
| `set_frozen` | `frozen` | nothing | Owner |
| `record_return` | `total` | nothing | Owner |
| `set_agent` | `agent` | nothing | Owner |
| `withdraw_all` | `to` | nothing | Owner |
| `set_owner` | `public_key`, `proof` | nothing | Owner, and the new key signs `proof` |
| `status` | none | `Status` | Anyone |
| `is_approved` | `domain`, `recipient` | `bool` | Anyone |
| `__check_auth` | payload, `signature`, contexts | nothing | Called by the network. Accepts only the owner |

To withdraw an amount, the owner signs a normal `transfer` on the USDC contract with the treasury as the sender. To withdraw everything, the owner signs `withdraw_all`, which sends the balance at the moment it lands. A `transfer` of the whole balance would fail if the agent moved a little first.

`bridge` checks in this order: agent's key, signature, sequence number and expiry, freeze, amount, fee, destination, limit per transfer, limit per day, limit outside Stellar, no allowance by the owner in the way. The fee may be at most `max_fee` and at most a tenth of the amount.

### What is signed

Each kind of signature has its own FIPS 204 context, so one can never pass for another.

| Signature | Message | Context |
|---|---|---|
| Owner, for any call | Stellar's payload hash, then the treasury's address as XDR | `quantum-safe-treasury-v1/auth` |
| Agent, `bridge` | Treasury's address and `Transfer`, as XDR | `quantum-safe-treasury-v1/transfer` |
| Agent, `freeze` | Treasury's address and `valid_until`, as XDR | `quantum-safe-treasury-v1/freeze` |
| New owner, `set_owner` | Treasury's address as XDR | `quantum-safe-treasury-v1/new-owner` |

The owner's key also signs in to a server, with the context `quantum-safe-treasury-v1/sign-in`. The contract has no use for it and refuses such a signature.

## Storage

| Key | Type | Durability | TTL plan |
|---|---|---|---|
| `Owner`, `Agent` | `BytesN<32>`, SHA-256 of the public key | instance | See below |
| `Usdc`, `Messenger` | `Address` | instance | See below |
| `Policy` | `Policy`: four limits, `i128` | instance | See below |
| `Usage` | `Usage`: day, sent today, exposure, returned, transfers | instance | See below |
| `Frozen` | `bool` | instance | See below |
| `Destination(domain, recipient)` | `bool` | persistent | Extended when it is approved and by each `bridge` to it |

Below 30 days, an extension sets the time to live back to 90 days (at 5 seconds per ledger). `bridge`, `freeze` and every owner function, also `withdraw_all`, extend the instance. A plain USDC transfer and a read do not. Stellar archives persistent and instance entries that expire, and they can be restored.

## Events and errors

| Name | Kind | When |
|---|---|---|
| `bridged` | event | A transfer left for another chain |
| `policy_set`, `destination_set`, `frozen_set`, `return_recorded`, `agent_set`, `owner_set` | event | The owner changed something. The agent's `freeze` also publishes `frozen_set`. The constructor publishes the first keys and limits |
| 101 `UnknownSigner` | error | The key is not the one this call needs |
| 102 `StaleTransfer` | error | Wrong sequence number, expired, or valid for more than 720 ledgers (about an hour) |
| 103 `Frozen` | error | Transfers are frozen, or were already when `freeze` was called |
| 104 `InvalidAmount` | error | Zero, negative, not a multiple of 10, a return that does not fit the books, or nothing to withdraw |
| 105 `DestinationNotApproved` | error | The owner did not approve this address |
| 106 `FeeTooHigh` | error | Negative, over `max_fee`, or over a tenth of the amount |
| 107 `OverTransferLimit` | error | Over `per_transfer` |
| 108 `OverDailyLimit` | error | Over `per_day` for this UTC day |
| 109 `OverExposureLimit` | error | More than `max_exposure` would be outside Stellar |
| 110 `InvalidPolicy` | error | A limit is negative |
| 111 `KeysMustDiffer` | error | Owner and agent would have the same key |
| 112 `AllowanceInUse` | error | The owner gave Circle's contract an allowance by hand and it is not used up. A token has one allowance per spender, so `bridge` would replace it |

A wrong signature has no code of its own: the network aborts the call. Errors of the USDC and Circle contracts pass through `bridge`, and those of USDC through `withdraw_all`.

## Against Stellar's guide

How the contract compares with Stellar's advice on [quantum readiness](https://developers.stellar.org/docs/build/quantum-readiness), read on 2026-12-23:

| Advice | Here |
|---|---|
| Choose a parameter set. ML-DSA-65 is a common default | ML-DSA-65 for both keys |
| A classical key that is accepted next to ML-DSA makes the account only as safe as the classical key | No classical key is accepted anywhere |
| With ML-DSA alone, handle the key well first | The signer app keeps the owner's key in the system's keychain and gives a recovery code |
| Make keys replaceable | Yes, with `set_owner` and `set_agent`. No app has a button for `set_owner` yet |
| Plan for a lost key: Stellar can't recover it | Only the recovery code helps. There is no second recovery key |
| Document the signing context | See [What is signed](#what-is-signed) |
| Simulate again with the signature, or the cost is too low | The server simulates every call with its signature before it sends it |
| Make it possible to move to a stronger set later | **Not possible.** The key sizes are fixed and there is no upgrade function. Moving to ML-DSA-87 means a new treasury, to which the owner sends the money |

## Security checklist

The tests are in [`test.rs`](../smart-contract/treasury/src/test.rs).

- [x] **Every state change or transfer is authorized.** Owner functions call `require_auth` on the treasury itself. `bridge` and `freeze` check the agent's signature instead, so that the agent can't use up the owner's nonces: `nothing_works_without_a_signature`, `the_agent_cannot_cancel_the_owners_freeze`
- [x] **The contract cannot be initialized twice.** It has a constructor, which Stellar runs only at creation
- [x] **Amounts are validated:** `rejects_bad_amounts_fees_and_destinations`, `huge_policy_values_cannot_overflow_into_success`. The release build aborts on overflow
- [x] **Oracle prices:** none are used
- [x] **Upgrade and admin powers:** there is no upgrade function. The owner's powers are the table above
- [x] **Tests cover unauthorized callers and failure paths:** `agent_cannot_sign_for_the_account`, `forged_and_altered_transfers_fail`, `a_refusal_by_circle_changes_nothing`
- [ ] **Professional audit:** not done

The limits, the bookkeeping and the freeze are also [proven with Kani and Lean](../smart-contract/verify/README.md).
