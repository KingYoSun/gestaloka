import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import {
  format,
  plan,
  requiredChecks,
  testedMerge,
  type CheckRun,
  type Pull,
  type State,
} from "../../scripts/pr-order.js";

const sha = (char: string) => char.repeat(40);
const required = ["verify", "recovery", "secrets"];
// PR番号は pull が埋める。
const tested = (head: string, base: string | null) =>
  base ? { pr: 0, head, base } : null;
const checks = (
  head: string,
  base: string | null,
  conclusion: string | null = "success",
  startedAt = "2026-01-01T00:00:00Z",
) => [
  { name: "verify", conclusion, head, startedAt, tested: tested(head, base) },
  {
    name: "recovery",
    conclusion: "success",
    head,
    startedAt,
    tested: tested(head, base),
  },
  // 基準を取り込まない外部の検査。
  { name: "secrets", conclusion: "success", head, startedAt },
];
const closed = (number: number, state: string) => ({
  number,
  state,
  headRefName: `branch-${number}`,
  headRefOid: sha(String(number)),
});
const pull = (number: number, over: Partial<Pull> = {}): Pull => {
  const head = over.headRefOid ?? sha(String(number));
  const pr = {
    number,
    title: `変更${number}`,
    isDraft: false,
    baseRefName: "main",
    headRefName: `branch-${number}`,
    headRefOid: head,
    mergeable: "MERGEABLE",
    reviewDecision: "",
    versioning: false,
    mergeBase: sha("a"),
    baseChangedAt: null,
    leftovers: [],
    checks: checks(head, sha("a")),
    ...over,
  };
  for (const { tested } of pr.checks) if (tested) tested.pr ||= number;
  return pr;
};
const state = (open: Pull[], over: Partial<State> = {}): State => ({
  fetchedAt: "2026-01-01T00:00:00.000Z",
  required,
  tips: {
    main: sha("a"),
    ...Object.fromEntries(open.map((p) => [p.headRefName, p.headRefOid])),
  },
  open,
  closed: [],
  ...over,
});
type Reviewed = Record<number, [string, string]>;
const reviewed: Reviewed = {
  1: [sha("a"), sha("1")],
  2: [sha("1"), sha("2")],
  3: [sha("a"), sha("3")],
};
const statuses = (s: State, after: [number, number][] = [], seen = reviewed) =>
  Object.fromEntries(plan(s, after, seen).map((r) => [r.number, r.status]));
const stacked = (over: Partial<Pull> = {}) =>
  pull(2, {
    baseRefName: "branch-1",
    mergeBase: sha("1"),
    checks: checks(sha("2"), sha("1")),
    ...over,
  });

const example = JSON.parse(
  readFileSync(new URL("../fixtures/pr-order.json", import.meta.url), "utf8"),
) as State;
const [follower, first] = example.open as [Pull, Pull];
const merged = sha("d");

test("#1815 → #1816 の実例で、先行枝での成功をmainでの成功と見なさない", () => {
  const rows = plan(example, [], {
    1815: [first.mergeBase, first.headRefOid],
    1816: [follower.mergeBase, follower.headRefOid],
  });
  expect(rows).toMatchObject([
    { number: 1815, status: "統合候補", waits: [], recheck: [] },
    {
      number: 1816,
      status: "待ち",
      waits: [{ kind: "依存", number: 1815 }],
      recheck: [
        "verify: 先行枝 c47c162d での成功。mainでは未検査",
        "recovery: 先行枝 c47c162d での成功。mainでは未検査",
      ],
    },
  ]);
});

