import Lean

namespace Judgment
open Lean

structure Pool where
  count : Nat
  sides : Nat
  deriving FromJson

structure Setting where
  successThrough : Nat
  factors : List (String × Int)
  deriving ToJson

structure Extension where
  actor : String
  adjustment : Int
  -- none は要求なし。some false は確定済みの裏付けなし。
  skill : Option Bool
  material : Option Bool
  deriving FromJson

structure Policy where
  baseAdjustment : Int := 0
  extension : Option Extension := none
  deriving FromJson

private def add (active : Bool) (key : String) (value : Int) : List (String × Int) :=
  if active then [(key, value)] else []

-- 製作・行為・目撃・捜索に共通。理由と補正値は同じ列から得る。
def setting (pool : Pool) (policy : Policy) (actor : String)
    (skill practice : Bool) (rest : List (String × Int)) : Setting :=
  let extensionBonus := match policy.extension with
    | some e => add (e.actor == actor && e.adjustment != 0) "extension" e.adjustment
    | none => []
  let others := rest ++ add (policy.baseAdjustment != 0) "world" policy.baseAdjustment ++ extensionBonus
  let factors := if skill then ("skill", 2) :: others
    else if practice then ("practice", 2) :: others else others
  let base := pool.count * (pool.sides + 1) / 2
  let total := (base : Int) + (factors.map Prod.snd).sum
  ⟨max pool.count (min (pool.count * pool.sides - 1) total.toNat), factors⟩

theorem setting_bounds (p : Pool) (policy : Policy) (actor : String) (skill practice : Bool) (xs : List (String × Int))
    (hc : 0 < p.count) (hs : 2 ≤ p.sides) :
    p.count ≤ (setting p policy actor skill practice xs).successThrough ∧
    (setting p policy actor skill practice xs).successThrough < p.count * p.sides := by
  have h := Nat.mul_le_mul_left p.count hs
  simp only [setting]
  omega

theorem skill_once (p : Pool) (policy : Policy) (actor : String) (practice : Bool) (xs : List (String × Int)) :
    (setting p policy actor true practice xs).factors =
      ("skill", 2) :: (setting p policy actor false false xs).factors ∧
    setting p policy actor true practice xs = setting p policy actor true false xs := by
  simp [setting]

theorem other_actor (p : Pool) (base : Int) (e : Extension) (actor : String)
    (skill practice : Bool) (xs : List (String × Int)) (h : e.actor ≠ actor) :
    setting p ⟨base, some e⟩ actor skill practice xs =
    setting p ⟨base, none⟩ actor skill practice xs := by
  simp [setting, h, add]

private def score (a : Json) (key : String) : Option JsonNumber :=
  (a.getObjValD key).getNum?.toOption

private def yes (a : Json) (key : String) : Bool :=
  (score a key).any fun n => !(n < 0.8)

private def uncertain (a : Json) (key : String) : Bool :=
  match score a key with
  | none => true
  | some n => decide (0.2 < n ∧ n < 0.8)

def authorize (e : Extension) (a : Json) : Option (String × String) :=
  let keys := ["lawCondition", "lawOutcome"] ++
    (if e.skill.isSome then ["lawSkill"] else []) ++
    (if e.material.isSome then ["lawMaterial"] else [])
  if e.skill == some false then some ("lawUnmet", "lawSkill")
  else if e.material == some false then some ("lawUnmet", "lawMaterial")
  else if let some k := keys.find? (uncertain a) then some ("lawUnknown", k)
  else if let some k := keys.find? (!yes a ·) then some ("lawUnmet", k)
  else none

theorem authorized (e : Extension) (a : Json) (ok : authorize e a = none) :
    yes a "lawCondition" ∧ yes a "lawOutcome" ∧
    (e.skill.isSome → e.skill = some true ∧ yes a "lawSkill") ∧
    (e.material.isSome → e.material = some true ∧ yes a "lawMaterial") := by
  rcases e with ⟨_, _, skill, material⟩
  cases skill <;> cases material <;> simp [authorize] at ok ⊢
  all_goals
    repeat' split at ok
    all_goals first | contradiction | (simp at *; grind)

structure Check where
  actor : String
  opposed : Bool
  strikes : Nat
  deriving FromJson

private def check (p : Pool) (policy : Policy) (a : Json) (i : Nat) (c : Check) : Setting :=
  let pos := fun name => yes a s!"s{i}{name}"
  setting p policy c.actor (pos "Skill") (pos "Practice") (
    add (pos "Support") "support" 1 ++
    add (pos "Adverse") "adverse" (-1) ++
    add (pos "Scale") "scale" (-2) ++
    add (c.opposed && pos "OpposingSkill") "opposingSkill" (-2) ++
    add (c.opposed && pos "OpposingSupport") "opposingSupport" (-1) ++
    add (c.opposed && pos "OpposingAdverse") "opposingAdverse" 1 ++
    add (c.strikes > 1) "series" ((c.strikes - 1 : Nat) * (if pos "Series" then -2 else -3 : Int)))

structure Material where
  id : String
  count : Nat
  leaves : Bool
  payment : Bool
  deriving FromJson

structure Source where
  count : Nat
  candidates : Array Material
  deriving FromJson

structure Craft where
  actor : String
  declaredOnly : Bool
  skill : Bool
  practice : Bool
  fromPlace : Bool
  fumble : Bool
  consume : Array Material
  candidates : Array Material
  ground : Array Source
  deriving FromJson

