import Treasury.Model
/-!
Proofs by induction over arbitrary lists of calls, each with an arbitrary ledger
and arbitrary arguments, starting from any constructor call that succeeds.
-/
namespace Treasury

/-- What an outside observer writes down for each accepted bridge: the ledger's
day and number, the signed transfer, and the treasury as it was just before. -/
structure Event where
  day : Nat
  now : Nat
  transfer : Transfer
  signer : Nat
  before : State

/-- The treasury and the observer's log, newest first. -/
structure World where
  st : State
  log : List Event

def record (s : State) (l : Ledger) : Op → Outcome → List Event
  | .bridge key _ t _ _, .ok => [{ day := dayOf l, now := l.sequence, transfer := t, signer := key, before := s }]
  | _, _ => []

def exec (w : World) (x : Ledger × Op) : World :=
  let r := step w.st x.1 x.2
  { st := r.1, log := record w.st x.1 x.2 r.2 ++ w.log }

def run (w : World) (ops : List (Ledger × Op)) : World := ops.foldl exec w

/-- Sum of all accepted amounts. -/
def burned : List Event → Int
  | [] => 0
  | e :: es => e.transfer.amount + burned es

/-- Sum of the amounts accepted on day `d`. -/
def sentOn (d : Nat) : List Event → Int
  | [] => 0
  | e :: es => (if e.day = d then e.transfer.amount else 0) + sentOn d es

def maxI128 : Int := 170141183460469231731687303715884105727
def maxU64 : Nat := 18446744073709551615

/-! ### One step -/

def sentNow (s : State) (l : Ledger) : Int :=
  if s.usage.day = dayOf l then s.usage.sentToday else 0

theorem usageNow_eq (s : State) (l : Ledger) :
    usageNow s l = { s.usage with day := dayOf l, sentToday := sentNow s l } := by
  unfold usageNow sentNow
  by_cases h : s.usage.day = dayOf l
  · simp only [h, ne_eq, not_true_eq_false, ite_false, ite_true]; rw [← h]
  · simp only [h, ne_eq, not_false_eq_true, ite_false, ite_true]

theorem add128_some {a b c : Int} (h : add128 a b = some c) :
    c = a + b ∧ a + b ≤ maxI128 := by
  unfold add128 at h
  split at h
  · rename_i r; exact ⟨(Option.some.inj h).symm, r.2⟩
  · cases h

theorem add64_some {a b c : Nat} (h : add64 a b = some c) :
    c = a + b ∧ a + b ≤ maxU64 := by
  unfold add64 at h
  split at h
  · rename_i r; exact ⟨(Option.some.inj h).symm, r⟩
  · cases h

/-- Everything that is true when a bridge is accepted, and what it changes. -/
structure BridgeOk (s : State) (l : Ledger) (key : Nat) (signed : Bool) (t : Transfer)
    (s' : State) : Prop where
  signer : key = s.agent
  signature : signed = true
  number : t.sequence = s.usage.transfers
  inTime : l.sequence ≤ t.validUntil
  notTooLong : t.validUntil ≤ l.sequence + 720
  notFrozen : s.frozen = false
  positive : 0 < t.amount
  unit : t.amount % 10 = 0 ∧ t.maxFee % 10 = 0
  feeNonneg : 0 ≤ t.maxFee
  feeLimit : t.maxFee ≤ s.policy.maxFee
  feeShare : t.maxFee ≤ t.amount / 10
  approved : s.approved t.dest = true
  transferLimit : t.amount ≤ s.policy.perTransfer
  dailyLimit : sentNow s l + t.amount ≤ s.policy.perDay
  exposureLimit : s.usage.exposure + t.amount ≤ s.policy.maxExposure
  sentFits : sentNow s l + t.amount ≤ maxI128
  exposureFits : s.usage.exposure + t.amount ≤ maxI128
  numberFits : s.usage.transfers + 1 ≤ maxU64
  after : s' = { s with usage := {
    day := dayOf l
    sentToday := sentNow s l + t.amount
    exposure := s.usage.exposure + t.amount
    returned := s.usage.returned
    transfers := s.usage.transfers + 1 } }

