// 通常PRの統合順を、GitHubの状態から計算して示す。GitHubへは書き込まない。
// 手順は documents/pull-request-integration.md。
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type Check = {
  name: string;
  /** null は実行中。 */
  conclusion: string | null;
  head: string;
  /** Actionsが検査した対象。null は確認できない。項目がなければ基準を取り込まない外部の検査。 */
  tested?: { pr: number; head: string; base: string } | null;
  /** 検査対象が決まった時刻。やり直し（Re-run）では変わらない。 */
  startedAt: string;
};
export type Pull = {
  number: number;
  title: string;
  isDraft: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  mergeable: string;
  reviewDecision: string;
  versioning: boolean;
  /** 基準との分岐点。PRの差分は mergeBase..headRefOid で決まる。 */
  mergeBase: string;
  /** 基準枝を最後に変えた時刻。 */
  baseChangedAt: string | null;
  /** 以前の基準だった未統合のPRのうち、そのコミットがこの枝に残るもの。 */
  leftovers: number[];
  /** 新しい順。同じ先頭を持つ別のPRの検査も含む。 */
  checks: Check[];
};
export type State = {
  fetchedAt: string;
  required: string[];
  /** 基準枝の現在の先頭。 */
  tips: Record<string, string>;
  open: Pull[];
  /** 統合済み（MERGED）と取り下げ（CLOSED）。新しい順。 */
  closed: (Pick<Pull, "number" | "headRefName" | "headRefOid"> & {
    state: string;
  })[];
};
const statuses = [
  "統合候補",
  "検査できる",
  "検査中",
  "確認待ち",
  "待ち",
  "停止",
  "対象外",
] as const;
export type Row = {
  number: number;
  title: string;
  status: (typeof statuses)[number];
  waits: { kind: "依存" | "順序"; number: number }[];
  recheck: string[];
  reasons: string[];
};

const short = (sha: string) => sha.slice(0, 8);

