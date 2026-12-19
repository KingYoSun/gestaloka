import { bonusParts } from "../../packages/server/src/llm/checks.js";
import { selection } from "../../packages/server/src/llm/selection.js";
import { expect, test, vi } from "vitest";
import { checkSummary } from "../../packages/server/src/llm/summary.js";
import { decisionSettings } from "../../packages/server/src/llm/config.js";

test("要約の追加・脱落・同義を同時に照合し、回答の欠落や曖昧さでは共有記録を変更しない", async () => {
  const decision = decisionSettings({ LLM_DECISION_MODEL: "fixture" });
  const decide = vi.fn();
  const original = "日光の下でだけ使える。雨天の使用はできない。";
  const review = (summary = "日光下のみ使用可。雨天不可。") =>
    checkSummary({ decision, decide }, "test", original, summary);
  await expect(review(original)).rejects.toMatchObject({
    code: "EVIDENCE_NOT_SHORTER",
  });
  expect(decide).not.toHaveBeenCalled();
  const ok = { same: 0.8, retained: 0.8, added: 0.2 };
  for (const missed of [
    { same: 0.79 },
    { retained: 0.79 },
    { added: 0.21 },
    { same: undefined },
  ]) {
    decide.mockResolvedValueOnce({ ...ok, ...missed });
    await expect(review()).rejects.toMatchObject({
      code: "JUDGMENT_UNAVAILABLE",
    });
  }
  for (const bad of [{ same: 0.2 }, { retained: 0.2 }, { added: 0.8 }]) {
    decide.mockResolvedValueOnce({ ...ok, ...bad });
    await expect(review()).rejects.toMatchObject({
      code: "EVIDENCE_MEANING_CHANGED",
    });
  }
  decide.mockResolvedValueOnce(ok);
  await expect(review()).resolves.toBeUndefined();
  expect(decide.mock.calls.at(-1)?.[2]).toMatchObject({ original });

  // 品の説明に混じった取引の経緯だけは、省いても欠落と見なさない。
  const asked = () => decide.mock.calls.at(-1)![3];
  expect(asked().retained.instructions).not.toContain("仕入れ");
  decide.mockResolvedValueOnce(ok);
  await checkSummary(
    { decision, decide },
    "test",
    "代金を払って仕入れた袋。十点まで入る。",
    "十点まで入る袋。",
    true,
  );
  for (const key of ["same", "retained"])
    expect(asked()[key].instructions).toContain("仕入れ");
  expect(asked().added.instructions).not.toContain("仕入れ");
});

test("深掘りした記録は直接役立つ補助としてだけ照合する", () => {
  const evidence = [
    {
      id: "record",
      kind: "record" as const,
      label: "付属品",
      detail: "刃が研いである",
    },
  ];
  selection.run({ actor: "p", picks: {}, evidence }, () => {
    for (const craft of [true, false]) {
      const [part] = bonusParts(
        {},
        "細かく彫る",
        [{ actorId: "p", strikes: 2 }],
        craft,
      );
      expect(part!.state.evidence).toEqual(evidence[0]);
      expect(Object.keys(part!.questions)).toEqual([
        craft ? "property" : "s0Support",
      ]);
      expect(Object.values(part!.questions)[0]!.instructions).toContain("過去");
    }
  });
});
