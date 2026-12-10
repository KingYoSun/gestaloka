import { Environment } from "@gestaloka/contracts";
import { expect, test } from "vitest";
import {
  currentEnvironment,
  defaultEnvironments,
  environmentReferences,
} from "../../packages/server/src/runtime/environment.js";

const series = "8f0c1d0e-2b6a-4a57-9d55-0b6f0f1c2a11";
// 2026-12-08 00:00 Asia/Tokyo。
const midnight = Date.UTC(2026, 11, 7, 15);
const at = (hour: number, minute = 0) =>
  midnight + hour * 3_600_000 + minute * 60_000;

test("同じ系統の同じ時間枠では同じパターンを選び、枠が変われば選び直す", () => {
  const environment: Environment = {
    summary: "概要",
    axes: [
      {
        minutes: 60,
        patterns: Array.from({ length: 16 }, (_, i) => ({ text: `天候${i}` })),
      },
    ],
  };
  expect(currentEnvironment(environment, series, at(9, 1))).toBe(
    currentEnvironment(environment, series, at(9, 59)),
  );
  const day = Array.from({ length: 24 }, (_, hour) =>
    currentEnvironment(environment, series, at(hour)),
  );
  expect(new Set(day).size).toBeGreaterThan(1);
  expect(day.every((text) => /^概要\n天候\d+$/.test(text))).toBe(true);
  // 系統が違えば、同じプリセットでも別に選ぶ。
  expect(
    Array.from({ length: 24 }, (_, hour) =>
      currentEnvironment(environment, "other-series", at(hour)),
    ),
  ).not.toEqual(day);
});

test("時刻の範囲の外のパターンは選ばず、日付をまたぐ範囲も扱う", () => {
  const environment: Environment = {
    summary: "概要",
    axes: [
      {
        minutes: 60,
        patterns: [
          { text: "日中", hours: { from: 7, until: 18 } },
          { text: "夜", hours: { from: 18, until: 7 } },
        ],
      },
    ],
  };
  const read = (hour: number) =>
    currentEnvironment(environment, series, at(hour)).split("\n")[1];
  expect([6, 7, 17, 18, 23, 0].map(read)).toEqual([
    "夜",
    "日中",
    "日中",
    "夜",
    "夜",
    "夜",
  ]);
});

test("重みに従って選び、満たすパターンのない軸からは何も出さない", () => {
  const environment: Environment = {
    summary: "概要",
    axes: [
      {
        minutes: 10,
        patterns: [{ text: "多い", weight: 9 }, { text: "少ない" }],
      },
      {
        minutes: 60,
        patterns: [{ text: "朝だけ", hours: { from: 6, until: 7 } }],
      },
    ],
  };
  const picks = Array.from({ length: 108 }, (_, slot) =>
    currentEnvironment(environment, series, at(12, slot * 10)).split("\n"),
  );
  expect(picks.every((lines) => lines.length === 2)).toBe(true);
  const common = picks.filter(([, text]) => text === "多い").length;
  expect(common).toBeGreaterThan(80);
  expect(common).toBeLessThan(108);
  expect(currentEnvironment(environment, series, at(6)).split("\n")[2]).toBe(
    "朝だけ",
  );
});

test("既定のプリセットは8種あり、上限に収まり、数値で量を書かない", () => {
  expect(Object.keys(defaultEnvironments)).toHaveLength(8);
  for (const environment of Object.values(defaultEnvironments)) {
    const parsed = Environment.parse(environment);
    for (const text of [
      parsed.summary,
      ...parsed.axes.flatMap(({ patterns }) => patterns.map((p) => p.text)),
    ])
      expect(text).not.toMatch(
        /[0-9０-９]|[一二三四五六七八九十百千]+(度|歩|倍)/,
      );
  }
});

test("判定の根拠の参照は、環境の文の行ごとに分かれる", () => {
  expect(environmentReferences("概要\n晴れ\n夜")).toEqual([
    ["environment:0", { label: "環境「概要」" }],
    ["environment:1", { label: "環境「晴れ」" }],
    ["environment:2", { label: "環境「夜」" }],
  ]);
});
