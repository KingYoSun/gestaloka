import World
import Judgment
import Receipt
import Graph

namespace Rules
open Lean

-- 出目はサーバーから届く。保存済みの上限も同じ関数で解釈する。
def passed (roll through : Int) : Bool := decide (roll ≤ through)

theorem passed_iff (roll through : Int) :
    passed roll through = true ↔ roll ≤ through := by simp [passed]

def effects (success : Bool) (timing : Array Bool) : List Nat :=
  (List.range timing.size).filter fun i => success || timing[i]?.getD false

theorem effects_iff (ok : Bool) (whenUsed : Array Bool) (i : Nat) :
    i ∈ effects ok whenUsed ↔ i < whenUsed.size ∧ (ok = true ∨ whenUsed[i]?.getD false = true) := by
  simp [effects]

-- 同じ案を対象別に判定した場合も、抽選した親案ごとに一度だけ課す。
def charge (free : Bool) (parents : List Nat) :=
  if free then 0 else parents.eraseDups.length

-- 所持の減算・加算を、渡し手と受け手の2枠に射影する。
-- 世界での移動元・移動先、所持、受領の照合は参照情報を構成する側が担う。
def balance (stock reserved count : Nat) (credit : Bool) : Option Nat := do
  let op : Op := if credit then ⟨none,0,count⟩ else ⟨some 0,1,count⟩
  let s : Scenario := ⟨[stock,0], [reserved,0], [⟨op,some op,false,none⟩]⟩
  let z ← run s
  z[0]?

def pick : List Nat → Nat → Nat
  | [], _ => 0
  | n :: ns, x => if x < n then 0 else pick ns (x - n) + 1

structure Authority where
  scopes : List String
  maxAdjustment : Nat
  maxOutput : Nat
  deriving FromJson

-- 本人が相手を選ぶ枠。optionsは、選べるIDを一覧で決めた枠だけが持つ。
structure Slot where
  name : String
  options : Option (List String)
  deriving FromJson

structure Law where
  scope : String
  adjustment : Int
  maxOutput : Nat
  requireSkill : Option Bool
  requireMaterial : Option Bool
  minMinutes : Option Nat
  slots : Option (List Slot)
  deriving FromJson

def filled (slots : List Slot) (picks : List (String × String)) : Bool :=
  picks.map Prod.fst == slots.map Slot.name &&
    (slots.zip picks).all fun (s, p) => s.options.all (·.contains p.2)

def delegated (w : Authority) (e : Law) : Bool :=
  decide (e.scope ∈ w.scopes ∧ e.adjustment.natAbs ≤ w.maxAdjustment ∧
    0 < e.maxOutput ∧ e.maxOutput ≤ w.maxOutput)

theorem delegated_bounds (w : Authority) (e : Law) (h : delegated w e = true) :
    e.scope ∈ w.scopes ∧ e.adjustment.natAbs ≤ w.maxAdjustment ∧
    0 < e.maxOutput ∧ e.maxOutput ≤ w.maxOutput := by
  simpa [delegated] using h

-- 枠は書かれた順に1回ずつ埋まり、一覧で決めた枠の相手はその一覧から選ばれる。
theorem filled_within {slots : List Slot} {picks : List (String × String)}
    (h : filled slots picks = true) :
    picks.map Prod.fst = slots.map Slot.name ∧
    ∀ x ∈ slots.zip picks, ∀ xs, x.1.options = some xs → x.2.2 ∈ xs := by
  simp only [filled, Bool.and_eq_true, beq_iff_eq, List.all_eq_true] at h
  refine ⟨h.1, fun x hx xs hs => ?_⟩
  simpa [hs] using h.2 x hx

def admissible (w : Authority) (e : Law) (scope : String) (outputs : List (List Nat))
    (minutes : Nat) (picks : List (String × String)) : Option String :=
  if !delegated w e then some "authority"
  else if e.scope ≠ scope then some "scope"
  else if minutes < e.minMinutes.getD 0 then some "minutes"
  else if outputs.isEmpty || outputs.any (fun xs => xs.sum = 0 || xs.sum > e.maxOutput)
    then some "count"
  else if !filled (e.slots.getD []) picks then some "picks" else none

theorem admissible_scope {w : Authority} {e : Law} {s : String} {ns : List (List Nat)} {m : Nat}
    {ps : List (String × String)} (ok : admissible w e s ns m ps = none) :
    delegated w e = true ∧ e.scope = s ∧ e.minMinutes.getD 0 ≤ m ∧
    (∀ plan ∈ ns, 0 < plan.sum ∧ plan.sum ≤ w.maxOutput) ∧
    filled (e.slots.getD []) ps = true := by
  unfold admissible at ok
  split at ok
  · contradiction
  next h =>
    have grant : delegated w e = true := by simpa using h
    have cap := (delegated_bounds w e grant).2.2.2
    split at ok
    · contradiction
    next he =>
      split at ok
      · contradiction
      next hm =>
        split at ok
        · contradiction
        next hn =>
          refine ⟨grant, by simpa using he, by omega, ?_, by
            split at ok
            · contradiction
            next hp => simpa using hp⟩
          intro plan hp
          have bound : ¬(plan.sum = 0 ∨ plan.sum > e.maxOutput) := by
            intro bad
            apply hn
            simp only [Bool.or_eq_true, List.any_eq_true]
            exact Or.inr ⟨plan,hp,by simpa using bad⟩
          omega

def evaluate (j : Json) : Except String Json := do
  match ← j.getObjValAs? String "kind" with
  | "graph" => Graph.evaluate j
  | "receipt" => Receipt.evaluate j
  | "judge" => Judgment.evaluate j
  | "proposal" => return toJson (Judgment.proposal (j.getObjValD "answers"))
  | "application" =>
    return toJson (admissible (← j.getObjValAs? Authority "world") (← j.getObjValAs? Law "law")
      (← j.getObjValAs? String "scope") (← j.getObjValAs? (List (List Nat)) "outputs")
      (← j.getObjValAs? Nat "minutes") (← j.getObjValAs? (List (String × String)) "picks"))
  | "delegate" =>
    return toJson (delegated (← j.getObjValAs? Authority "world") (← j.getObjValAs? Law "law"))
  | "outcome" =>
    let roll ← j.getObjValAs? Int "roll"
    let limits ← j.getObjValAs? (List Int) "limits"
    return toJson (limits.map (passed roll))
  | "effects" =>
    return toJson (effects (← j.getObjValAs? Bool "success") (← j.getObjValAs? (Array Bool) "used"))
  | "advantage" =>
    let a ← j.getObjValAs? Bool "requirements"
    let b ← j.getObjValAs? Bool "growth"
    let wait ← j.getObjValAs? Nat "minutes"
    return toJson (a || b || wait ≥ 60)
  | "better" =>
    let a ← j.getObjValAs? Nat "first"
    let b ← j.getObjValAs? Nat "second"
    return toJson (min a b)
  | "charge" =>
    return toJson (charge (← j.getObjValAs? Bool "free") (← j.getObjValAs? (List Nat) "parents"))
  | "balance" =>
    let n ← j.getObjValAs? Nat "stock"
    let reserved ← j.getObjValAs? Nat "reserved"
    let count ← j.getObjValAs? Nat "count"
    return toJson (balance n reserved count (← j.getObjValAs? Bool "credit"))
  | "pick" =>
    let ws ← j.getObjValAs? (List Nat) "weights"
    let some offset := (← j.getObjValAs? String "offset").toNat? | throw "invalid draw"
    if offset ≥ ws.sum then throw "draw outside table"
    return toJson (pick ws offset)
  | _ => throw "unknown rule"

end Rules