export function plan(
  state: State,
  /** [後のPR, 先のPR]。競合を避けるための順序で、変更の依存ではない。 */
  after: [number, number][] = [],
  /** PR番号 → 独立レビューを終えた差分 [分岐点, 先頭]。 */
  reviewed: Record<number, [string, string]> = {},
): Row[] {
  const main = state.tips.main;
  if (!main || !state.required.length)
    throw new Error("mainの先頭か必須検査が入力にありません");
  const known = [...state.open, ...state.closed];
  for (const number of after.flat())
    if (!known.some((p) => p.number === number))
      throw new Error(`順序に指定した #${number} が入力にありません`);

  const rows = new Map<number, Row>();
  const judge = (pr: Pull, path: number[]): Row => {
    const done = rows.get(pr.number);
    if (done) return done;
    if (path.includes(pr.number))
      throw new Error(
        `統合順が循環しています: ${[...path, pr.number].map((n) => `#${n}`).join(" → ")}`,
      );
    const row = (status: Row["status"], reasons: string[]): Row => {
      const { number, title } = pr;
      const result = { number, title, status, waits, recheck, reasons };
      rows.set(number, result);
      return result;
    };
    const waits: Row["waits"] = [];
    const recheck: string[] = [];
    if (pr.versioning) return row("対象外", ["版管理のPR"]);

    const stops: string[] = [];
    const holds: string[] = [];
    const running: string[] = [];
    const notes: string[] = [];
    const wait = (kind: "依存" | "順序", prior: Pull) => {
      waits.push({ kind, number: prior.number });
      const { status } = judge(prior, [...path, pr.number]);
      notes.push(`${kind}: #${prior.number}（${status}）の統合を待つ`);
    };

    if (pr.baseRefName !== "main") {
      const from = (p: { headRefName: string }) =>
        p.headRefName === pr.baseRefName;
      const prior = state.open.find(from);
      const past = state.closed.find(from);
      if (prior) wait("依存", prior);
      else if (past?.state === "MERGED")
        stops.push(`先行 #${past.number} は統合済み。基準をmainに切り替える`);
      else if (past)
        stops.push(`先行 #${past.number} は取り下げ。基準と差分を見直す`);
      else stops.push(`基準枝 ${pr.baseRefName} のPRが見つからない`);
    }
    for (const number of pr.leftovers) {
      const prior = state.open.find((p) => p.number === number);
      if (prior) wait("依存", prior);
      else
        stops.push(
          `取り下げた先行 #${number} のコミットが残る。枝を整理し、差分を再レビューする`,
        );
    }
    for (const [later, earlier] of after) {
      const prior = state.open.find((p) => p.number === earlier);
      if (later === pr.number && prior) wait("順序", prior);
    }

    for (const name of state.required) {
      const check = pr.checks.find(
        (c) => c.name === name && (!c.tested || c.tested.pr === pr.number),
      );
      const tested = check?.tested;
      const tip = state.tips[pr.baseRefName];
      if (!check) recheck.push(`${name}: 未実行`);
      else if ((tested?.head ?? check.head) !== pr.headRefOid)
        recheck.push(
          `${name}: 先頭 ${short(tested?.head ?? check.head)} の検査。現在は ${short(pr.headRefOid)}`,
        );
      else if (!check.conclusion)
        running.push(
          `${name}: 実行中${tested === null ? "（対象のPRは未確認）" : ""}`,
        );
      else if (tested === null)
        recheck.push(`${name}: 検査した対象を確認できない`);
      else if (tested && tested.base !== tip)
        recheck.push(
          `${name}: 基準 ${short(tested.base)} の検査。現在の ${pr.baseRefName} は ${short(tip ?? "不明")}`,
        );
      else if (pr.baseChangedAt && check.startedAt <= pr.baseChangedAt)
        recheck.push(`${name}: 基準枝を変える前の検査`);
      else if (check.conclusion !== "success")
        stops.push(`${name}: ${check.conclusion}`);
      else if (tested && tested.base !== main)
        recheck.push(
          `${name}: 先行枝 ${short(tested.base)} での成功。mainでは未検査`,
        );
    }

    if (pr.mergeable === "CONFLICTING") stops.push("基準と競合");
    else if (pr.mergeable !== "MERGEABLE")
      holds.push("競合の有無をGitHubが計算中。状態を取り直す");
    if (pr.reviewDecision === "CHANGES_REQUESTED")
      stops.push("GitHubのレビューで変更を求められている");
    else if (pr.reviewDecision === "REVIEW_REQUIRED")
      holds.push("GitHubで必須のレビューが未承認");
    if (pr.isDraft) holds.push("ドラフト");
    const seen = reviewed[pr.number];
    const diff = `${short(pr.mergeBase)}..${short(pr.headRefOid)}`;
    if (!seen) holds.push(`独立レビューが未確認（現在の差分 ${diff}）`);
    else if (
      !pr.mergeBase.startsWith(seen[0]) ||
      !pr.headRefOid.startsWith(seen[1])
    )
      holds.push(
        `独立レビューは ${seen.map(short).join("..")} が対象。現在の差分は ${diff}`,
      );

    const status = stops.length
      ? "停止"
      : waits.length
        ? "待ち"
        : running.length
          ? "検査中"
          : recheck.length
            ? "検査できる"
            : holds.length
              ? "確認待ち"
              : "統合候補";
    return row(status, [...stops, ...notes, ...running, ...holds]);
  };
  return state.open
    .map((pr) => judge(pr, []))
    .sort(
      (a, b) =>
        statuses.indexOf(a.status) - statuses.indexOf(b.status) ||
        a.number - b.number,
    );
}

export function format(state: State, rows: Row[]): string {
  const lines = [
    `取得 ${state.fetchedAt} / main ${short(state.tips.main ?? "")}`,
    ...rows.flatMap((r) => [
      `[${r.status}] #${r.number} ${r.title}`,
      ...r.reasons.map((reason) => `  - ${reason}`),
      ...r.recheck.map((reason) => `  - 要検査 ${reason}`),
    ]),
  ];
  if (rows.filter((r) => r.status === "統合候補").length > 1)
    lines.push("統合候補は1件だけ統合し、状態を取り直してから次を決める。");
  return lines.join("\n");
}

