import Lean

namespace Receipt
open Lean

structure Request where
  recipients : List String
  decided : List String
  declined : List String
  actor : Option String -- none は同行の回答期限
  accept : Bool
  instant : Bool
  perRecipient : Bool
  locates : Option (List String)
  departAlone : Bool
  scopes : List (String × String)
  deriving FromJson

structure Result where
  state : String
  decided : List String
  declined : List String
  unanswered : List String
  deriving ToJson

def decide (q : Request) : Result :=
  let duplicate := q.actor.any (q.decided.contains ·)
  let reject := q.actor.isSome && !q.accept &&
    (q.instant || (!q.perRecipient && q.locates.isNone))
  let reply := if duplicate || reject then [] else q.actor.toList
  let decided := q.decided ++ reply
  let declined := if q.accept then q.declined else q.declined ++ reply
  let unanswered := q.recipients.filter (!decided.contains ·)
  let moves := q.locates.any (·.any fun id => !declined.contains id && !unanswered.contains id)
  let state :=
    if duplicate then "waiting"
    else if reject then "rejected"
    else if q.actor.isSome && !unanswered.isEmpty then "waiting"
    else if q.actor.isNone && (!moves || (!q.departAlone && decided.length == declined.length)) then "expired"
    else if (q.locates.isSome && !moves) ||
        (q.perRecipient && declined.length == q.recipients.length) then "rejected"
    else if q.scopes.all (fun p => p.1 == p.2) then "ready" else "changed"
  ⟨state, decided, declined, unanswered⟩

-- 部分受領でも、確定に進める対象は未回答者・辞退者を除いた承認者に限る。
theorem ready_authorized (q : Request) (ok : (decide q).state = "ready") :
    (∀ p ∈ q.scopes, p.1 = p.2) ∧
    ∀ id ∈ q.recipients, id ∉ (decide q).unanswered ++ (decide q).declined →
      id ∈ (decide q).decided ∧ id ∉ (decide q).declined := by
  constructor
  · have agree : (q.scopes.all fun p => p.1 == p.2) = true := by
      simp only [decide] at ok
      repeat' first | contradiction | assumption | split at ok
    simpa using agree
  · intro id member kept
    rw [List.mem_append, not_or] at kept
    refine ⟨?_, kept.2⟩
    by_cases h : id ∈ (decide q).decided
    · exact h
    · apply False.elim (kept.1 ?_)
      change id ∈ q.recipients.filter (!(decide q).decided.contains ·)
      exact List.mem_filter.mpr ⟨member, by simpa using h⟩

def evaluate (j : Json) : Except String Json := do
  return toJson (decide (← fromJson? j))

end Receipt
