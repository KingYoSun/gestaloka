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

-- 手段の届く範囲を超える見込みに比例して、加点と減点を終えた上限を最小値まで下げる。0.2以下は下げない。
def lower (pool : Pool) (s : Setting) (reach : Option JsonNumber) : Setting :=
  let ⟨m, e⟩ := reach.getD 0
  let unit : Nat := 10 ^ e
  let room : Nat := s.successThrough - pool.count
  -- 四捨五入した room * (reach - 0.2) / 0.8
  let drop : Nat := min room ((room * (5 * m - unit).toNat * 2 + 4 * unit) / (8 * unit))
  { successThrough := s.successThrough - drop, factors := s.factors ++ add (drop != 0) "reach" (-drop) }

theorem lower_bounds (p : Pool) (s : Setting) (reach : Option JsonNumber) (h : p.count ≤ s.successThrough) :
    p.count ≤ (lower p s reach).successThrough ∧
    (lower p s reach).successThrough ≤ s.successThrough :=
  ⟨Nat.le_trans (by omega : p.count ≤ s.successThrough - (s.successThrough - p.count))
    (Nat.sub_le_sub_left (Nat.min_le_left _ _) _), Nat.sub_le _ _⟩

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
  -- 出現時の設定にある、対抗を受けるときの補正。
  adjustment : Int := 0
  deriving FromJson

private def check (p : Pool) (policy : Policy) (a : Json) (prepared : Option String) (i : Nat) (c : Check) : Setting :=
  let pos := fun name => yes a s!"s{i}{name}"
  -- 相手に付いた不利な状態は、照合した1件ごとに数える。
  let adverse := ([0, 1, 2].filter fun n => pos s!"OpposingAdverse{n}").length
  lower p (setting p policy c.actor (pos "Skill") (pos "Practice") (
    add (prepared == some c.actor) "preparation" 1 ++
    add (pos "Support") "support" 1 ++
    add (pos "Adverse") "adverse" (-1) ++
    add (pos "Scale") "scale" (-2) ++
    add (c.opposed && pos "OpposingSkill") "opposingSkill" (-2) ++
    add (c.opposed && pos "OpposingSupport") "opposingSupport" (-1) ++
    add (c.opposed && adverse > 0) "opposingAdverse" (2 * adverse : Nat) ++
    add (c.opposed && c.adjustment != 0) "opposingStrength" c.adjustment ++
    add (c.strikes > 1) "series" ((c.strikes - 1 : Nat) * (if pos "Series" then -2 else -3 : Int)))) (score a s!"s{i}Reach")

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
  increase : Bool
  skill : Bool
  practice : Bool
  fromPlace : Bool
  optionalProduct : Bool := false
  consume : Array Material
  ground : Array Source
  deriving FromJson

structure Result where
  settings : List Setting := []
  issue : Option String := none
  review : Option String := none
  advance : Option Nat := none
  pickup : Array Nat := #[]
  ambiguous : Option Nat := none
  gathered : Bool := false
  apply : Bool := false
  omitProduct : Bool := false
  fumbleThrough : Option Nat := none
  fumbleMinutes : Nat := 30
  methodSupported : Bool := false
  verdicts : Json := Json.mkObj []
  deriving ToJson

-- 危険の有無と程度は別の照合。両端のどちらか一方だけを確認できたときに限り中度から変える。
private def duration (a : Json) : Nat :=
  if uncertain a "riskMinor" || uncertain a "riskSevere" then 30
  else if yes a "riskMinor" == yes a "riskSevere" then 30
  else if yes a "riskMinor" then 5 else 120

-- 拒否条件と任意の加点を区別する。未照合の回答を否定や許可に変えない。
private def verdicts (a : Json) (qs : List String) : Json :=
  Json.mkObj <| qs.map fun k =>
    (k, if uncertain a k then Json.null
        else if k == "recorded" then toJson ((score a k).any fun n => !(n < 0.85))
        else toJson (yes a k))