const gh = (...args: string[]) =>
  execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 2 ** 28,
    stdio: ["ignore", "pipe", "pipe"],
  });
const api = (path: string) =>
  JSON.parse(gh("api", `repos/{owner}/{repo}/${path}`));

/** checkoutの記録から、ジョブが実際に検査したPR・先頭・基準を読む。 */
export function testedMerge(log: string) {
  const pr = /refs\/remotes\/pull\/(\d+)\/merge/.exec(log);
  const found =
    /HEAD is now at [0-9a-f]+ Merge ([0-9a-f]{40}) into ([0-9a-f]{40})/.exec(
      log,
    );
  return pr && found && { pr: Number(pr[1]), head: found[1]!, base: found[2]! };
}

const mergeBase = (base: string, head: string): string =>
  api(`compare/${base}...${head}?per_page=1`).merge_base_commit.sha;

export type CheckRun = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  details_url: string;
  started_at: string;
  app: { id: number; slug: string };
};
type Required = { context: string; integration_id?: number };

const runPath = (check: CheckRun) =>
  /\/actions\/runs\/\d+/.exec(check.details_url)?.[0].slice(1);

/** ジョブの記録。保存期間を過ぎたものと、まだ読めないものは空にする。 */
function readLog(job: number): string {
  try {
    return gh(
      "api",
      "--allow-escape-sequences",
      `repos/{owner}/{repo}/actions/jobs/${job}/logs`,
    );
  } catch (error) {
    // 通信の失敗は「確認できない」と区別し、ここで止まる。
    if (!/HTTP (404|410)/.test(String(error))) throw error;
    return "";
  }
}

export function requiredChecks(
  found: CheckRun[],
  required: Required[],
  log = readLog,
  createdAt = (run: string): string => api(run).created_at,
): Check[] {
  const jobs = [...found].sort((a, b) => b.id - a.id);
  const runs = new Map<string, Pick<Check, "tested" | "startedAt">>();
  return jobs.flatMap((check) => {
    if (
      !required.some(
        ({ context, integration_id: app }) =>
          check.name === context && (!app || check.app.id === app),
      )
    )
      return [];
    const result = {
      name: check.name,
      conclusion: check.status === "completed" ? check.conclusion : null,
      head: check.head_sha,
      startedAt: check.started_at,
    };
    if (check.app.slug !== "github-actions") return [result];
    const run = runPath(check);
    if (!run) return [{ ...result, tested: null }];
    if (!runs.has(run)) {
      // 実行の pull_requests は現在のPRの値を返すため、検査した対象の確認には使えない。
      // 検査が実行中でも、同じ実行の終わったジョブから対象が分かる。
      let tested: Check["tested"] = null;
      for (const job of jobs)
        if (!tested && runPath(job) === run && job.status === "completed")
          tested = testedMerge(log(job.id));
      runs.set(run, { tested, startedAt: createdAt(run) });
    }
    return [{ ...result, ...runs.get(run) }];
  });
}

