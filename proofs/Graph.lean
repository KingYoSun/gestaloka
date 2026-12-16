import World

namespace Graph
open Lean

-- held は同じ確定で解放する分を除いた取り置き。新たに預ける分は移動と同時に取り置ける。
structure Stock where
  held : Nat
  added : List Nat
  count : Nat
  before : String
  after : String
  moving : Bool
  deriving FromJson

def permits (s : Stock) : Bool := decide (
    s.held + s.added.sum = 0 ∨
    (s.held + s.added.sum ≤ s.count ∧ s.before = s.after ∧ (s.moving = true → s.held = 0)))

structure Link where
  kind : String
  role : String
  source : String
  target : String
  deriving FromJson

def connected (e : Link) : Bool :=
  let s := e.source
  let t := e.target
  if e.kind == "required" then
    (s == "script" && t == "condition") || (s == "condition" && t != "condition")
  else if s == "condition" || t == "condition" then false
  else match e.kind with
    | "has" => s == "existence" &&
      match e.role with
      | "" => t != "event"
      | "use" => t == "existence"
      | _ => t == "script"
    | "happen" => s == "existence" && t == "event"
    | "effect" => s != "script" && t == "existence"
    | "see" => s == "existence"
    | "interpret" | "status" =>
      if e.role == "content" then s == "existence" && t == "script" else s == "script"
    | _ => false

abbrev Period := Nat × Option Nat
structure Binding where
  kind : String
  contents : List Period
  abouts : List Period
  deriving FromJson

-- 終了時点のない関係は、記録できるどの時点よりも後まで続く。
def finish (p : Period) := p.2.getD (limit + 1)

def bindingError (b : Binding) : Option String :=
  if b.contents.isEmpty && !b.abouts.isEmpty then some "content"
  else if b.kind != "interpret" then none
  else if !b.contents.isEmpty && b.abouts.isEmpty then some "about"
  else
    let sorted := b.abouts.mergeSort (fun x y => x.1 ≤ y.1)
    let covered := b.contents.all fun p =>
      let endAt := sorted.foldl (fun t a => if a.1 ≤ t then max t (finish a) else t) p.1
      decide (finish p ≤ endAt)
    if covered then none else some "gap"

structure Batch where
  versions : List Nat
  stock : List Stock
  links : List Link
  bindings : List Binding
  deriving FromJson

structure Result where
  fresh : Bool
  protectedStock : Bool
  invalidEdge : Option Nat
  invalidBinding : Option (Nat × String)
  deriving ToJson

def check (b : Batch) : Result :=
  ⟨b.versions.all (· == 0), b.stock.all permits,
   b.links.zipIdx.findSome? (fun (e,i) => if connected e then none else some i),
   b.bindings.zipIdx.findSome? (fun (b,i) => (bindingError b).map (i, ·))⟩

theorem reservation_protected (b : Batch) (ok : (check b).protectedStock = true)
    (s : Stock) (member : s ∈ b.stock) (held : 0 < s.held + s.added.sum) :
    s.held + s.added.sum ≤ s.count ∧ s.before = s.after ∧ (s.moving = true → s.held = 0) := by
  have h := List.all_eq_true.mp ok s member
  exact (of_decide_eq_true h).resolve_left (Nat.ne_of_gt held)

def evaluate (j : Json) : Except String Json := do
  return toJson (check (← fromJson? j))

end Graph