theorem ite_elim {α : Type} {c : Prop} [Decidable c] {a b : α} (P : α → Prop)
    (h1 : c → P a) (h2 : ¬ c → P b) : P (if c then a else b) := by
  by_cases h : c
  · rw [ite_eq_left h]; exact h1 h
  · rw [ite_eq_right h]; exact h2 h

/-- A bridge is refused and changes nothing, or it is accepted and `BridgeOk`. -/
theorem bridge_cases (s : State) (l : Ledger) (key : Nat) (signed : Bool) (t : Transfer) (a x : Bool) :
    ((bridge s l key signed t a x).2 ≠ .ok ∧ (bridge s l key signed t a x).1 = s) ∨
    ((bridge s l key signed t a x).2 = .ok ∧
      BridgeOk s l key signed t (bridge s l key signed t a x).1) := by
  let P (r : State × Outcome) : Prop :=
    (r.2 ≠ .ok ∧ r.1 = s) ∨ (r.2 = .ok ∧ BridgeOk s l key signed t r.1)
  have no {o : Outcome} (h : o ≠ .ok) : P (s, o) := Or.inl ⟨h, rfl⟩
  suffices P (bridge s l key signed t a x) from this
  unfold bridge
  rw [usageNow_eq]
  dsimp only
  refine ite_elim P (fun _ => no nofun) fun c1 => ?_
  refine ite_elim P (fun _ => no nofun) fun c2 => ?_
  refine ite_elim P (fun _ => no nofun) fun c3 => ?_
  refine ite_elim P (fun _ => no nofun) fun c4 => ?_
  refine ite_elim P (fun _ => no nofun) fun c5 => ?_
  refine ite_elim P (fun _ => no nofun) fun c6 => ?_
  refine ite_elim P (fun _ => no nofun) fun c7 => ?_
  refine ite_elim P (fun _ => no nofun) fun c8 => ?_
  split
  · rename_i sent exposure transfers h1 h2 h3
    obtain ⟨rfl, f1⟩ := add128_some h1
    obtain ⟨rfl, f2⟩ := add128_some h2
    obtain ⟨rfl, f3⟩ := add64_some h3
    refine ite_elim P (fun _ => no nofun) fun c9 => ?_
    refine ite_elim P (fun _ => no nofun) fun c10 => ?_
    refine ite_elim P (fun _ => no nofun) fun _ => ?_
    refine ite_elim P (fun _ => no nofun) fun c11 => ?_
    exact Or.inr ⟨rfl, {
      signer := Decidable.not_not.mp c1
      signature := Decidable.not_not.mp c2
      number := by omega
      inTime := by omega
      notTooLong := by omega
      notFrozen := Bool.eq_false_iff.mpr c4
      positive := by omega
      unit := by omega
      feeNonneg := by omega
      feeLimit := by omega
      feeShare := by omega
      approved := Decidable.not_not.mp c7
      transferLimit := by omega
      dailyLimit := by omega
      exposureLimit := by omega
      sentFits := f1
      exposureFits := f2
      numberFits := f3
      after := rfl }⟩
  · exact no nofun

theorem bridge_ok {s l key signed t a x} (h : (bridge s l key signed t a x).2 = .ok) :
    BridgeOk s l key signed t (bridge s l key signed t a x).1 := by
  rcases bridge_cases s l key signed t a x with r | r
  · exact absurd h r.1
  · exact r.2

theorem recordReturn_ok {s l total} (h : (recordReturn s l total).2 = .ok) :
    s.usage.returned < total ∧ total - s.usage.returned ≤ s.usage.exposure ∧
    (recordReturn s l total).1 = { s with usage := {
      day := dayOf l
      sentToday := sentNow s l
      exposure := s.usage.exposure - (total - s.usage.returned)
      returned := total
      transfers := s.usage.transfers } } := by
  revert h
  unfold recordReturn
  rw [usageNow_eq]
  dsimp only
  split
  · simp
  · intro _
    refine ⟨by omega, by omega, rfl⟩

