import { expect, test, vi } from "vitest";
import { askBounded, q } from "../../packages/server/src/llm/checks.js";
import { decisionSettings } from "../../packages/server/src/llm/config.js";
import { decisionRequest } from "../../packages/server/src/llm/decision-request.js";
import {
  evidenceBytes,
  materialLimit,
  packetLimit,
  selection,
  sizeOf,
} from "../../packages/server/src/llm/selection.js";

const decision = decisionSettings({ LLM_DECISION_MODEL: "fixture" });
const player = { actor: "player", picks: {}, evidence: [] };
type Decide = Parameters<typeof askBounded>[0]["decide"];

function checkSize(calls: Parameters<Decide>[]) {
  expect(calls.length).toBeGreaterThan(0);
  for (const [, , state, questions] of calls) {
    const packet = selection.run(player, () =>
      decisionRequest("fixture", state, questions),
    );
    expect(sizeOf(packet)).toBeLessThanOrEqual(packetLimit);
    expect(evidenceBytes(packet.state)).toBeLessThanOrEqual(materialLimit);
  }
}

test.each([
  ["world-creation-repeat", "failed"],
  ["world-companion-repeat", "failed"],
  ["world-draw-repeat", "previous"],
])(
  "%s は分割しても元の履歴と質問を対応させ、回答の欠損で止まる",
  async (role, field) => {
    const history = Array.from({ length: 41 }, (_, i) => {
      const text = `${i}番目の試み。` + "船底の板を張り替える。".repeat(46);
      return field === "previous"
        ? { description: text, accepted: i % 2 === 0, reason: `審査${i}` }
        : {
            text,
            ...(role === "world-creation-repeat" && { judgment: [`根拠${i}`] }),
          };
    });
    const named = Object.fromEntries(history.map((row, i) => [`f${i}`, row]));
    const state = { current: "船底の板を直す。", [field]: named };
    const questions = Object.fromEntries(
      history.map((_, i) => [
        `f${i}`,
        q(`current は ${field}.f${i} と同じ試みか。`, "同じ", "異なる"),
      ]),
    );
    const scores = Object.fromEntries(history.map((_, i) => [`f${i}`, i / 40]));
    let missing = "";
    const decide = vi.fn<Decide>(async (_, __, ___, fields) =>
      Object.fromEntries(
        Object.keys(fields)
          .filter((key) => key !== missing)
          .map((key) => [key, scores[key] ?? 0]),
      ),
    );
    const ask = () =>
      selection.run(player, () =>
        askBounded({ decision, decide }, "repeat", role, state, questions),
      );
    await expect(ask()).resolves.toMatchObject(scores);
    expect(decide.mock.calls.length).toBeGreaterThan(1);
    checkSize(decide.mock.calls);
    const seen = decide.mock.calls.flatMap(([, sentRole, part, fields]) => {
      expect(sentRole).toBe(role);
      const batch = part as typeof state;
      expect(batch.current).toBe(state.current);
      const asked = Object.keys(fields).filter((key) => /^f\d+$/.test(key));
      for (const key of asked) expect(fields[key]).toEqual(questions[key]);
      expect(batch[field]).toEqual(
        Object.fromEntries(asked.map((key) => [key, named[key]])),
      );
      return asked;
    });
    expect(seen.sort()).toEqual(Object.keys(questions).sort());
    missing = "f17";
    await expect(ask()).rejects.toMatchObject({ code: "JUDGMENT_UNAVAILABLE" });
  },
);

const fits = {
  fits: q("item は requirement を満たすか。", "合う", "合わない"),
};

test("分割不要の材料照合は元の要求ID、役割と再利用時間を保つ", async () => {
  const state = { requirement: "真っすぐな枝", item: "樫の枝" };
  const decide = vi.fn<Decide>().mockResolvedValue({ fits: 1 });
  await selection.run(player, () =>
    askBounded(
      { decision, decide },
      "fit",
      "world-material-fit",
      state,
      fits,
      30,
    ),
  );
  expect(decide).toHaveBeenCalledExactlyOnceWith(
    "fit",
    "world-material-fit",
    state,
    fits,
    30,
  );
});

test("一つの品の記録だけで上限を超えても各照会は容量内に収まる", async () => {
  const state = {
    requirement: "水を通さない板",
    item: Array.from(
      { length: 1300 },
      (_, i) => `第${i}層に樹脂を塗った。`,
    ).join("\n"),
  };
  expect(evidenceBytes(state)).toBeGreaterThan(materialLimit);
  const decide = vi.fn<Decide>(async (_, __, ___, fields) =>
    Object.fromEntries(
      Object.keys(fields).map((key) => [key, key === "unclear" ? 0 : 1]),
    ),
  );
  await selection.run(player, () =>
    askBounded(
      { decision, decide },
      "fit",
      "world-material-fit",
      state,
      fits,
      30,
    ),
  );
  checkSize(decide.mock.calls);
  for (const [, , part] of decide.mock.calls)
    expect(part).toMatchObject({
      requirement: state.requirement,
      item: expect.any(String),
    });
});