test("先行の統合後、先頭が同じまま基準だけmainに変わったら、古い成功を使わない", () => {
  const after = (over: Partial<Pull>): State => ({
    ...example,
    tips: { ...example.tips, main: merged },
    open: [{ ...follower, isDraft: false, ...over }],
    closed: [{ ...first, state: "MERGED" }, ...example.closed],
  });
  // 先行をマージコミットで統合すると、分岐点も差分も変わらず、レビューは有効のまま。
  const seen: Reviewed = { 1816: [follower.mergeBase, follower.headRefOid] };
  expect(plan(after({}), [], seen)[0]).toMatchObject({
    status: "停止",
    reasons: ["先行 #1815 は統合済み。基準をmainに切り替える"],
  });
  const baseChangedAt = "2026-12-30T00:00:00Z";
  const switched = { baseRefName: "main", baseChangedAt };
  expect(plan(after(switched), [], seen)[0]).toMatchObject({
    status: "検査できる",
    recheck: [
      "verify: 基準 c47c162d の検査。現在の main は dddddddd",
      "recovery: 基準 c47c162d の検査。現在の main は dddddddd",
      "GitGuardian Security Checks: 基準枝を変える前の検査",
    ],
  });
  const checksAt = (startedAt: string) =>
    follower.checks.map((c) => ({
      ...c,
      startedAt,
      ...(c.tested && { tested: { ...c.tested, base: merged } }),
    }));
  const status = (startedAt: string) =>
    plan(after({ ...switched, checks: checksAt(startedAt) }), [], seen)[0]!
      .status;
  // 基準のSHAが同じでも、基準枝を変える前に始まった検査は使わない。
  expect(status("2026-12-29T23:59:59Z")).toBe("検査できる");
  expect(status(baseChangedAt)).toBe("検査できる");
  expect(status("2026-12-30T00:00:01Z")).toBe("統合候補");
});

test("先行の更新で、先行の検査とレビュー、後続の検査が古くなる", () => {
  const updated = pull(1, {
    headRefOid: sha("b"),
    checks: checks(sha("1"), sha("a")),
  });
  const rows = plan(state([updated, stacked()]), [], reviewed);
  expect(rows).toMatchObject([
    {
      number: 1,
      status: "検査できる",
      reasons: [
        "独立レビューは aaaaaaaa..11111111 が対象。現在の差分は aaaaaaaa..bbbbbbbb",
      ],
    },
    { number: 2, status: "待ち" },
  ]);
  expect(rows[0]!.recheck).toContain(
    "verify: 先頭 11111111 の検査。現在は bbbbbbbb",
  );
  expect(rows[1]!.recheck).toContain(
    "verify: 基準 11111111 の検査。現在の branch-1 は bbbbbbbb",
  );
});

test("先行の失敗で後続だけが止まり、独立したPRは進み、復帰すると戻る", () => {
  const failed = pull(1, { checks: checks(sha("1"), sha("a"), "failure") });
  const rows = plan(state([failed, stacked(), pull(3)]), [], reviewed);
  expect(rows).toMatchObject([
    { number: 3, status: "統合候補" },
    {
      number: 2,
      status: "待ち",
      reasons: ["依存: #1（停止）の統合を待つ"],
    },
    { number: 1, status: "停止", reasons: ["verify: failure"] },
  ]);
  expect(statuses(state([pull(1), stacked(), pull(3)]))).toEqual({
    1: "統合候補",
    2: "待ち",
    3: "統合候補",
  });
});

test("先行の取り下げは、依存なら後続を止め、順序だけなら後続を解放する", () => {
  const tips = { main: sha("a"), "branch-1": sha("1") };
  const rows = plan(
    state([stacked(), pull(3)], { closed: [closed(1, "CLOSED")], tips }),
    [[3, 1]],
    reviewed,
  );
  expect(rows).toMatchObject([
    { number: 3, status: "統合候補", waits: [] },
    {
      number: 2,
      status: "停止",
      reasons: ["先行 #1 は取り下げ。基準と差分を見直す"],
    },
  ]);
  // 先行を開き直すと、どちらも待ちに戻る。
  expect(statuses(state([pull(1), stacked(), pull(3)]), [[3, 1]])).toEqual({
    1: "統合候補",
    2: "待ち",
    3: "待ち",
  });
});