-- 段取りの食い違いは、分かるときだけ断る。要件は、今回の行動に当たると分かるときだけ数える。
-- advance は1始まり。該当なしは0、照合の対象がなければ none。
private def reservation (a : Json) (questions : List String) : Result := Id.run do
  let unknown : Result := { issue := some "reservationUnknown" }
  if questions.contains "reservationConflict" then
    if (score a "reservationConflict").isNone then return unknown
    if yes a "reservationConflict" then return { issue := some "reservationConflict" }
  let advances := questions.filter (·.startsWith "advance")
  if advances.isEmpty then return {}
  let mut best := 0
  let mut top : JsonNumber := 0
  for key in advances, i in [:advances.length] do
    if (score a key).isNone then return unknown
    let fit := (score a key).getD 0
    if yes a key && top < fit then
      best := i + 1
      top := fit
  return { advance := some best }

private def craft (p : Pool) (policy : Policy) (a : Json) (questions : List String) (c : Craft) : Result := Id.run do
  let pos := yes a
  let conflicts := ["personEffect", "storageConflict", "productConflict", "revisionConflict", "forbidden",
    "overclaim", "materialConflict", "skillConflict", "aidConflict", "excess"]
  for k in conflicts do
    if questions.contains k && pos k then return { issue := some k }
  for k in questions do
    if (conflicts.contains k || k == "risk" ||
        k.startsWith "pickup") && uncertain a k then
      -- 数値のある曖昧な回答だけ、追加の効果・優遇を外して本体を判定する。他の人物への作用・禁止・材料・元技能の指定・個数は、当たると分かるときだけ断る。
      if (score a k).isSome && (["risk", "personEffect", "forbidden", "materialConflict", "skillConflict", "excess"].contains k || (k == "overclaim" && !c.increase) ||
          (k == "productConflict" && c.optionalProduct)) then continue
      let key := if k.startsWith "pickup" then "materialConflict" else k
      return { issue := some "unknown", review := (score a k).map fun _ => key }
  if questions.contains "strict" && !pos "strict" then
    return { issue := some (if uncertain a "strict" then "strictUnknown" else "strict") }
  let mut r := reservation a questions
  if r.issue.isSome then return r
  let mut used := c.consume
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
  -- 現在地からの取り分けは、代価・危険・制限に当たると分かるときと、個数が多すぎるか決めきれないときだけ抽選に回す。
  let checkSupply := questions.contains "supplyLimit"
  if checkSupply && (score a "supplyLimit").isNone then return { issue := some "unknown" }
  let limit := lower p (setting p policy c.actor (c.skill && pos "skill") (c.practice && pos "practice") (
    add (questions.contains "preparation" && pos "preparation") "preparation" 1 ++
    add (pos "property") "property" 1 ++
    add (pos "adverse") "adverse" (-1))) (score a "reach")
  return { r with
    settings := [limit]
    apply := c.fromPlace && checkSupply && !pos "supplyLimit" && !pos "risk" &&
      !["personEffect", "overclaim", "materialConflict", "forbidden", "feasible", "excess"].any (fun k => questions.contains k && uncertain a k) && !used.any (·.payment)
    omitProduct := c.optionalProduct && questions.contains "productConflict" && uncertain a "productConflict"
    fumbleMinutes := duration a
    fumbleThrough := if pos "risk" then some p.count else none
    methodSupported := pos "methodSupported" }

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
  if let some c := proposal then return toJson { (craft p policy answers questions c) with
    verdicts := verdicts answers questions }
  let prepared := if questions.contains "preparation" && yes answers "preparation" then
      checks.head?.map (·.actor) else none
  return toJson { (reservation answers questions) with
    settings := checks.mapIdx (check p policy answers prepared)
    verdicts := verdicts answers questions
    fumbleMinutes := duration answers
    fumbleThrough := if questions.contains "risk" && yes answers "risk" then some p.count else none }

end Judgment
