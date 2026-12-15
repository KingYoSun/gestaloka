import Lean

/- 検証用の局所状態。添字が同じ間は、所持者と品の組は同じ。
   from = none は世界側の新規付与。提案だけでは許可にならない。 -/
structure Op where
  «from» : Option Nat
  to : Nat
  count : Nat
  deriving DecidableEq, Lean.FromJson

structure Trial where
  proposed : Op
  allowed : Option Op
  needsReceipt : Bool
  accepted : Option Op
  deriving Lean.FromJson

structure Scenario where
  stock : List Nat
  reserved : List Nat
  steps : List Trial
  deriving Lean.FromJson

def limit : Nat := 9007199254740991

def Valid (r s : List Nat) : Prop :=
  s.length = r.length ∧ ∀ i, i < s.length → r[i]?.getD 0 ≤ s[i]?.getD 0 ∧ s[i]?.getD 0 ≤ limit

def loaded (r s : List Nat) : Bool :=
  s.length == r.length && (List.range s.length).all fun i =>
    decide (r[i]?.getD 0 ≤ s[i]?.getD 0 ∧ s[i]?.getD 0 ≤ limit)

theorem loaded_iff (r s : List Nat) : loaded r s = true ↔ Valid r s := by
  simp [loaded, Valid, List.all_eq_true]

def canTake (r s : List Nat) (o : Op) : Bool :=
  match o.from with
  | none => true
  | some i => decide (i < s.length ∧ i ≠ o.to ∧ r[i]?.getD 0 + o.count ≤ s[i]?.getD 0)

def change (o : Op) (i n : Nat) : Nat :=
  if o.from = some i then n - o.count else if o.to = i then n + o.count else n

def step (r s : List Nat) (t : Trial) : Option (List Nat) :=
  let o := t.proposed
  if t.allowed = some o ∧ (t.needsReceipt = true → t.accepted = t.allowed) ∧
     0 < o.count ∧ o.to < s.length ∧ s[o.to]?.getD 0 + o.count ≤ limit ∧ canTake r s o = true
  then some (s.mapIdx (change o)) else none

-- 受理した一手を、許可と前後の残数だけで記述する。減算の切り捨てで不足を隠さない。
def Exact (s z : List Nat) (t : Trial) : Prop :=
  t.allowed = some t.proposed ∧ (t.needsReceipt = true → t.accepted = some t.proposed) ∧
  0 < t.proposed.count ∧ t.proposed.to < s.length ∧ z.length = s.length ∧
  z[t.proposed.to]?.getD 0 = s[t.proposed.to]?.getD 0 + t.proposed.count ∧
  (∀ i, t.proposed.from = some i →
    i < s.length ∧ z[i]?.getD 0 + t.proposed.count = s[i]?.getD 0) ∧
  (∀ i, t.proposed.from ≠ some i → t.proposed.to ≠ i → z[i]? = s[i]?)

private theorem read_change (s : List Nat) (o : Op) {i : Nat} (hi : i < s.length) :
    (s.mapIdx (change o))[i]?.getD 0 = change o i (s[i]?.getD 0) := by
  simp [hi]

theorem preserves {r s z : List Nat} {t : Trial} (valid : Valid r s)
    (ok : step r s t = some z) : Valid r z ∧ Exact s z t := by
  simp only [step] at ok
  split at ok
  next guard =>
    obtain ⟨permit, receipt, positive, target, fits, take⟩ := guard
    have src : ∀ i, t.proposed.from = some i →
        i < s.length ∧ i ≠ t.proposed.to ∧ r[i]?.getD 0 + t.proposed.count ≤ s[i]?.getD 0 := by
      intro i h
      simpa [canTake, h] using take
    have distinct : t.proposed.from ≠ some t.proposed.to :=
      fun h => (src _ h).2.1 rfl
    injection ok with eq
    subst z
    constructor
    · refine ⟨by simp [valid.1], ?_⟩
      intro i hi
      simp only [List.length_mapIdx] at hi
      have old := valid.2 i hi
      rw [read_change s t.proposed hi]
      unfold change
      split
      next h => have bound := (src i h).2.2; omega
      next =>
        split
        next h => subst i; omega
        next => exact old
    · refine ⟨permit, fun h => (receipt h).trans permit, positive, target, by simp, ?_, ?_, ?_⟩
      · rw [read_change s t.proposed target]
        simp [change, distinct]
      · intro i h
        obtain ⟨hi, _, enough⟩ := src i h
        refine ⟨hi, ?_⟩
        rw [read_change s t.proposed hi]
        simp [change, h]
        omega
      · intro i h k
        by_cases hi : i < s.length
        · simp [hi, change, h, k]
        · simp [Nat.le_of_not_lt hi]
  next => contradiction

def play (r s : List Nat) : List Trial → Option (List Nat)
  | [] => some s
  | t :: ts => (step r s t).bind fun next => play r next ts

def run (x : Scenario) : Option (List Nat) :=
  if loaded x.reserved x.stock then play x.reserved x.stock x.steps else none

-- 中間状態もすべて検査対象。最後に帳尻だけが合う列を除く。
inductive Trace (r : List Nat) : List Nat → List Trial → List Nat → Prop
  | done {s} : Valid r s → Trace r s [] s
  | more {s mid z t ts} : Valid r s → Exact s mid t → Trace r mid ts z → Trace r s (t :: ts) z

theorem sound (x : Scenario) (z : List Nat) (ok : run x = some z) :
    Trace x.reserved x.stock x.steps z ∧ Valid x.reserved z := by
  have go (ts : List Trial) (s : List Nat) (h : Valid x.reserved s)
      (done : play x.reserved s ts = some z) : Trace x.reserved s ts z ∧ Valid x.reserved z := by
    induction ts generalizing s with
    | nil =>
      simp [play] at done
      subst z
      exact ⟨.done h, h⟩
    | cons t ts ih =>
      cases e : step x.reserved s t with
      | none => simp [play, e] at done
      | some mid =>
        obtain ⟨next, exactStep⟩ := preserves h e
        obtain ⟨rest, final⟩ := ih mid next (by simpa [play, e] using done)
        exact ⟨.more h exactStep rest, final⟩
  unfold run at ok
  split at ok
  next h => exact go _ _ ((loaded_iff _ _).mp h) ok
  next => contradiction

#print axioms sound

def main : IO Unit := do
  let input ← (← IO.getStdin).readToEnd
  let cases ← IO.ofExcept <| Lean.Json.parse input >>= Lean.fromJson? (α := Array Lean.Json)
  IO.println <| Lean.Json.compress <| Lean.toJson <| cases.map fun j =>
    (Lean.fromJson? (α := Scenario) j).toOption.bind run
