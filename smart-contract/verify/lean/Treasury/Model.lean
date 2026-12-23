/-!
The treasury contract as a state machine: the same checks, in the same order, as
`treasury/src/lib.rs` (and `verify/model/src/lib.rs`).

Amounts are unbounded integers. Wherever the contract adds, `add128` / `add64`
says "overflow" as soon as the exact result does not fit the Rust type, which is
what `overflow-checks` does. Keys and destinations are just names (`Nat`).
-/
namespace Treasury

structure Policy where
  perTransfer : Int
  perDay : Int
  maxExposure : Int
  maxFee : Int
deriving DecidableEq, Repr

structure Usage where
  day : Nat
  sentToday : Int
  exposure : Int
  returned : Int
  transfers : Nat
deriving DecidableEq, Repr

structure State where
  owner : Nat
  agent : Nat
  policy : Policy
  usage : Usage
  frozen : Bool
  approved : Nat → Bool

structure Transfer where
  amount : Int
  dest : Nat
  maxFee : Int
  sequence : Nat
  validUntil : Nat

structure Ledger where
  timestamp : Nat
  sequence : Nat

inductive Error where
  | unknownSigner | staleTransfer | frozen | invalidAmount | destinationNotApproved
  | feeTooHigh | overTransferLimit | overDailyLimit | overExposureLimit
  | invalidPolicy | keysMustDiffer | allowanceInUse
deriving DecidableEq, Repr

inductive Outcome where
  | ok
  | err (e : Error)
  /-- The host aborts: signature, owner authorization, token or messenger. -/
  | trap
  /-- `overflow-checks` aborts. -/
  | overflow
deriving DecidableEq, Repr

inductive Op where
  /-- `inUse`: Circle's contract still has an allowance that the owner gave it. -/
  | bridge (key : Nat) (signed : Bool) (t : Transfer) (inUse externalOk : Bool)
  | recordReturn (auth : Bool) (total : Int)
  | setPolicy (auth : Bool) (p : Policy)
  | setFrozen (auth : Bool) (frozen : Bool)
  | freeze (key : Nat) (signed : Bool) (validUntil : Nat)
  | setAgent (auth : Bool) (agent : Nat)
  | setOwner (auth : Bool) (owner : Nat) (proofOk : Bool)
  | setDestination (auth : Bool) (dest : Nat) (approved : Bool)
  | withdrawAll (auth : Bool) (balance : Int) (externalOk : Bool)

def add128 (a b : Int) : Option Int :=
  if -170141183460469231731687303715884105728 ≤ a + b
      ∧ a + b ≤ 170141183460469231731687303715884105727 then some (a + b) else none

def add64 (a b : Nat) : Option Nat :=
  if a + b ≤ 18446744073709551615 then some (a + b) else none

def dayOf (l : Ledger) : Nat := l.timestamp / 86400

def usageNow (s : State) (l : Ledger) : Usage :=
  if s.usage.day ≠ dayOf l then { s.usage with day := dayOf l, sentToday := 0 } else s.usage

def policyOk (p : Policy) : Bool :=
  !(p.perTransfer < 0 || p.perDay < 0 || p.maxExposure < 0 || p.maxFee < 0)

def bridge (s : State) (l : Ledger) (key : Nat) (signed : Bool) (t : Transfer)
    (inUse externalOk : Bool) : State × Outcome :=
  let u := usageNow s l
  if key ≠ s.agent then (s, .err .unknownSigner)
  else if ¬ signed then (s, .trap)
  else if t.sequence ≠ u.transfers ∨ l.sequence > t.validUntil ∨ t.validUntil - l.sequence > 720 then
    (s, .err .staleTransfer)
  else if s.frozen then (s, .err .frozen)
  else if t.amount ≤ 0 ∨ t.amount % 10 ≠ 0 ∨ t.maxFee % 10 ≠ 0 then (s, .err .invalidAmount)
  else if t.maxFee < 0 ∨ t.maxFee > s.policy.maxFee ∨ t.maxFee > t.amount / 10 then (s, .err .feeTooHigh)
  else if ¬ s.approved t.dest then (s, .err .destinationNotApproved)
  else if t.amount > s.policy.perTransfer then (s, .err .overTransferLimit)
  else match add128 u.sentToday t.amount, add128 u.exposure t.amount, add64 u.transfers 1 with
    | some sent, some exposure, some transfers =>
      if sent > s.policy.perDay then (s, .err .overDailyLimit)
      else if exposure > s.policy.maxExposure then (s, .err .overExposureLimit)
      else if inUse then (s, .err .allowanceInUse)
      else if ¬ externalOk then (s, .trap)
      else ({ s with usage := { u with sentToday := sent, exposure, transfers } }, .ok)
    | _, _, _ => (s, .overflow)

def recordReturn (s : State) (l : Ledger) (total : Int) : State × Outcome :=
  let u := usageNow s l
  if total ≤ u.returned ∨ total - u.returned > u.exposure then (s, .err .invalidAmount)
  else
    let amount := total - u.returned
    ({ s with usage := { u with exposure := u.exposure - amount, returned := total } }, .ok)

def step (s : State) (l : Ledger) : Op → State × Outcome
  | .bridge key signed t inUse externalOk => bridge s l key signed t inUse externalOk
  | .recordReturn auth total => if ¬ auth then (s, .trap) else recordReturn s l total
  | .setPolicy auth p =>
    if ¬ auth then (s, .trap)
    else if ¬ policyOk p then (s, .err .invalidPolicy)
    else ({ s with policy := p }, .ok)
  | .setFrozen auth frozen => if ¬ auth then (s, .trap) else ({ s with frozen }, .ok)
  | .freeze key signed validUntil =>
    if key ≠ s.agent then (s, .err .unknownSigner)
    else if ¬ signed then (s, .trap)
    else if l.sequence > validUntil ∨ validUntil - l.sequence > 720 then (s, .err .staleTransfer)
    else if s.frozen then (s, .err .frozen)
    else ({ s with frozen := true }, .ok)
  | .setAgent auth agent =>
    if ¬ auth then (s, .trap)
    else if agent = s.owner then (s, .err .keysMustDiffer)
    else ({ s with agent }, .ok)
  | .setOwner auth owner proofOk =>
    if ¬ auth ∨ ¬ proofOk then (s, .trap)
    else if owner = s.agent then (s, .err .keysMustDiffer)
    else ({ s with owner }, .ok)
  | .setDestination auth dest approved =>
    if ¬ auth then (s, .trap)
    else ({ s with approved := fun d => if d = dest then approved else s.approved d }, .ok)
  | .withdrawAll auth balance externalOk =>
    if ¬ auth then (s, .trap)
    else if balance ≤ 0 then (s, .err .invalidAmount)
    else if ¬ externalOk then (s, .trap)
    else (s, .ok)

def init (owner agent : Nat) (p : Policy) (l : Ledger) : Except Error State :=
  if owner = agent then .error .keysMustDiffer
  else if ¬ policyOk p then .error .invalidPolicy
  else .ok {
    owner, agent, policy := p, frozen := false, approved := fun _ => false,
    usage := { day := dayOf l, sentToday := 0, exposure := 0, returned := 0, transfers := 0 } }

end Treasury
