import Rules

open Lean

def main : IO Unit := do
  let input ← IO.getStdin
  let output ← IO.getStdout
  repeat
    let line ← input.getLine
    if line.isEmpty then break
    let answer := match Json.parse line >>= Rules.evaluate with
      | .ok value => value
      | .error reason => Json.mkObj [("error", toJson reason)]
    output.putStrLn answer.compress
    output.flush
