import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { run, type Scenario, type Trial } from "./reference.js";
import { draw, deferred, altered, handoff, refused } from "./examples.js";

const inputs: Scenario[] = [];
function check(input: Scenario, expected: number[] | null) {
  assert.deepEqual(run(input), expected, JSON.stringify(input));
  inputs.push(input);
}
check({ stock: [1], reserved: [2], steps: [] }, null);
check({ stock: [1], reserved: [], steps: [] }, null);
check({ stock: [-1], reserved: [0], steps: [] }, null);
check({ stock: [1], reserved: [1], steps: [] }, [1]);

// 付与と移動を、残量・予約数・移動数の組み合わせから調べる。
for (let n = 0; n <= 6; n++)
  for (let held = 0; held <= n; held++)
    for (let count = 0; count <= 7; count++) {
      for (const from of [null, 0] as const) {
        const op = { from, to: 1, count };
        const trial: Trial = {
          proposed: op,
          allowed: op,
          needsReceipt: false,
          accepted: null,
        };
        const steps = [trial],
          stock = [n, 2, 3],
          reserved = [held, 1, 3];
        const result = run({ stock, reserved, steps });
        assert.equal(
          result !== null,
          count > 0 && (from === null || n - count >= held),
        );
        if (result) {
          assert.equal(result[2], stock[2]);
          assert.equal(result[1], 2 + count);
          assert.equal(
            result[0]! + result[1]!,
            n + 2 + (from === null ? count : 0),
          );
          assert(result[0]! >= held);
        }
        inputs.push({ stock, reserved, steps });
      }
    }

check(draw, [1]);
const award = draw.steps[0]!;
check({ ...draw, steps: [{ ...award, allowed: null }] }, null);
check({ ...draw, stock: [Number.MAX_SAFE_INTEGER] }, null);
check(
  {
    stock: [0, 0],
    reserved: [0, 0],
    steps: [{ ...award, proposed: { ...award.proposed, to: 1 } }],
  },
  null,
);

check(deferred, [500, 350]);
check(altered, null);
const move = handoff(200);
check(refused, null);
check(
  { ...deferred, steps: [{ ...move, accepted: handoff(100).accepted }] },
  null,
);
check({ ...deferred, reserved: [501, 0] }, null);
check({ ...deferred, reserved: [500, 0] }, [500, 350]);
check(
  {
    ...deferred,
    steps: [{ ...move, proposed: { ...move.proposed, from: null } }],
  },
  null,
);
// 景品を受領者に渡し、元の所持者にはもう残っていない。
const afterDraw = {
  stock: [0, 0],
  reserved: [0, 0],
  steps: [award, handoff(1)],
};
check(afterDraw, [0, 1]);
check({ ...afterDraw, steps: [...afterDraw.steps, handoff(1)] }, null);
// 受け手が次の渡し手になる。先頭の所持者から引き続けてはならない。
const onward = { from: 1, to: 2, count: 1 };
check(
  {
    stock: [0, 0, 0],
    reserved: [0, 0, 0],
    steps: [
      ...afterDraw.steps,
      {
        proposed: onward,
        allowed: onward,
        needsReceipt: true,
        accepted: onward,
      },
    ],
  },
  [0, 0, 1],
);

const expected = inputs.map(run);
const started = performance.now();
const proof = spawnSync(
  process.env.LEAN_HOME ? join(process.env.LEAN_HOME, "bin", "lean") : "lean",
  ["-DwarningAsError=true", "--run", "Check.lean"],
  {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, LEAN_PATH: "dist" },
    input: JSON.stringify(inputs),
    encoding: "utf8",
  },
);
if (proof.error) throw proof.error;
assert.equal(proof.status, 0, proof.stdout + proof.stderr);
const lines = proof.stdout.trim().split(/\r?\n/);
const output = lines.pop()!;
assert.equal(lines.length, 11);
for (const line of lines) {
  const match = line.match(/depends on axioms: \[([^\]]*)\]$/);
  assert(match || line.includes("does not depend on any axioms"), line);
  if (match)
    for (const name of match[1]!.split(", "))
      assert(
        ["propext", "Classical.choice", "Quot.sound"].includes(name),
        line,
      );
}
assert.deepEqual(JSON.parse(output), expected);
console.log(
  `LeanとTypeScriptで${inputs.length}件が一致。証明と照合 ${Math.round(performance.now() - started)}ms`,
);
