# Smart contracts

There are two: the treasury, which holds the money, and [the purse](#the-purse), a small second one that the agent pays from. The purse is optional, and the treasury does not know it.

# Treasury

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

Below 30 days, an extension sets the time to live back to 90 days (at 5 seconds per ledger). `bridge`, `freeze` and every owner function, also `withdraw_all`, extend the instance. A plain USDC transfer and a read do not. Stellar archives persistent and instance entries that expire. An approval is not lost then: since Protocol 23, [the next transaction that needs an archived entry restores it](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0066.md), and the simulation that the server runs before it sends says which ones. We have not waited 90 days to try it.

## Events and errors

| Name | Kind | When |
|---|---|---|
| `bridged` | event | A transfer left for another chain |
| `policy_set`, `destination_set`, `frozen_set`, `return_recorded`, `agent_set`, `owner_set` | event | The owner changed something. The agent's `freeze` also publishes `frozen_set`. The constructor publishes the first keys and limits |
| 101 `UnknownSigner` | error | The key is not the one this call needs |
| 102 `StaleTransfer` | error | Wrong sequence number, expired, or valid for more than 720 ledgers (about an hour) |
| 103 `Frozen` | error | Transfers are frozen, or were already when `freeze` was called |
| 104 `InvalidAmount` | error | Zero, negative, an amount or a fee that is not a multiple of 10, a return that does not fit the books, or nothing to withdraw |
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

# The purse

Source: [`smart-contract/purse/src/lib.rs`](../smart-contract/purse/src/lib.rs). It was not part of the reviews and the proofs of the treasury.

## Purpose

It holds the little USDC that the agent may spend on the web over [x402](https://github.com/x402-foundation/x402). In x402 the buyer signs a plain USDC `transfer` as the account that pays, and somebody else sends it. The treasury accepts only the owner's key as an account, for [a good reason](architecture.md#decisions), so the agent gets an account of its own instead.

## Functions

| Function | Arguments | Returns | Who must authorize |
|---|---|---|---|
| `__constructor` | `treasury`, `limits` | nothing | Runs once, when the contract is created |
| `set_limits` | `limits`: `per_payment`, `per_day` | nothing | Owner |
| `set_payee` | `payee`, `approved` | nothing | Owner |
| `take_back` | none | nothing | Owner. Sends all the USDC to the treasury, and nowhere else |
| `status` | none | `Status` | Anyone |
| `__check_auth` | payload, `signature`, contexts | nothing | Called by the network. Accepts only the agent, for one payment |

The owner funds the purse with a normal USDC `transfer` from the treasury. Any other token sent to it is stuck. The first limits come from whoever creates the purse, here the server: the owner signs only later ones.

**The owner signs as the treasury, not as the purse:** the three functions call `require_auth` on the treasury. Stellar keeps the used nonces per account, so nothing that the agent signs for the purse can cancel an order by the owner, `take_back` included. It also means that the purse stores no key. On every payment it asks the treasury for the agent's key and for the freeze.

`__check_auth` checks in this order: agent's key, signature, freeze, exactly one call and it is `transfer` on the USDC contract with three arguments, the purse is the sender, the receiver is a plain address, amount, payee, limit per payment, limit per day. The message is Stellar's payload hash and then the purse's address as XDR, with the context `quantum-safe-treasury-v1/purse`. A call below the transfer is a second call for `__check_auth`, so it is refused too.

A payment publishes no event and extends no time to live, because x402's official facilitator refuses a payment with any other event than the transfer, and one that costs more than its fee limit. The owner's three functions extend the instance to 90 days when less than 30 are left. If the owner does nothing for longer, the purse is archived and has to be restored before the money moves again. Its USDC balance belongs to the USDC contract, which extends it with a payment, for a higher fee, once less than about a month is left.

## Storage, events and errors

All storage is in the instance: `Treasury`, `Usdc`, `Limits`, `Usage` (day, paid today) and `Payees` (at most 20). The events are `limits_set` and `payee_set`.

| Error | When |
|---|---|
| 101 `UnknownSigner` | The key is not the agent's key in the treasury |
| 102 `Frozen` | The treasury is frozen |
| 103 `NotAPayment` | Anything but one plain USDC transfer out of the purse |
| 104 `InvalidAmount` | Zero or negative, or nothing to take back |
| 105 `PayeeNotApproved` | The owner did not approve this address |
| 106 `OverPaymentLimit` | Over `per_payment` |
| 107 `OverDailyLimit` | Over `per_day` for this UTC day |
| 108 `InvalidLimits` | A limit is negative |
| 109 `InvalidPayee` | The purse itself, or the USDC contract |
| 110 `TooManyPayees` | There are 20 already |

## Security checklist

The tests are in [`test.rs`](../smart-contract/purse/src/test.rs). They use the real treasury contract, Stellar's own USDC contract type and real ML-DSA signatures.

- [x] **Only the owner gives orders:** `only_the_owner_gives_orders`
- [x] **The agent signs for payments only:** `nothing_but_one_plain_transfer_is_signed_for`, `an_allowance_never_comes_from_the_agent`, `a_payment_cannot_carry_another_order_below_it`
- [x] **The agent can't block the owner:** `the_agent_cannot_cancel_what_the_owner_signed`, `a_payment_does_not_outgrow_an_order_the_owner_prepared`
- [x] **Signatures can't be reused:** `a_payment_signature_works_once_in_time_and_only_for_what_it_says`, `only_the_agents_key_pays_and_only_with_its_own_kind_of_signature`
- [x] **Limits and amounts:** `limits_are_inclusive_and_enforced`, `a_new_day_starts_at_midnight_and_time_running_out_does_not_help`, `zero_negative_and_huge_amounts_fail`, `a_refused_or_failed_payment_does_not_count`
- [x] **Freeze and key change count at once:** `a_freeze_of_the_treasury_stops_the_purse_too`, `a_new_agent_key_retires_the_old_one_here_too`
- [ ] **Proofs and professional audit:** not done