test("依存先を取り下げて基準だけmainに変えても、差分の整理と再レビューまで候補にしない", () => {
  const baseChangedAt = "2026-01-02T00:00:00Z";
  const at = "2026-01-02T00:00:01Z";
  const switched = (over: Partial<Pull> = {}) =>
    pull(2, {
      baseChangedAt,
      leftovers: [1],
      checks: checks(sha("2"), sha("a"), "success", at),
      ...over,
    });
  const withdrawn = { closed: [closed(1, "CLOSED")] };
  // mainでの検査とレビューがそろっていても、先行分が残る間は止める。
  const seen: Reviewed = { ...reviewed, 2: [sha("a"), sha("2")] };
  expect(plan(state([switched()], withdrawn), [], seen)[0]).toMatchObject({
    status: "停止",
    reasons: [
      "取り下げた先行 #1 のコミットが残る。枝を整理し、差分を再レビューする",
    ],
  });
  // 先行が開いたまま基準だけ変えた場合も、依存として待つ。
  expect(plan(state([pull(1), switched()]), [], reviewed)[1]).toMatchObject({
    status: "待ち",
    waits: [{ kind: "依存", number: 1 }],
  });
  // 整理すると先頭が変わり、新しい先頭のレビューと検査がそろって初めて候補になる。
  const rebuilt = (over: Partial<Pull> = {}) =>
    state(
      [
        switched({
          headRefOid: sha("c"),
          leftovers: [],
          checks: checks(sha("c"), sha("a"), "success", at),
          ...over,
        }),
      ],
      withdrawn,
    );
  expect(statuses(rebuilt({ checks: [] }))).toEqual({ 2: "検査できる" });
  expect(statuses(rebuilt())).toEqual({ 2: "確認待ち" });
  expect(statuses(rebuilt(), [], { 2: [sha("a"), sha("c")] })).toEqual({
    2: "統合候補",
  });
});

test("競合を避ける順序は依存と区別し、先行の統合後にmainで検査し直す", () => {
  expect(plan(state([pull(1), pull(3)]), [[3, 1]], reviewed)[1]).toMatchObject({
    number: 3,
    status: "待ち",
    waits: [{ kind: "順序", number: 1 }],
    recheck: [],
  });
  const after = state([pull(3)], {
    tips: { main: merged },
    closed: [closed(1, "MERGED")],
  });
  expect(statuses(after, [[3, 1]])).toEqual({ 3: "検査できる" });
});

test("独立したPRは並行して検査でき、統合候補は1件ずつ統合する", () => {
  const untested = [pull(1, { checks: [] }), pull(3, { checks: [] })];
  expect(statuses(state(untested))).toEqual({
    1: "検査できる",
    3: "検査できる",
  });
  const ready = state([pull(1), pull(3)]);
  expect(format(ready, plan(ready, [], reviewed))).toContain("1件だけ統合");
});

test.each<[string, Partial<Pull>]>([
  ["検査できる", { checks: checks(sha("1"), sha("a")).slice(1) }],
  ["検査できる", { checks: checks(sha("1"), null) }],
  ["検査中", { checks: checks(sha("1"), sha("a"), null) }],
  ["停止", { checks: checks(sha("1"), sha("a"), "cancelled") }],
  ["停止", { checks: checks(sha("1"), sha("a"), "skipped") }],
  ["停止", { mergeable: "CONFLICTING" }],
  ["停止", { reviewDecision: "CHANGES_REQUESTED" }],
  ["確認待ち", { reviewDecision: "REVIEW_REQUIRED" }],
  ["確認待ち", { mergeable: "UNKNOWN" }],
  ["確認待ち", { isDraft: true }],
  ["対象外", { versioning: true }],
])("検査・レビュー・対象の条件を欠くPRは %s とする: %j", (status, over) => {
  expect(statuses(state([pull(1, over)]))).toEqual({ 1: status });
});

test("同じ先頭を持つ別のPRの成功は、基準のSHAと時刻が合っても使わない", () => {
  const baseChangedAt = "2026-01-02T00:00:00Z";
  const [verify, recovery, secrets] = checks(
    sha("3"),
    sha("a"),
    "success",
    "2026-01-03T00:00:00Z",
  ) as [Pull["checks"][0], Pull["checks"][0], Pull["checks"][0]];
  const other = {
    ...verify,
    tested: { pr: 9, head: sha("3"), base: sha("a") },
  };
  const status = (list: Pull["checks"]) =>
    plan(state([pull(3, { baseChangedAt, checks: list })]), [], reviewed)[0];
  expect(status([other, recovery, secrets])).toMatchObject({
    status: "検査できる",
    recheck: ["verify: 未実行"],
  });
  // 別のPRの新しい結果に隠れず、このPRの検査で判定する。
  expect(status([other, verify, recovery, secrets])!.status).toBe("統合候補");
  expect(
    status([{ ...other, conclusion: "failure" }, verify, recovery, secrets])!
      .status,
  ).toBe("統合候補");
});

