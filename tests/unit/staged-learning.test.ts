import type { BelongingOp } from "@gestaloka/contracts";
import { expect, test, vi } from "vitest";
import { selection } from "../../packages/server/src/llm/selection.js";
import {
  hasLearned,
  learningSame,
  stagedLearning,
} from "../../packages/server/src/runtime/staged-learning.js";
import type { WorldContext } from "../../packages/server/src/world/store.js";

test("選択式の習得だけが技能の名前と本文を取り出す", () => {
  const operation: BelongingOp = {
    type: "learn",
    person: "本人",
    name: "石拭い",
    text: "湿らせた布で石の砂を落とせる。",
    basis: "稽古",
  };
  const scope = { actor: operation.person, picks: {}, evidence: [] };
  const identify = () => stagedLearning([operation]);

  expect(identify()).toBeUndefined();
  expect(
    selection.run({ ...scope, template: "state" }, identify),
  ).toBeUndefined();
  expect(selection.run({ ...scope, template: "learn" }, identify)).toEqual({
    name: operation.name,
    text: operation.text,
  });
});

test("習得済みの技能は表記ゆれをそろえて本文を比べる", async () => {
  const actor = "本人";
  const skill = "技能";
  const stored = "ガラスにＡを刻む".normalize("NFD");
  const relations = vi.fn<WorldContext["relations"]>().mockResolvedValue([
    {
      id: "所持関係",
      kind: "has",
      role: "skill",
      source: actor,
      target: skill,
      period: { from: 0 },
    },
  ]);
  const nodes = vi.fn<WorldContext["nodes"]>().mockResolvedValue(
    new Map([
      [
        skill,
        {
          id: skill,
          kind: "script",
          text: stored + "。手順を確かめてから一人で実践できる。",
        },
      ],
    ]),
  );
  const context = { relations, nodes } satisfies Pick<
    WorldContext,
    "relations" | "nodes"
  >;
  const latest = Number.MAX_SAFE_INTEGER;

  await expect(
    hasLearned(context as WorldContext, actor, "ガラスにAを刻む"),
  ).resolves.toBe(true);
  expect(relations).toHaveBeenCalledExactlyOnceWith(
    actor,
    "has",
    "out",
    latest,
    latest,
    {
      role: "skill",
      limit: latest,
    },
  );
  expect(nodes).toHaveBeenCalledExactlyOnceWith([skill]);
  await expect(
    hasLearned(context as WorldContext, actor, "ガラスにBを刻む"),
  ).resolves.toBe(false);
});

test("予約と保存待ちの照合はNULLを飛ばして後続の一致を拾う", () => {
  const learning = { name: "印刻", text: "ガラスにAを刻む" };
  const rows = [
    { skill: null },
    { skill: "ガラスにBを刻む" },
    { skill: "ガラスにＡを刻む".normalize("NFD") },
  ];

  expect(learningSame(learning, rows)).toBe(true);
  expect(learningSame(learning, rows.slice(0, 2))).toBe(false);
  expect(learningSame(undefined, rows)).toBe(false);
});
