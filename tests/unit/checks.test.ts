import { defaultDice } from "@gestaloka/contracts";
import { expect, test, vi } from "vitest";
import { judgeChecks } from "../../packages/server/src/llm/checks.js";
import { decisionSettings } from "../../packages/server/src/llm/config.js";

const decision = decisionSettings({ LLM_DECISION_MODEL: "fixture" });
test("同じ資料で行為・相手・目撃者の補正を区別し、相手の名前や人数を理由に出さない", async () => {
  const decide = vi.fn().mockResolvedValue({
    s0Skill: 1,
    s0Practice: 1,
    s0Support: 1,
    s0Scale: 1,
    s0Adverse: 1,
    s0OpposingSkill: 1,
    s0OpposingAdverse: 1,
    s0OpposingSupport: 1,
    s1Practice: 0.8,
    s1Support: 0.79,
  });
  const result = await judgeChecks(
    { decision, decide },
    "request",
    defaultDice,
    {},
    [
      { key: "action", actorId: "a", opponents: ["b", "c"] },
      { key: "witness", actorId: "c", opponents: ["a"] },
    ],
  );
  expect(decide).toHaveBeenCalledTimes(1);
  expect(result?.settings).toMatchObject({
    action: { successThrough: 8 },
    witness: { successThrough: 12 },
  });
  expect(result?.settings.action?.thresholdBasis).not.toMatch(
    /実演\+2|[abc]|人目|人数/,
  );
});

test.each([
  [0, 4],
  [1, 6],
])(
  "3回の対抗で追加回数の裏付けが%sなら成功上限は%i",
  async (s0Series, limit) => {
    const decide = vi.fn().mockResolvedValue({ s0Series });
    const result = await judgeChecks(
      { decision, decide },
      "request",
      defaultDice,
      {},
      [{ key: "action", actorId: "a", strikes: 3 }],
    );
    expect(result?.settings.action?.successThrough).toBe(limit);
  },
);
