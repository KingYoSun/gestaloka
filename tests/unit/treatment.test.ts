import { expect, test } from "vitest";
import {
  treatmentEnds,
  treatmentResult,
} from "../../packages/server/src/runtime/treatment.js";

const targets = ["a", "b"].map((id) => ({
  targetId: id,
  label: "旅人",
  wounds: [{ id: "wound-" + id, text: "手に切り傷がある。" }],
}));
const verdicts = {
  treatmentReach: true,
  treatmentFits0: true,
  treatmentBlocked0: false,
  treatmentFits1: false,
  treatmentBlocked1: true,
};

test("同文の傷でも共通判定が認めた関係だけを終える", () => {
  expect([...treatmentEnds(targets, verdicts)]).toEqual(["wound-a"]);
  expect([
    ...treatmentEnds(targets, {
      ...verdicts,
      treatmentFits1: true,
      treatmentBlocked1: false,
    }),
  ]).toEqual(["wound-a", "wound-b"]);
});

test.each([
  { treatmentReach: null },
  { treatmentFits1: null },
  { treatmentBlocked1: undefined },
  { treatmentFits1: true },
  { treatmentBlocked1: false },
])("不明・回答漏れ・矛盾を受け付けない (%j)", (patch) => {
  expect(() => treatmentEnds(targets, { ...verdicts, ...patch })).toThrow(
    expect.objectContaining({ code: "TREATMENT_UNCONFIRMED" }),
  );
});

test("効く傷が一つもないときは選び直しに戻す", () => {
  expect(() =>
    treatmentEnds(targets, {
      ...verdicts,
      treatmentFits0: false,
      treatmentBlocked0: true,
    }),
  ).toThrow(expect.objectContaining({ code: "OPPOSITION_REJECTED" }));
});

test.each(
  [[], ["wound-a"], ["wound-a", "wound-b"]].map((ended) => ({ ended })),
)("確定済みの終了関係から個体ごとの終了・未終了を分ける (%j)", ({ ended }) => {
  expect(treatmentResult(targets, ended)).toEqual(
    targets.map(({ targetId, label, wounds }) => ({
      targetId,
      label,
      ended: wounds.filter(({ id }) => ended.includes(id)),
      remaining: wounds.filter(({ id }) => !ended.includes(id)),
    })),
  );
});
