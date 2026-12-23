import Treasury.Model
/-! Replays the operations that the Rust conformance test ran on the contract, and
compares the Lean model with the contract's own answers and state. -/
open Treasury

def code : Outcome → Int
  | .ok => 0
  | .err .unknownSigner => 101
  | .err .staleTransfer => 102
  | .err .frozen => 103
  | .err .invalidAmount => 104
  | .err .destinationNotApproved => 105
  | .err .feeTooHigh => 106
  | .err .overTransferLimit => 107
  | .err .overDailyLimit => 108
  | .err .overExposureLimit => 109
  | .err .invalidPolicy => 110
  | .err .keysMustDiffer => 111
  | .err .allowanceInUse => 112
  -- The caller only sees that the host aborted.
  | .trap => 99
  | .overflow => 99

def shown (s : State) (l : Ledger) : List Int :=
  let u := usageNow s l
  let p := s.policy
  [s.owner, s.agent, p.perTransfer, p.perDay, p.maxExposure, p.maxFee, u.day, u.sentToday,
   u.exposure, u.returned, u.transfers, s.frozen.toInt, (s.approved 0).toInt, (s.approved 1).toInt]

/-- An operation and the fields that follow it on the line. -/
def parse (name : String) (a : List Int) : Option (Op × List Int) :=
  match name, a with
  | "bridge", k :: signed :: amount :: d :: fee :: sequence :: until_ :: inUse :: ext :: rest =>
    some (.bridge k.toNat (signed == 1) ⟨amount, d.toNat, fee, sequence.toNat, until_.toNat⟩ (inUse == 1) (ext == 1), rest)
  | "return", auth :: total :: rest => some (.recordReturn (auth == 1) total, rest)
  | "policy", auth :: a :: b :: c :: d :: rest => some (.setPolicy (auth == 1) ⟨a, b, c, d⟩, rest)
  | "frozen", auth :: f :: rest => some (.setFrozen (auth == 1) (f == 1), rest)
  | "freeze", k :: signed :: until_ :: rest => some (.freeze k.toNat (signed == 1) until_.toNat, rest)
  | "agent", auth :: k :: rest => some (.setAgent (auth == 1) k.toNat, rest)
  | "owner", auth :: k :: proof :: rest => some (.setOwner (auth == 1) k.toNat (proof == 1), rest)
  | "dest", auth :: d :: yes :: rest => some (.setDestination (auth == 1) d.toNat (yes == 1), rest)
  | "withdraw", auth :: balance :: ext :: rest => some (.withdrawAll (auth == 1) balance (ext == 1), rest)
  | _, _ => none

def main (args : List String) : IO UInt32 := do
  let mut s : Option State := none
  let mut n := 0
  let mut bridged := 0
  for line in (← IO.FS.lines args.head!) do
    let words := line.splitOn " "
    let nums := words.tail!.filterMap String.toInt?
    match words.head!, nums, s with
    | "init", [o, a, p1, p2, p3, p4, ts, sq], _ =>
      match init o.toNat a.toNat ⟨p1, p2, p3, p4⟩ ⟨ts.toNat, sq.toNat⟩ with
      | .ok s' => s := some s'
      | .error _ => IO.eprintln s!"init refused: {line}"; return 1
    | "poke", [day, sent, exposure, returned, transfers], some st =>
      s := some { st with usage := ⟨day.toNat, sent, exposure, returned, transfers.toNat⟩ }
    | name, nums, some st =>
      match parse name nums with
      | some (op, ts :: sq :: want :: state) =>
        let l : Ledger := ⟨ts.toNat, sq.toNat⟩
        let (st', out) := step st l op
        if code out != want || (!state.isEmpty && shown st' l != state) then
          IO.eprintln s!"MISMATCH after {n} steps: {line}\n Lean: {repr out} {shown st' l}"
          return 1
        s := some st'
        unless state.isEmpty do n := n + 1
        if name == "bridge" && want == 0 then bridged := bridged + 1
      | _ => IO.eprintln s!"cannot read: {line}"; return 1
    | _, _, none => IO.eprintln "no init"; return 1
  IO.println s!"{n} operations replayed ({bridged} accepted bridges): Lean model and contract agree on every result and state"
  return 0
