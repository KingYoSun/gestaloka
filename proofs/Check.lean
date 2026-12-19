import Rules

#print axioms sound
#print axioms Judgment.setting_bounds
#print axioms Judgment.skill_once
#print axioms Rules.passed_iff
#print axioms Rules.effects_iff
#print axioms Rules.delegated_bounds
#print axioms Rules.admissible_scope
#print axioms Rules.filled_within
#print axioms Receipt.ready_authorized
#print axioms Graph.reservation_protected
#print axioms Judgment.authorized
#print axioms Judgment.proposal_iff
#print axioms Judgment.other_actor

def main : IO Unit := do
  let input ← (← IO.getStdin).readToEnd
  let cases ← IO.ofExcept <| Lean.Json.parse input >>= Lean.fromJson? (α := Array Lean.Json)
  IO.println <| Lean.Json.compress <| Lean.toJson <| cases.map fun j =>
    (Lean.fromJson? (α := Scenario) j).toOption.bind run
