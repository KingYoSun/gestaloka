import { expect, test } from "vitest";
import { recentExperienceCandidates } from "../../packages/server/src/runtime/recent-experience.js";
import { derivedId } from "../../packages/server/src/world/model.js";

const entry = (result: unknown, actorId = "本人", input = "申請本文") => ({
  actorId,
  input,
  result,
});

test("本人の確定した成功のうち、出目があり再利用でない結果を残す", () => {
  const success = { success: true, roll: 3 };
  const candidates = recentExperienceCandidates("本人", [
    entry(undefined),
    entry({ outcome: success }),
    entry({ commitId: "no-outcome" }),
    entry({ commitId: "witness", outcome: success }, "同席者"),
    entry({ commitId: "failed", outcome: { success: false, roll: 18 } }),
    entry({ commitId: "no-verdict", outcome: { roll: 3 } }),
    entry({ commitId: "no-roll", outcome: { success: true } }),
    entry({ commitId: "repeated", outcome: { ...success, repeated: true } }),
    entry({ commitId: "own", outcome: success }),
  ]);
  expect([...candidates.keys()]).toEqual([
    derivedId("own:experience"),
    derivedId("own:action"),
  ]);
});

test("単独の結果では、申請本文の抜粋を実演と作用の両IDに付ける", () => {
  const excerpt = "あ".repeat(400);
  const candidates = recentExperienceCandidates("本人", [
    entry(
      {
        commitId: "single",
        outcome: { text: "保存された結果の文", success: true, roll: 3 },
      },
      "本人",
      excerpt + "い",
    ),
  ]);
  const ids = [derivedId("single:experience"), derivedId("single:action")];
  expect([...candidates.values()]).toEqual(
    ids.map((id) => ({ id, label: "本人の実演", detail: excerpt + "…" })),
  );
});

test("観測IDを優先し、同じIDの再登場では本文だけを上書きする", () => {
  const observed = {
    commitId: "observed",
    observation: { id: "observation" },
    outcome: { success: true, roll: 3 },
  };
  const candidates = recentExperienceCandidates("本人", [
    entry(observed, "本人", "最初の文"),
    entry({ commitId: "other", outcome: observed.outcome }),
    entry(observed, "本人", "後の文"),
  ]);
  expect([...candidates.keys()]).toEqual([
    "observation",
    derivedId("other:experience"),
    derivedId("other:action"),
  ]);
  expect(candidates.get("observation")?.detail).toBe("後の文");
});

test("複数案では、失敗・状態終了・出目の再利用も出来事の番号に数える", () => {
  const candidates = recentExperienceCandidates("本人", [
    entry({
      commitId: "batch",
      outcome: {
        proposals: [
          { text: "抽選のない操作", success: true },
          { text: "抽選前の不成立", success: false },
          {
            text: "まとめた結果",
            proposals: [
              { text: "状態終了", success: true, endEdges: ["state"] },
              { text: "再利用", success: true, roll: 3, repeated: true },
              { text: "成功した案", success: true, roll: 3 },
            ],
          },
          { text: "次の案", success: true, roll: 4 },
        ],
      },
    }),
  ]);
  expect([...candidates].map(([id, { detail }]) => [id, detail])).toEqual([
    [derivedId("batch:proposal:3:experience"), "成功した案"],
    [derivedId("batch:proposal:4:experience"), "次の案"],
  ]);
});