/-- **5.** A refused or aborted call changes nothing. -/
theorem refused_changes_nothing (s : State) (l : Ledger) (op : Op)
    (h : (step s l op).2 ≠ .ok) : (step s l op).1 = s := by
  cases op with
  | bridge key signed t a x =>
    rcases bridge_cases s l key signed t a x with r | r
    · exact r.2
    · exact absurd r.1 h
  | recordReturn auth total =>
    revert h; simp only [step, recordReturn]; repeat' split
    all_goals first | (intro _; rfl) | (intro h; exact absurd rfl h)
  | _ =>
    revert h; simp only [step]; repeat' split
    all_goals first | (intro _; rfl) | (intro h; exact absurd rfl h)

theorem exec_refused {w : World} {l op} (h : (step w.st l op).2 ≠ .ok) :
    exec w (l, op) = w := by
  have hs := refused_changes_nothing w.st l op h
  have hr : record w.st l op (step w.st l op).2 = [] := by
    unfold record
    split
    · rename_i o; exact absurd o h
    · rfl
  simp only [exec, hs, hr, List.nil_append]

/-- The three kinds of accepted call. -/
theorem exec_cases (w : World) (l : Ledger) (op : Op) :
    exec w (l, op) = w ∨
    (∃ key signed t s', BridgeOk w.st l key signed t s' ∧
      exec w (l, op) = ⟨s', ⟨dayOf l, l.sequence, t, key, w.st⟩ :: w.log⟩) ∨
    (∃ total s', op = .recordReturn true total ∧
      w.st.usage.returned < total ∧ total - w.st.usage.returned ≤ w.st.usage.exposure ∧
      s'.usage = ⟨dayOf l, sentNow w.st l, w.st.usage.exposure - (total - w.st.usage.returned),
        total, w.st.usage.transfers⟩ ∧ exec w (l, op) = ⟨s', w.log⟩) ∨
    (∃ s', s'.usage = w.st.usage ∧ exec w (l, op) = ⟨s', w.log⟩) := by
  by_cases h : (step w.st l op).2 = .ok
  · cases op with
    | bridge key signed t a x =>
      right; left
      have h' : (bridge w.st l key signed t a x).2 = .ok := h
      exact ⟨key, signed, t, _, bridge_ok h', by simp [exec, step, record, h']⟩
    | recordReturn auth total =>
      cases auth with
      | false => simp [step] at h
      | true =>
        right; right; left
        have h' : (recordReturn w.st l total).2 = .ok := by simpa [step] using h
        obtain ⟨h1, h2, h3⟩ := recordReturn_ok h'
        exact ⟨total, (recordReturn w.st l total).1, rfl, h1, h2, by rw [h3],
          by simp [exec, step, record]⟩
    | setPolicy auth p =>
      right; right; right
      refine ⟨_, ?_, by simp only [exec, record, List.nil_append]; rfl⟩
      simp only [step]; repeat' split
      all_goals rfl
    | setFrozen auth f =>
      right; right; right
      refine ⟨_, ?_, by simp only [exec, record, List.nil_append]; rfl⟩
      simp only [step]; repeat' split
      all_goals rfl
    | freeze k g v =>
      right; right; right
      refine ⟨_, ?_, by simp only [exec, record, List.nil_append]; rfl⟩
      simp only [step]; repeat' split
      all_goals rfl
    | setAgent auth a =>
      right; right; right
      refine ⟨_, ?_, by simp only [exec, record, List.nil_append]; rfl⟩
      simp only [step]; repeat' split
      all_goals rfl
    | setOwner auth o p =>
      right; right; right
      refine ⟨_, ?_, by simp only [exec, record, List.nil_append]; rfl⟩
      simp only [step]; repeat' split
      all_goals rfl
    | setDestination auth d a =>
      right; right; right
      refine ⟨_, ?_, by simp only [exec, record, List.nil_append]; rfl⟩
      simp only [step]; repeat' split
      all_goals rfl
    | withdrawAll auth b x =>
      right; right; right
      refine ⟨_, ?_, by simp only [exec, record, List.nil_append]; rfl⟩
      simp only [step]; repeat' split
      all_goals rfl
  · exact Or.inl (exec_refused h)

/-! ### Any number of steps -/

/-- **2**, for one accepted bridge, against the treasury as it was at that moment. -/
structure WithinLimits (e : Event) : Prop where
  positive : 0 < e.transfer.amount
  transferLimit : e.transfer.amount ≤ e.before.policy.perTransfer
  unit : e.transfer.amount % 10 = 0 ∧ e.transfer.maxFee % 10 = 0
  feeNonneg : 0 ≤ e.transfer.maxFee
  feeLimit : e.transfer.maxFee ≤ e.before.policy.maxFee
  /-- Fees never exceed a tenth of what is bridged. -/
  feeShare : e.transfer.maxFee ≤ e.transfer.amount / 10
  dailyLimit : (if e.before.usage.day = e.day then e.before.usage.sentToday else 0)
    + e.transfer.amount ≤ e.before.policy.perDay
  exposureLimit : e.before.usage.exposure + e.transfer.amount ≤ e.before.policy.maxExposure
  notFrozen : e.before.frozen = false
  approved : e.before.approved e.transfer.dest = true
  signer : e.signer = e.before.agent
  inTime : e.now ≤ e.transfer.validUntil
  notTooLong : e.transfer.validUntil ≤ e.now + 720

structure Inv (w : World) : Prop where
  books : w.st.usage.exposure + w.st.usage.returned = burned w.log
  exposure : 0 ≤ w.st.usage.exposure
  returned : 0 ≤ w.st.usage.returned
  sent : 0 ≤ w.st.usage.sentToday
  sentFits : w.st.usage.sentToday ≤ maxI128
  exposureFits : w.st.usage.exposure ≤ maxI128
  numbersFit : w.st.usage.transfers ≤ maxU64
  numbers : w.log.map (·.transfer.sequence) = (List.range w.st.usage.transfers).reverse
  limits : ∀ e ∈ w.log, WithinLimits e

theorem Inv.exec {w : World} (h : Inv w) (x : Ledger × Op) : Inv (exec w x) := by
  obtain ⟨l, op⟩ := x
  have hs : 0 ≤ sentNow w.st l ∧ sentNow w.st l ≤ maxI128 := by
    have := h.sent; have := h.sentFits
    unfold sentNow; split <;> (try unfold maxI128 at *) <;> omega
  have h1 := h.books; have h2 := h.exposure; have h3 := h.returned; have h4 := h.exposureFits
  rcases exec_cases w l op with e | ⟨key, signed, t, s', b, e⟩ | ⟨total, s', _, r1, r2, u, e⟩ | ⟨s', u, e⟩
  · rw [e]; exact h
  · rw [e]
    have p := b.positive
    constructor
    · simp only [b.after, burned]; omega
    · simp only [b.after]; omega
    · simp only [b.after]; omega
    · simp only [b.after]; omega
    · simp only [b.after]; exact b.sentFits
    · simp only [b.after]; exact b.exposureFits
    · simp only [b.after]; exact b.numberFits
    · simp only [b.after, List.map_cons, h.numbers, List.range_succ, List.reverse_append,
        List.reverse_cons, List.reverse_nil, List.nil_append, List.singleton_append, b.number]
    · intro e he
      rcases List.mem_cons.mp he with rfl | he
      · exact ⟨b.positive, b.transferLimit, b.unit, b.feeNonneg, b.feeLimit, b.feeShare,
          b.dailyLimit, b.exposureLimit, b.notFrozen, b.approved, b.signer, b.inTime, b.notTooLong⟩
      · exact h.limits e he
  · rw [e]
    constructor
    · simp only [u]; omega
    · simp only [u]; omega
    · simp only [u]; omega
    · simp only [u]; exact hs.1
    · simp only [u]; exact hs.2
    · simp only [u]; omega
    · simp only [u]; exact h.numbersFit
    · simp only [u]; exact h.numbers
    · exact h.limits
  · rw [e]
    constructor
    · simp only [u]; exact h.books
    · simp only [u]; exact h.exposure
    · simp only [u]; exact h.returned
    · simp only [u]; exact h.sent
    · simp only [u]; exact h.sentFits
    · simp only [u]; exact h.exposureFits
    · simp only [u]; exact h.numbersFit
    · simp only [u]; exact h.numbers
    · exact h.limits

theorem Inv.run {w : World} (h : Inv w) (ops : List (Ledger × Op)) : Inv (run w ops) := by
  induction ops generalizing w with
  | nil => exact h
  | cons x xs ih => exact ih (h.exec x)

theorem init_usage {owner agent p l s} (h : init owner agent p l = .ok s) :
    s.usage = ⟨dayOf l, 0, 0, 0, 0⟩ := by
  unfold init at h
  repeat' split at h
  all_goals simp at h
  rw [← h]

theorem Inv.init {owner agent p l s} (h : init owner agent p l = .ok s) : Inv ⟨s, []⟩ := by
  have u := init_usage h
  constructor <;> simp [u, burned, maxI128, maxU64]

section Reachable
variable {owner agent : Nat} {p : Policy} {l₀ : Ledger} {s : State}

/-- **1.** exposure + returned = the sum of all accepted amounts, and exposure ≥ 0. -/
theorem books_balance (h : init owner agent p l₀ = .ok s) (ops : List (Ledger × Op)) :
    let w := run ⟨s, []⟩ ops
    w.st.usage.exposure + w.st.usage.returned = burned w.log ∧ 0 ≤ w.st.usage.exposure :=
  have i := (Inv.init h).run ops
  ⟨i.books, i.exposure⟩

/-- **1.** `returned` never falls, whatever the calls and wherever they start. -/
theorem returned_never_falls (w : World) (ops : List (Ledger × Op)) :
    w.st.usage.returned ≤ (run w ops).st.usage.returned := by
  induction ops generalizing w with
  | nil => exact Int.le_refl _
  | cons x xs ih =>
    refine Int.le_trans ?_ (ih (exec w x))
    obtain ⟨l, op⟩ := x
    rcases exec_cases w l op with e | ⟨_, _, _, _, b, e⟩ | ⟨_, _, _, r1, _, u, e⟩ | ⟨_, u, e⟩ <;> rw [e]
    · exact Int.le_refl _
    · simp only [b.after]; exact Int.le_refl _
    · simp only [u]; omega
    · simp only [u]; exact Int.le_refl _

/-- **2.** Every bridge ever accepted was within every limit of that moment. -/
theorem every_accepted_bridge_is_within_limits (h : init owner agent p l₀ = .ok s)
    (ops : List (Ledger × Op)) : ∀ e ∈ (run ⟨s, []⟩ ops).log, WithinLimits e :=
  ((Inv.init h).run ops).limits

/-- **3.** The accepted sequence numbers, newest first, are exactly n-1, …, 1, 0,
where n is `transfers`. Policy changes, freezes and key rotations are in `ops`. -/
theorem sequence_numbers (h : init owner agent p l₀ = .ok s) (ops : List (Ledger × Op)) :
    let w := run ⟨s, []⟩ ops
    w.log.map (·.transfer.sequence) = (List.range w.st.usage.transfers).reverse ∧
    w.st.usage.transfers = w.log.length ∧
    (w.log.map (·.transfer.sequence)).Nodup := by
  have i := ((Inv.init h).run ops).numbers
  refine ⟨i, ?_, ?_⟩
  · have := congrArg List.length i
    simpa using this.symm
  · rw [i]; exact List.pairwise_reverse.mpr (List.nodup_range.imp Ne.symm)

/-- **5.** Once a lifetime total is recorded, recording it again is refused and
changes nothing, whatever happened in between. -/
theorem same_total_counts_once (w : World) (l₁ l₂ : Ledger) (total : Int) (ops : List (Ledger × Op))
    (h : (step w.st l₁ (.recordReturn true total)).2 = .ok) :
    let w' := run (exec w (l₁, .recordReturn true total)) ops
    step w'.st l₂ (.recordReturn true total) = (w'.st, .err .invalidAmount) := by
  intro w'
  have h' : (recordReturn w.st l₁ total).2 = .ok := by simpa [step] using h
  have first : (exec w (l₁, .recordReturn true total)).st.usage.returned = total := by
    simp [exec, step, (recordReturn_ok h').2.2]
  have mono : total ≤ w'.st.usage.returned := by
    have m := returned_never_falls (exec w (l₁, .recordReturn true total)) ops
    rwa [first] at m
  simp only [step, recordReturn, usageNow_eq]
  simp [mono]

/-- What a Rust caller can pass: a lifetime total that fits i128. -/
def Fits : Op → Prop
  | .recordReturn _ total => total ≤ maxI128
  | _ => True

/-- **6.** Every stored number fits its Rust type after any calls (the two sums
are checked by `add128`; `returned` is an argument that already fits), and the
two subtractions in `record_return` stay in range for every i128 argument that
reaches them. -/
theorem nothing_wraps (h : init owner agent p l₀ = .ok s) (ops : List (Ledger × Op))
    (fits : ∀ x ∈ ops, Fits x.2) :
    let u := (run ⟨s, []⟩ ops).st.usage
    (0 ≤ u.sentToday ∧ u.sentToday ≤ maxI128) ∧ (0 ≤ u.exposure ∧ u.exposure ≤ maxI128) ∧
    (0 ≤ u.returned ∧ u.returned ≤ maxI128) ∧ u.transfers ≤ maxU64 ∧
    ∀ total, u.returned < total → total ≤ maxI128 →
      (0 < total - u.returned ∧ total - u.returned ≤ maxI128) ∧
      (total - u.returned ≤ u.exposure →
        0 ≤ u.exposure - (total - u.returned) ∧ u.exposure - (total - u.returned) ≤ maxI128) := by
  have i := (Inv.init h).run ops
  have r : (run ⟨s, []⟩ ops).st.usage.returned ≤ maxI128 := by
    have start : (World.mk s []).st.usage.returned ≤ maxI128 := by
      simp [init_usage h, maxI128]
    clear i
    revert start fits
    generalize World.mk s [] = w
    induction ops generalizing w with
    | nil => intro _ start; exact start
    | cons x xs ih =>
      intro fits start
      refine ih (exec w x) (fun y hy => fits y (List.mem_cons_of_mem _ hy)) ?_
      have fx := fits x List.mem_cons_self
      obtain ⟨l, op⟩ := x
      rcases exec_cases w l op with e | ⟨_, _, _, _, b, e⟩ | ⟨_, _, o, _, _, u, e⟩ | ⟨_, u, e⟩ <;> rw [e]
      · exact start
      · simp only [b.after]; exact start
      · simp only [u]; subst o; exact fx
      · simp only [u]; exact start
  have h1 := i.exposure; have h2 := i.returned; have h3 := i.exposureFits
  refine ⟨⟨i.sent, i.sentFits⟩, ⟨h1, h3⟩, ⟨h2, r⟩, i.numbersFit, ?_⟩
  intro total _ _
  refine ⟨⟨by omega, by omega⟩, fun _ => ⟨by omega, by omega⟩⟩

/-! ### One UTC day -/

/-- Ledger time never goes back: the only fact about the network used here. -/
def Clock : Nat → List (Ledger × Op) → Prop
  | _, [] => True
  | t, x :: xs => t ≤ x.1.timestamp ∧ Clock x.1.timestamp xs

structure DayInv (w : World) (now : Nat) : Prop where
  notAhead : w.st.usage.day ≤ now / 86400
  past : ∀ e ∈ w.log, e.day ≤ w.st.usage.day
  sent : sentOn w.st.usage.day w.log = w.st.usage.sentToday
  within : ∀ d, sentOn d w.log = 0 ∨
    ∃ e ∈ w.log, e.day = d ∧ sentOn d w.log ≤ e.before.policy.perDay

theorem sentOn_later {d : Nat} {log : List Event} (h : ∀ e ∈ log, e.day < d) : sentOn d log = 0 := by
  induction log with
  | nil => rfl
  | cons e es ih =>
    have h1 := h e List.mem_cons_self
    have h2 := ih fun x hx => h x (List.mem_cons_of_mem _ hx)
    simp only [sentOn, h2]
    rw [ite_eq_right (by omega)]; rfl

/-- The contract's counter is what was really sent on the ledger's day. -/
theorem DayInv.sentNow_eq {w : World} {now : Nat} (h : DayInv w now) (l : Ledger)
    (later : now ≤ l.timestamp) : sentNow w.st l = sentOn (dayOf l) w.log := by
  unfold sentNow
  split
  · rename_i e; rw [← e, h.sent]
  · rename_i ne
    refine (sentOn_later fun e he => ?_).symm
    have h1 := h.past e he
    have h2 := h.notAhead
    have h3 : now / 86400 ≤ l.timestamp / 86400 := Nat.div_le_div_right later
    unfold dayOf at *
    omega

theorem DayInv.exec {w : World} {now : Nat} (h : DayInv w now) (x : Ledger × Op)
    (later : now ≤ x.1.timestamp) : DayInv (exec w x) x.1.timestamp := by
  obtain ⟨l, op⟩ := x
  have hd : w.st.usage.day ≤ dayOf l :=
    Nat.le_trans h.notAhead (Nat.div_le_div_right later)
  have hs := h.sentNow_eq l later
  rcases exec_cases w l op with e | ⟨key, signed, t, s', b, e⟩ | ⟨_, s', _, _, _, u, e⟩ | ⟨s', u, e⟩
  · rw [e]; exact ⟨hd, h.past, h.sent, h.within⟩
  · rw [e]
    have day : s'.usage.day = dayOf l := by rw [b.after]
    have today : sentOn (dayOf l) (⟨dayOf l, l.sequence, t, key, w.st⟩ :: w.log) = sentNow w.st l + t.amount := by
      simp only [sentOn, ite_true, hs]; omega
    refine ⟨by rw [day]; exact Nat.le_refl _, ?_, ?_, ?_⟩
    · intro e he
      rw [day]
      rcases List.mem_cons.mp he with rfl | he
      · exact Nat.le_refl _
      · exact Nat.le_trans (h.past e he) hd
    · rw [day, today, b.after]
    · intro d
      by_cases hd' : dayOf l = d
      · subst hd'
        exact Or.inr ⟨_, List.mem_cons_self, rfl, by rw [today]; exact b.dailyLimit⟩
      · have same : sentOn d (⟨dayOf l, l.sequence, t, key, w.st⟩ :: w.log) = sentOn d w.log := by
          simp [sentOn, hd']
        rw [same]
        rcases h.within d with z | ⟨e, he, h1, h2⟩
        · exact Or.inl z
        · exact Or.inr ⟨e, List.mem_cons_of_mem _ he, h1, h2⟩
  · rw [e]
    refine ⟨by rw [u]; exact Nat.le_refl _, ?_, ?_, h.within⟩
    · intro e he; rw [u]; exact Nat.le_trans (h.past e he) hd
    · rw [u]; exact hs.symm
  · rw [e]
    refine ⟨by rw [u]; exact hd, ?_, ?_, h.within⟩
    · intro e he; rw [u]; exact h.past e he
    · rw [u]; exact h.sent

/-- **4.** What was accepted on any UTC day `d` is at most the `per_day` in force
at one of that day's accepted bridges, so at most the largest one that day. -/
theorem no_day_exceeds_its_limit (h : init owner agent p l₀ = .ok s) (ops : List (Ledger × Op))
    (clock : Clock l₀.timestamp ops) (d : Nat) :
    let log := (run ⟨s, []⟩ ops).log
    sentOn d log = 0 ∨ ∃ e ∈ log, e.day = d ∧ sentOn d log ≤ e.before.policy.perDay := by
  have start : DayInv ⟨s, []⟩ l₀.timestamp := by
    have u := init_usage h
    constructor <;> simp [u, sentOn, dayOf]
  suffices ∀ (ops : List (Ledger × Op)) (w : World) (now : Nat),
      DayInv w now → Clock now ops → ∃ t, DayInv (run w ops) t by
    obtain ⟨_, i⟩ := this ops _ _ start clock
    exact i.within d
  intro ops
  induction ops with
  | nil => intro w now i _; exact ⟨now, i⟩
  | cons x xs ih => intro w now i c; exact ih _ _ (i.exec x c.1) c.2

end Reachable

/-! ### Freezing -/

/-- `freeze` succeeds exactly for the agent, in time, on a treasury that is not
frozen yet, and then changes nothing but `frozen`. -/
theorem freeze_ok (s : State) (l : Ledger) (key : Nat) (signed : Bool) (validUntil : Nat) :
    ((step s l (.freeze key signed validUntil)).2 = .ok ↔
      key = s.agent ∧ signed = true ∧ s.frozen = false ∧
      l.sequence ≤ validUntil ∧ validUntil ≤ l.sequence + 720) ∧
    ((step s l (.freeze key signed validUntil)).2 = .ok →
      (step s l (.freeze key signed validUntil)).1 = { s with frozen := true }) := by
  simp only [step]
  repeat' split
  all_goals simp_all
  all_goals omega

/-- One call on a frozen treasury: it stays frozen and bridges nothing, unless the
owner unfreezes it. -/
theorem exec_frozen {w : World} (h : w.st.frozen = true) (l : Ledger) (op : Op)
    (no : op ≠ .setFrozen true false) :
    (exec w (l, op)).st.frozen = true ∧ (exec w (l, op)).log = w.log := by
  by_cases ok : (step w.st l op).2 = .ok
  · cases op with
    | bridge key signed t a x =>
      have b := (bridge_ok (s := w.st) (l := l) (key := key) (signed := signed) (t := t) (a := a) (x := x) ok).notFrozen
      rw [h] at b; cases b
    | setFrozen auth f =>
      cases auth <;> cases f <;> simp_all [exec, step, record]
    | recordReturn auth total =>
      refine ⟨?_, by simp [exec, record]⟩
      simp only [exec, step, recordReturn]; repeat' split
      all_goals exact h
    | _ =>
      refine ⟨?_, by simp [exec, record]⟩
      simp only [exec, step]; repeat' split
      all_goals first | exact h | rfl
  · rw [exec_refused ok]; exact ⟨h, rfl⟩

/-- Only the owner's `set_frozen(false)` ends a freeze. Until then, whatever else is
called and however often, the treasury stays frozen and no bridge is accepted. -/
theorem only_the_owner_unfreezes (w : World) (ops : List (Ledger × Op)) (h : w.st.frozen = true)
    (no : ∀ x ∈ ops, x.2 ≠ .setFrozen true false) :
    (run w ops).st.frozen = true ∧ (run w ops).log = w.log := by
  induction ops generalizing w with
  | nil => exact ⟨h, rfl⟩
  | cons x xs ih =>
    have one := exec_frozen h x.1 x.2 (no x List.mem_cons_self)
    have rest := ih (exec w x) one.1 fun y hy => no y (List.mem_cons_of_mem _ hy)
    exact ⟨rest.1, rest.2.trans one.2⟩

/-- No bridge is accepted, and so none replaces it, while Circle's contract still has
an allowance that the owner gave it. -/
theorem the_owners_allowance_stays (s : State) (l : Ledger) (key : Nat) (signed : Bool)
    (t : Transfer) (x : Bool) : (step s l (.bridge key signed t true x)).2 ≠ .ok := by
  let P (r : State × Outcome) : Prop := r.2 ≠ .ok
  suffices P (bridge s l key signed t true x) from this
  unfold bridge
  dsimp only
  iterate 8 refine ite_elim P (fun _ => nofun) fun _ => ?_
  split
  · refine ite_elim P (fun _ => nofun) fun _ => ?_
    refine ite_elim P (fun _ => nofun) fun _ => ?_
    exact ite_elim P (fun _ => nofun) fun no => absurd rfl no
  · nofun

/-- The proofs are not about an empty set: a treasury exists and accepts a bridge. -/
example : ((do
    let s ← init 1 2 ⟨100, 100, 100, 10⟩ ⟨86400, 5⟩
    let w := run ⟨s, []⟩ [
      (⟨86400, 5⟩, .setDestination true 7 true),
      (⟨86400, 5⟩, .bridge 2 true ⟨100, 7, 10, 0, 725⟩ false true)]
    pure w.log.length) : Except Error Nat) = .ok 1 := rfl

end Treasury