test("実行中の検査は、終わったジョブから対象のPRを確かめ、別のPRなら除く", () => {
  const job = (
    id: number,
    run: number,
    name: string,
    done = true,
  ): CheckRun => ({
    id,
    name,
    status: done ? "completed" : "in_progress",
    conclusion: done ? "success" : null,
    head_sha: sha("3"),
    details_url: `https://github.com/o/r/actions/runs/${run}/job/${id}`,
    started_at: "2026-01-01T00:00:00Z",
    app: { id: 1, slug: "github-actions" },
  });
  const status = (started: CheckRun[], logs: Record<number, number> = {}) => {
    const log = (id: number) =>
      logs[id]
        ? `refs/remotes/pull/${logs[id]}/merge\nHEAD is now at 1234567 Merge ${sha("3")} into ${sha("a")}`
        : "";
    const list = requiredChecks(
      [job(1, 10, "proofs"), job(2, 10, "verify"), ...started],
      [{ context: "verify", integration_id: 1 }],
      (id) => (id < 3 ? log(1) : log(id)),
      () => "2026-01-01T00:00:00Z",
    );
    const input = state([pull(3, { checks: list })], { required: ["verify"] });
    return plan(input, [], reviewed)[0];
  };
  const running = [job(3, 20, "proofs"), job(4, 20, "verify", false)];
  // このPRの成功は、別のPRの新しい実行に隠れない。
  expect(status(running, { 1: 3, 3: 9 })).toMatchObject({
    status: "統合候補",
    reasons: [],
  });
  expect(status(running, { 1: 3, 3: 3 })).toMatchObject({
    status: "検査中",
    reasons: ["verify: 実行中"],
  });
  // 対象が分からない間は、古い成功で候補にしない。
  const unknown = {
    status: "検査中",
    reasons: ["verify: 実行中（対象のPRは未確認）"],
  };
  expect(status(running, { 1: 3 })).toMatchObject(unknown);
  expect(status(running.slice(1), { 1: 3 })).toMatchObject(unknown);
});

test("先頭が同じでも、基準の変更で差分が変われば再レビューを求める", () => {
  // 先行をsquashで統合すると、mainとの分岐点が先行の前に戻り、先行分が差分に現れる。
  const switched = pull(2, {
    mergeBase: sha("a"),
    baseChangedAt: "2026-01-02T00:00:00Z",
    checks: checks(sha("2"), merged, "success", "2026-01-03T00:00:00Z"),
  });
  const after = state([switched], {
    tips: { main: merged },
    closed: [closed(1, "MERGED")],
  });
  expect(plan(after, [], reviewed)[0]).toMatchObject({
    status: "確認待ち",
    recheck: [],
    reasons: [
      "独立レビューは 11111111..22222222 が対象。現在の差分は aaaaaaaa..22222222",
    ],
  });
  expect(statuses(after, [], { 2: [sha("a"), sha("2")] })).toEqual({
    2: "統合候補",
  });
});

test("独立レビューの確認がなければ統合候補にしない", () => {
  expect(plan(state([pull(1)]))[0]).toMatchObject({
    status: "確認待ち",
    reasons: ["独立レビューが未確認（現在の差分 aaaaaaaa..11111111）"],
  });
});

test("循環、入力にないPR、必須検査の欠けた入力では計算しない", () => {
  const open = [pull(1), stacked()];
  expect(() => plan(state(open), [[1, 2]])).toThrow("循環");
  expect(() => plan(state(open), [[1, 9]])).toThrow("#9");
  expect(() => plan(state(open, { required: [] }))).toThrow("必須検査");
});

test("checkoutの記録から、検査したPR・先頭・基準を読む", () => {
  const ref = `+${sha("e")}:refs/remotes/pull/12/merge\n`;
  const line = `HEAD is now at 1234567 Merge ${sha("2")} into ${sha("1")}\n`;
  expect(testedMerge(`git fetch ${ref}2026-01-01T00:00:00Z ${line}`)).toEqual({
    pr: 12,
    head: sha("2"),
    base: sha("1"),
  });
  // PRの検査と確かめられない記録は使わない。
  expect(testedMerge(line)).toBeNull();
  expect(testedMerge(`${ref}HEAD is now at 1234567 普通のコミット`)).toBeNull();
});