structure Result where
  settings : List Setting := []
  issue : Option String := none
  review : Option String := none
  advance : Option Nat := none
  consume : Array Nat := #[]
  pickup : Array Nat := #[]
  ambiguous : Option Nat := none
  gathered : Bool := false
  apply : Bool := false
  fumbleThrough : Option Nat := none
  methodSupported : Bool := false
  verdicts : Json := Json.mkObj []
  certainThrough : Option Nat := none
  deriving ToJson

-- advance は1始まり。該当なしは0、照合の対象がなければ none。
private def reservation (a : Json) (questions : List String) : Result := Id.run do
  let unknown : Result := { issue := some "reservationUnknown" }
  if questions.contains "reservationConflict" then
    if uncertain a "reservationConflict" then return unknown
    if yes a "reservationConflict" then return { issue := some "reservationConflict" }
  let advances := questions.filter (·.startsWith "advance")
  if advances.isEmpty then return {}
  let mut best := 0
  let mut top : JsonNumber := 0
  for key in advances, i in [:advances.length] do
    if uncertain a key then return unknown
    let fit := (score a key).getD 0
    if yes a key && top < fit then
      best := i + 1
      top := fit
  return { advance := some best }

private def craft (p : Pool) (policy : Policy) (a : Json) (questions : List String) (c : Craft) : Result := Id.run do
  let pos := yes a
  if pos "personEffect" then return { issue := some "personEffect" }
  let conflicts := ["storageConflict", "productConflict", "revisionConflict", "forbidden",
    "overclaim", "materialConflict", "skillConflict", "aidConflict"]
  for k in conflicts do
    if questions.contains k && pos k then return { issue := some k }
  for k in questions do
    if (conflicts.contains k || ["risk", "personEffect"].contains k ||
        k.startsWith "consume" || k.startsWith "pickup") && uncertain a k then
      -- 本人の品・技能だけなら範囲の曖昧さだけを許す。欠答と他の照合は免除しない。
      if k == "overclaim" && c.declaredOnly && (score a k).isSome &&
          !(c.fromPlace && (pos "directSupply" || uncertain a "directSupply")) then continue
      let key := if k.startsWith "consume" || k.startsWith "pickup" then "materialConflict" else k
      return { issue := some "unknown", review := (score a k).map fun _ => key }
  if questions.contains "strict" && !pos "strict" then
    return { issue := some (if uncertain a "strict" then "strictUnknown" else "strict") }
  let mut r := reservation a questions
  if r.issue.isSome then return r
  let mut used := c.consume
  for m in c.candidates, i in [:c.candidates.size] do
    if pos s!"consume{i}" then
      r := { r with consume := r.consume.push i }
      used := used.push m
  for g in c.ground, i in [:c.ground.size] do
    if pos s!"pickup{i}" then
      r := { r with gathered := true }
      let selected := used.filter fun m => !m.leaves && g.candidates.any (·.id == m.id)
      if !selected.isEmpty then
        if (selected.map (·.count)).toList.sum != g.count then return { issue := some "quantity" }
      else if let [candidate] := g.candidates.toList then
        used := used.push { candidate with count := g.count }
        r := { r with pickup := r.pickup.push i }
      else return { issue := some "ambiguous", ambiguous := some i }
  -- 代価の消費と危険を先に確定する。0 SPになり得る場合だけ取り分けの確度が必要。
  let checkSupply := questions.contains "directSupply"
  let canSupply := c.fromPlace && checkSupply && !pos "risk" && !used.any (·.payment)
  if checkSupply && (score a "directSupply").isNone then return { issue := some "unknown" }
  if canSupply && uncertain a "directSupply" then
    return { issue := some "unknown", review := some "directSupply" }
  if pos "risk" && !c.fumble then return { issue := some "risk" }
  let limit := setting p policy c.actor (c.skill && pos "skill") (c.practice && pos "practice") (
    add (pos "property") "property" 1 ++
    add (pos "adverse") "adverse" (-1) ++
    add (pos "scale") "scale" (-2))
  return { r with
    settings := [limit]
    apply := canSupply && pos "directSupply"
    fumbleThrough := if pos "risk" then some p.count else none
    methodSupported := pos "methodSupported" }

-- 拒否条件と任意の加点を区別する。未照合の回答を否定や許可に変えない。
private def verdicts (a : Json) (qs : List String) : Json :=
  Json.mkObj <| qs.map fun k =>
    (k, if uncertain a k then Json.null
        else if k == "recorded" then toJson ((score a k).any fun n => !(n < 0.85))
        else toJson (yes a k))

def evaluate (j : Json) : Except String Json := do
  let p ← j.getObjValAs? Pool "pool"
  if p.count == 0 || p.sides < 2 || p.count * p.sides > 2147483647 then throw "invalid dice"
  let answers ← j.getObjVal? "answers"
  let questions ← j.getObjValAs? (List String) "questions"
  let policy := (← fromJson? (α := Option Policy) (j.getObjValD "policy")).getD {}
  let proposal ← fromJson? (α := Option Craft) (j.getObjValD "craft")
  let checks ← if proposal.isSome then pure [] else j.getObjValAs? (List Check) "checks"
  if let some e := policy.extension then
    if proposal.any (·.actor == e.actor) || checks.any (·.actor == e.actor) then
      if let some (reason, key) := authorize e answers then
        let review := if reason == "lawUnknown" && (score answers key).isNone then none else some key
        return toJson ({issue := some reason, review} : Result)
  if let some c := proposal then return toJson (craft p policy answers questions c)
  return toJson { (reservation answers questions) with
    settings := checks.mapIdx (check p policy answers)
    verdicts := verdicts answers questions
    fumbleThrough := if questions.contains "risk" && yes answers "risk" then some p.count else none
    certainThrough := if questions.contains "certain" && yes answers "certain" then some (p.count*p.sides) else none }

end Judgment