const baseChanges = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    timelineItems(last: 100, itemTypes: [BASE_REF_CHANGED_EVENT, AUTOMATIC_BASE_CHANGE_SUCCEEDED_EVENT]) { nodes {
      ... on BaseRefChangedEvent { createdAt from: previousRefName }
      ... on AutomaticBaseChangeSucceededEvent { createdAt from: oldBase }
    } }
  } }
}`;

function fetchState(): State {
  const fetchedAt = new Date().toISOString();
  const required = (
    api("rules/branches/main") as {
      parameters?: { required_status_checks?: Required[] };
    }[]
  ).flatMap((rule) => rule.parameters?.required_status_checks ?? []);
  const list = (state: string, limit: string, fields: string) =>
    JSON.parse(
      gh("pr", "list", "--state", state, "--limit", limit, "--json", fields),
    );
  const pulls: Omit<
    Pull,
    "versioning" | "mergeBase" | "baseChangedAt" | "leftovers" | "checks"
  >[] = list(
    "open",
    "1000",
    "number,title,isDraft,baseRefName,headRefName,headRefOid,mergeable,reviewDecision",
  );
  const closed: State["closed"] = list(
    "closed",
    "200",
    "number,state,headRefName,headRefOid",
  );
  const open = pulls.map((pr): Pull => {
    const changes: { createdAt: string; from: string }[] = JSON.parse(
      gh(
        "api",
        "graphql",
        "-F",
        "owner={owner}",
        "-F",
        "repo={repo}",
        "-F",
        `number=${pr.number}`,
        "-f",
        `query=${baseChanges}`,
      ),
    ).data.repository.pullRequest.timelineItems.nodes;
    const former = new Set(changes.map((change) => change.from));
    former.delete("main");
    former.delete(pr.baseRefName);
    const leftovers = [...former].flatMap((name) => {
      const from = (p: { headRefName: string }) => p.headRefName === name;
      const past = closed.find(from);
      const prior = pulls.find(from) ?? past;
      if (!prior)
        throw new Error(
          `#${pr.number} の以前の基準 ${name} のPRが見つからない`,
        );
      if (prior === past && past.state === "MERGED") return [];
      const shared = mergeBase(prior.headRefOid, pr.headRefOid);
      const { ahead_by } = api(`compare/main...${shared}?per_page=1`);
      return ahead_by ? [prior.number] : [];
    });
    return {
      ...pr,
      versioning: gh(
        "api",
        "--paginate",
        `repos/{owner}/{repo}/pulls/${pr.number}/files?per_page=100`,
        "--jq",
        ".[].filename",
      )
        .split("\n")
        .includes("packages/player-cli/gameplay-changes.json"),
      mergeBase: mergeBase(pr.baseRefName, pr.headRefOid),
      baseChangedAt: changes.at(-1)?.createdAt ?? null,
      leftovers,
      checks: requiredChecks(
        api(`commits/${pr.headRefOid}/check-runs?per_page=100`).check_runs,
        required,
      ),
    };
  });
  // 検査の記録より後に読み、取得中に進んだ基準を見落とさない。
  const tips = Object.fromEntries(
    ["main", ...pulls.map((pr) => pr.baseRefName)].map((name) => [
      name,
      api(`git/ref/heads/${name}`).object.sha as string,
    ]),
  );
  return {
    fetchedAt,
    required: required.map((r) => r.context),
    tips,
    open,
    closed,
  };
}

function cli([command, file, ...options]: string[]) {
  const usage =
    "使い方: pr-order.ts fetch <状態.json> | plan <状態.json> [--after 後:先]... [--reviewed 番号:分岐点..先頭]...";
  if (!file) throw new Error(usage);
  if (command === "fetch" && !options.length) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(fetchState(), null, 2) + "\n");
    return;
  }
  if (command !== "plan") throw new Error(usage);
  const after: [number, number][] = [];
  const reviewed: Record<number, [string, string]> = {};
  for (let i = 0; i < options.length; i += 2) {
    const value = options[i + 1] ?? "";
    const order = /^(\d+):(\d+)$/.exec(value);
    const review = /^(\d+):([0-9a-f]{7,40})\.\.([0-9a-f]{7,40})$/.exec(value);
    if (options[i] === "--after" && order)
      after.push([Number(order[1]), Number(order[2])]);
    else if (options[i] === "--reviewed" && review)
      reviewed[Number(review[1])] = [review[2]!, review[3]!];
    else throw new Error(usage);
  }
  const state = JSON.parse(readFileSync(file, "utf8")) as State;
  console.log(format(state, plan(state, after, reviewed)));
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  cli(process.argv.slice(2));
