import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { registerAssessment } from "./assessment.mjs";
import { checkRecords } from "./record-check.mjs";

const operations = [
  "worlds.read",
  "worlds.records",
  "worlds.graph",
  "worlds.edit",
  "worldBudgets.read",
  "npcs.read",
  "npcs.tasks.list",
  "npcs.tasks.put",
  "npcs.memory.read",
  "npcs.memory.put",
  "npcs.guidelines.read",
  "npcs.guidelines.put",
  "reports.list",
  "reports.evidence",
  "runtime.logs",
  "reports.put",
  "reportTrades.read",
  "npcs.promotions",
  "npcs.decidePromotion",
  "notices.send",
];
const object = (properties, required) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const str = { type: "string" };
const integer = { type: "integer", minimum: 1 };
const evidenceFields = {
  reportId: str,
  logs: {
    type: "boolean",
    description:
      "trueで本人の要求IDとAPIの判定エラーを照合。既定は報告前1時間、since・untilで変更。通常の記録検索とは別に呼ぶ。",
  },
  requestId: { ...str, description: "logsで絞り込む本人の要求ID" },
  account: {
    type: "boolean",
    description:
      "trueで報告者の登録、人物の紐付け、プレイ許可、認証、退会状況のみを照会。履歴検索とは別に呼ぶ。",
  },
  terms: {
    type: "array",
    items: str,
    description: "入力・観察・状態変更のいずれかに含む語（OR）。短い語で検索。",
  },
  since: { ...str, description: "開始日時（時差付きISO 8601、含む）" },
  until: { ...str, description: "終了日時（時差付きISO 8601、含まない）" },
  before: { ...str, description: "同じ検索条件でnextBeforeから続ける" },
  recordId: { ...str, description: "本人に届いた会話1件の詳細" },
  commitId: { ...str, description: "本人の操作の確定変更。recordId併用可" },
  taskId: { ...str, description: "本人が相手のNPC用件の手順と受領" },
};

export function recordIndex(operation, args, data) {
  if (!Array.isArray(data?.items)) return data;
  if (operation === "npcs.memory.read" && !args.query?.id) {
    return {
      ...data,
      items: data.items.map(({ id, version, book, label, text }) => ({
        id,
        version,
        book,
        label,
        preview: text?.slice(0, 96),
      })),
    };
  }
  if (operation === "npcs.tasks.list" && !args.taskId) {
    return {
      ...data,
      items: data.items.map(
        ({ id, version, state, purpose, wait, counterpartId }) => ({
          id,
          version,
          state,
          purpose: purpose?.slice(0, 120),
          wait,
          counterpartId,
        }),
      ),
    };
  }
  return data;
}

// Resolve declarations and syntactic callers without loading or executing repository code.
export async function codeScope(
  path,
  lines,
  { symbol, query, line, page = 1 },
) {
  const { default: ts } = await import("typescript");
  const file = ts.createSourceFile(
    path,
    lines.join("\n"),
    ts.ScriptTarget.Latest,
  );
  const position = (offset) =>
    file.getLineAndCharacterOfPosition(offset).line + 1;
  const scopes = [],
    calls = [];
  function visit(node, owner, parent) {
    if (ts.isFunctionLike(node) && node.body) {
      const name =
        node.name?.getText(file) ??
        (ts.isVariableDeclaration(parent)
          ? parent.name.getText(file)
          : undefined);
      if (name) {
        owner = name;
        scopes.push({
          name,
          from: position(node.getStart(file)),
          to: position(node.end),
        });
      }
    }
    if (ts.isCallExpression(node))
      calls.push({
        name: (node.expression.name ?? node.expression).getText(file),
        caller: owner,
        line: position(node.getStart(file)),
      });
    ts.forEachChild(node, (child) => visit(child, owner, node));
  }
  visit(file);
  const name = symbol?.replace(/^.*\./, "");
  const targets = name
    ? scopes.filter((s) => s.name === name || s.name === "#" + name)
    : scopes;
  const matches = query
    ? lines.flatMap((text, i) =>
        text.includes(query) &&
        (!name || targets.some((t) => t.from <= i + 1 && i + 1 <= t.to))
          ? [i + 1]
          : [],
      )
    : targets.map((t) => t.from);
  const hits = matches.slice((page - 1) * 20, page * 20).map((n) => ({
    line: n,
    text: lines[n - 1].trim().slice(0, 200),
    scope: targets.find((s) => s.from <= n && n <= s.to)?.name,
  }));
  const at = line ?? hits[0]?.line;
  const scope = targets.find((s) => s.from <= at && at <= s.to);
  const start = at && Math.max(scope?.from ?? 1, at - (query ? 12 : 0));
  const end = start && Math.min(scope?.to ?? lines.length, start + 79);
  const callers = calls.filter((c) => c.name === (scope?.name ?? name));
  return {
    hits,
    totalHits: matches.length,
    scope,
    callers: callers.slice((page - 1) * 20, page * 20),
    totalCallers: callers.length,
    line: start,
    end,
    text: start ? lines.slice(start - 1, end).join("\n") : "",
  };
}

const unverified = "未確認";

// Every call reads the whole Project, so a partial read can never pass for the full list.
export async function projectPage(
  read,
  { page, activeOnly, expectedRevision },
) {
  const changed = "読取中に一覧が変わりました。やり直してください";
  const rows = [],
    ids = new Set();
  let after = null,
    total;
  do {
    const { url, items } = await read(after);
    const { hasNextPage, endCursor } = items.pageInfo;
    total ??= items.totalCount;
    if (items.totalCount !== total) throw Error(changed);
    if (hasNextPage && (!endCursor || !items.nodes.length))
      throw Error("一覧の続きを読めません。やり直してください");
    for (const v of items.nodes) {
      if (!v?.id) throw Error("IDを読めない項目があり、全件を確かめられません");
      if (ids.has(v.id)) throw Error(changed);
      ids.add(v.id);
      rows.push({
        n: rows.length + 1,
        id: v.id,
        type: v.type ?? unverified,
        ref:
          v.content?.url ??
          (v.type === "DRAFT_ISSUE" && v.fullDatabaseId
            ? url + "?pane=issue&itemId=" + v.fullDatabaseId
            : unverified),
        status: v.status?.name ?? unverified,
        handling: v.handling?.name ?? unverified,
      });
    }
    after = hasNextPage ? endCursor : null;
  } while (after);
  if (rows.length !== total)
    throw Error(`一覧が総数と一致しません（${rows.length}/${total}件）`);
  const revision = createHash("sha256")
    .update(JSON.stringify(rows))
    .digest("hex")
    .slice(0, 16);
  if (expectedRevision && expectedRevision !== revision)
    throw Error("一覧が変わりました。page=1から読み直してください");
  const selected = rows.filter(
    (v) =>
      !activeOnly || ["Todo", "In Progress", unverified].includes(v.status),
  );
  const pages = [[]];
  let size = 0;
  for (const row of selected) {
    for (const k in row)
      if (row[k].length > 200) row[k] = row[k].slice(0, 199) + "…";
    const length = JSON.stringify(row).length + 1;
    if (size + length > 7500) {
      pages.push([]);
      size = 0;
    }
    pages.at(-1).push(row);
    size += length;
  }
  if (!pages[page - 1]) throw Error(`ページは1から${pages.length}までです`);
  return {
    page,
    pages: pages.length,
    total: selected.length,
    projectTotal: total,
    unverified: Object.fromEntries(
      ["type", "ref", "status", "handling"].map((k) => [
        k,
        selected.filter((v) => v[k] === unverified).length,
      ]),
    ),
    revision,
    items: pages[page - 1],
  };
}

export function registerOperations(
  api,
  cfg,
  call,
  readEvidence = checkRecords,
) {
  registerAssessment(api, cfg, call);
  // A read in another conversation or a previous run cannot justify closing a report.
  const inspected = new Map();
  api.on("agent_end", (_event, ctx) => {
    inspected.delete(ctx.sessionKey);
  });
  // Only the operator UI and the separately authenticated monitoring hook can start the operations agent.
  // Neither game decisions nor the two resident agents receive these tools.
  function tool(name, description, parameters, fn) {
    api.registerTool(
      {
        contextVersion: 2,
        create(ctx) {
          if (ctx.agentId !== cfg.operationsAgent) return null;
          return {
            name,
            label: name,
            description,
            parameters,
            async execute(toolCallId, p) {
              ctx.assertInvocationCurrent();
              const data = await fn(p, ctx, toolCallId);
              return {
                content: [{ type: "text", text: JSON.stringify(data) }],
                details: data,
              };
            },
          };
        },
      },
      { name },
    );
  }
  if (cfg.recordCheck)
    tool(
      "gestaloka_check_records",
      "回答前に個別照会IDから発言者・元用件・送付先・受領を読み戻す。placeIdで本人のホーム・利用登録、ruleTermで運営方針の該当箇所も照合する。不明や不一致を確定事項として案内しない。",
      object(
        {
          worldId: str,
          actorId: str,
          caseId: str,
          version: integer,
          memoId: str,
          receiptId: str,
          proposedRecipientId: str,
          placeId: str,
          ruleTerm: str,
        },
        ["worldId", "actorId", "caseId"],
      ),
      (p) => checkRecords(cfg, p),
    );
  tool(
    "gestaloka_operations",
    "reports.evidence は args.reportId で本人記録を照合。エラーは args.logs=true でサーバーログを別途確認。登録・プレイ許可・ログイン・退会の調査は args.account=true。terms と since・until で過去を検索し、本人の確定変更も読む。recordId・commitId で詳細。reportTrades.read は args.reportId と args.tradeId（取引の申請の要求ID。公開交換は買い手の交換要求ID。本人の確定記録のcommitIdか明細通知の申請IDから得る）で、報告者の取引の承認・成立・代価・反映先を読む。報告の本文にその要求IDが省略なしで書かれている場合だけ読める（出品のIDは不可）。REPORT_TRADE_NOT_FOUND は本文にIDがない場合も返り、不成立の根拠にしない。missing の not-recorded は記録不足で、読み直しても変わらない。read-failed・changing は時間をおいて読み直す。各操作の引数はschemaOnlyで確認。同じ変更の再送には同じrequestIdを使う。",
    object(
      {
        worldId: str,
        operation: { type: "string", enum: operations },
        // Codex closes objects with no declared keys before invocation.
        args: {
          type: "object",
          properties: {
            ...evidenceFields,
            actorId: str,
            query: { type: "object", additionalProperties: true },
          },
          additionalProperties: true,
        },
        schemaOnly: {
          type: "boolean",
          description: "変更を行わず管理MCPの現在の入力形式を読む。",
        },
        requestId: { type: "string", format: "uuid" },
      },
      ["worldId", "operation", "args"],
    ),
    async (p, ctx) => {
      if (
        !cfg.worldIds.includes(p.worldId) ||
        !operations.includes(p.operation)
      )
        throw Error("対象外の運営操作");
      if (p.operation === "runtime.logs") {
        if (!cfg.recordCheck) throw Error("運用記録の照会が無効です");
        if (p.schemaOnly)
          return object({ since: str, until: str }, ["since", "until"]);
        return checkRecords(cfg, {
          operation: p.operation,
          worldId: p.worldId,
          since: p.args.since,
          until: p.args.until,
        });
      }
      if (p.operation === "reports.evidence") {
        if (!cfg.recordCheck) throw Error("報告の原記録照合が無効です");
        if (p.schemaOnly) return object(evidenceFields, ["reportId"]);
        const { reportId } = p.args;
        if (!reportId) throw Error("報告IDが必要です");
        const evidence = await readEvidence(cfg, {
          worldId: p.worldId,
          ...Object.fromEntries(
            Object.keys(evidenceFields)
              .filter((k) => k in p.args)
              .map((k) => [k, p.args[k]]),
          ),
        });
        if (ctx.sessionKey && p.args.account !== true && p.args.logs !== true) {
          const reports = inspected.get(ctx.sessionKey) ?? new Set();
          reports.add(JSON.stringify([ctx.runId, p.worldId, reportId]));
          inspected.set(ctx.sessionKey, reports);
        }
        return evidence;
      }
      if (p.schemaOnly) return call(p.operation, {}, true);
      if (
        cfg.recordCheck &&
        p.operation === "reports.put" &&
        !inspected
          .get(ctx.sessionKey)
          ?.has(JSON.stringify([ctx.runId, p.worldId, p.args.reportId]))
      )
        throw Error(
          "この報告の reports.evidence を読み、必要な原記録・手順と照合してから決定してください。",
        );
      if (
        /\.(put|edit|send|decidePromotion)$/.test(p.operation) &&
        !p.requestId
      )
        throw Error("再送識別のため、変更ごとのrequestIdを指定してください");
      ctx.assertInvocationCurrent();
      const args = {
        ...p.args,
        worldId: p.worldId,
        requestId: p.requestId ?? randomUUID(),
      };
      return recordIndex(p.operation, args, await call(p.operation, args));
    },
  );
  if (!cfg.github) return;
  const { owner, repository, project } = cfg.github;
  let effects;
  const path =
    "/repos/" +
    encodeURIComponent(owner) +
    "/" +
    encodeURIComponent(repository);
  const actions = [
    "searchIssues",
    "searchPulls",
    "searchCode",
    "readIssue",
    "readPull",
    "readCode",
    "createIssue",
    "commentIssue",
    "projectItems",
    "readProjectItem",
    "projectFields",
    "addDraft",
    "updateDraft",
    "addIssue",
    "setProjectField",
  ];
  tool(
    "gestaloka_github",
    "指定されたリポジトリと非公開Projectだけを扱う。公開文は匿名化する。書き込みの前に既存記録を照合し、caseKeyに元の報告・用件と版を指定する。下書きの編集はreadProjectItemで読んだrevisionをexpectedRevisionに指定してupdateDraft。変更するtitle・bodyだけを全文で渡す。追記時は元の本文を残す。",
    object(
      {
        action: { type: "string", enum: actions },
        caseKey: str,
        query: str,
        number: integer,
        page: {
          ...integer,
          description:
            "projectItems は page=1 からpagesまで読むと、本文なしの全件一覧になる。2ページ目以降は1ページ目のrevisionをexpectedRevisionに渡す。エラーなら同じpageからやり直し、一覧が変わったときだけ1に戻る。取れない値は「未確認」。",
        },
        line: integer,
        symbol: {
          ...str,
          description:
            "readCode は path と関数名 symbol または文字列 query で定義・該当行・同一ファイルの呼び出し元候補を返す。候補はpageで20件ずつ。長い関数はlineで続き。",
        },
        path: str,
        ref: str,
        title: str,
        body: str,
        after: str,
        activeOnly: {
          type: "boolean",
          description:
            "projectItems で Todo と In Progress だけを照合する。page指定時はStatusが未確認の項目も残す",
        },
        itemId: {
          ...str,
          description: "ProjectのリンクのitemIdの数字列、または項目のノードID",
        },
        expectedRevision: str,
        fieldId: str,
        optionId: str,
      },
      ["action"],
    ),
    async (p, ctx) => {
      const token = (
        await readFile(join(cfg.operationsDirectory, "keys", "github"), "utf8")
      ).trim();
      const listing = p.action === "projectItems" && p.page && !p.after;
      const effectful = [
        "createIssue",
        "commentIssue",
        "addDraft",
        "updateDraft",
        "addIssue",
        "setProjectField",
      ].includes(p.action);
      if (effectful && !p.caseKey?.trim())
        throw Error("元の報告・用件と版をcaseKeyに指定してください");
      const effectKey = effectful
        ? createHash("sha256")
            .update(
              JSON.stringify([owner, repository, project, p.action, p.caseKey]),
            )
            .digest("hex")
        : null;
      async function request(route, method = "GET", data) {
        ctx.assertInvocationCurrent();
        const mutation =
          effectKey &&
          method === "POST" &&
          (route !== "/graphql" || data?.query?.startsWith("mutation"));
        if (mutation) {
          if (!effects) {
            effects = new DatabaseSync(
              join(cfg.operationsDirectory, "github-effects.sqlite"),
            );
            effects.exec(
              "CREATE TABLE IF NOT EXISTS effect(key TEXT PRIMARY KEY, response TEXT)",
            );
          }
          const prior = effects
            .prepare("SELECT response FROM effect WHERE key=?")
            .get(effectKey);
          if (prior?.response) return JSON.parse(prior.response);
          if (prior)
            throw Error(
              "この操作は結果未確定です。GitHubの記録を読み戻してください",
            );
          effects.prepare("INSERT INTO effect(key) VALUES(?)").run(effectKey);
        }
        const r = await fetch("https://api.github.com" + route, {
          method,
          redirect: "error",
          headers: {
            authorization: "Bearer " + token,
            "content-type": "application/json",
            accept: "application/vnd.github+json",
            "user-agent": "GESTALOKA-operations",
          },
          body: data && JSON.stringify(data),
          signal: AbortSignal.timeout(30000),
        });
        if (!r.ok) throw Error("GitHub HTTP " + r.status);
        const value = await r.json();
        if (mutation && !value.errors?.length)
          effects
            .prepare("UPDATE effect SET response=? WHERE key=?")
            .run(JSON.stringify(value), effectKey);
        return value;
      }
      const number = () => {
        if (!Number.isSafeInteger(p.number) || p.number < 1)
          throw Error("番号を指定してください");
        return p.number;
      };
      const issue = (v) => ({
        number: v.number,
        title: v.title,
        state: v.state,
        body: v.body,
        url: v.html_url,
        createdAt: v.created_at,
        closedAt: v.closed_at,
        stateReason: v.state_reason,
        updatedAt: v.updated_at,
        mergedAt: v.merged_at,
      });
      async function graph(query, variables) {
        const r = await request("/graphql", "POST", { query, variables });
        // An item whose content is off limits stays in the list as unverified.
        const error = r.errors?.find(
          (e) =>
            !listing || e.type !== "FORBIDDEN" || e.path?.at(-1) !== "content",
        );
        if (error) throw Error(error.message);
        return r.data;
      }
      if (["searchIssues", "searchPulls", "searchCode"].includes(p.action)) {
        if (/(?:^|\s)-?(repo|org|user):/i.test(p.query ?? ""))
          throw Error("検索先は設定済みです");
        const isCode = p.action === "searchCode";
        const r = await request(
          "/search/" +
            (isCode ? "code" : "issues") +
            "?q=" +
            encodeURIComponent(
              "repo:" +
                owner +
                "/" +
                repository +
                (isCode
                  ? " "
                  : p.action === "searchPulls"
                    ? " is:pr "
                    : " is:issue ") +
                (p.query ?? ""),
            ) +
            "&per_page=30&page=" +
            (p.page ?? 1),
        );
        return {
          total: r.total_count,
          items: isCode
            ? r.items.map((v) => ({ path: v.path, sha: v.sha }))
            : r.items.map(issue),
        };
      }
      if (p.action === "readIssue") {
        const row = issue(await request(path + "/issues/" + number()));
        const timeline = (
          await graph(
            "query($owner:String!,$repo:String!,$n:Int!,$after:String){repository(owner:$owner,name:$repo){issue(number:$n){timelineItems(first:50,after:$after,itemTypes:[CROSS_REFERENCED_EVENT,CONNECTED_EVENT,CLOSED_EVENT]){pageInfo{hasNextPage endCursor} nodes{...on CrossReferencedEvent{source{...pr}} ...on ConnectedEvent{subject{...pr}} ...on ClosedEvent{closer{...pr}}}}}}} fragment pr on PullRequest{number title state url createdAt closedAt mergedAt repository{nameWithOwner}}",
            { owner, repo: repository, n: p.number, after: p.after ?? null },
          )
        ).repository.issue.timelineItems;
        const pulls = timeline.nodes
          .map((v) => v.source ?? v.subject ?? v.closer)
          .filter(
            (v) => v?.repository?.nameWithOwner === owner + "/" + repository,
          );
        return {
          ...row,
          relatedPulls: [...new Map(pulls.map((v) => [v.number, v])).values()],
          pageInfo: timeline.pageInfo,
        };
      }
      if (p.action === "readPull") {
        const route = path + "/pulls/" + number();
        const pr = await request(route);
        const files = await request(
          route + "/files?per_page=50&page=" + (p.page ?? 1),
        );
        return {
          ...issue(pr),
          changedFiles: pr.changed_files,
          files: files.map((v) => ({ path: v.filename, status: v.status })),
        };
      }
      if (p.action === "readCode") {
        const component = (p.path ?? "").split("/");
        if (component.some((s) => !s || s === "." || s === ".."))
          throw Error("ファイルのパスを指定してください");
        const v = await request(
          path +
            "/contents/" +
            component.map(encodeURIComponent).join("/") +
            "?ref=" +
            encodeURIComponent(p.ref ?? "main"),
        );
        if (v.type !== "file")
          throw Error("テキストファイルを指定してください");
        const blob =
          v.encoding === "base64"
            ? v
            : await request(path + "/git/blobs/" + encodeURIComponent(v.sha));
        const lines = Buffer.from(blob.content, "base64")
            .toString("utf8")
            .split("\n"),
          line = p.line ?? 1;
        if (p.symbol || p.query)
          return {
            path: v.path,
            sha: v.sha,
            totalLines: lines.length,
            ...(await codeScope(v.path, lines, p)),
          };
        return {
          path: v.path,
          sha: v.sha,
          line,
          totalLines: lines.length,
          text: lines.slice(line - 1, line + 78).join("\n"),
        };
      }
      if (p.action === "createIssue" || p.action === "commentIssue") {
        if (!p.body?.trim() || (p.action === "createIssue" && !p.title?.trim()))
          throw Error("本文と起票時の件名が必要です");
        if (
          /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|@[0-9a-f]{8}\b/i.test(
            (p.title ?? "") + p.body,
          )
        )
          throw Error("公開文から本番識別子を外してください");
        if (p.action === "createIssue") {
          const title = p.title.trim().replace(/["\s]+/g, " ");
          const search = await request(
            "/search/issues?q=" +
              encodeURIComponent(
                `repo:${owner}/${repository} is:issue is:open in:title "${title}"`,
              ),
          );
          if (search.incomplete_results)
            throw Error("既存Issueの検索が未完了です。再照合してください");
          const existing = search.items.find(
            (v) => v.title.trim() === p.title.trim(),
          );
          if (existing)
            return {
              number: existing.number,
              url: existing.html_url,
              existing: true,
            };
        }
        const v = await request(
          path +
            (p.action === "createIssue"
              ? "/issues"
              : "/issues/" + number() + "/comments"),
          "POST",
          { title: p.title, body: p.body },
        );
        return { number: v.number, url: v.html_url };
      }
      const selection =
        p.action === "projectFields"
          ? "fields(first:50){nodes{... on ProjectV2FieldCommon{id name dataType} ... on ProjectV2SingleSelectField{options{id name}}}}"
          : listing
            ? 'url items(first:100,after:$after,query:$filter){totalCount pageInfo{hasNextPage endCursor} nodes{id fullDatabaseId type content{... on Issue{url} ... on PullRequest{url}} status:fieldValueByName(name:"Status"){...option} handling:fieldValueByName(name:"扱い"){...option}}}'
            : p.action === "projectItems"
              ? "items(first:30,after:$after,query:$filter){pageInfo{hasNextPage endCursor} nodes{id type content{... on DraftIssue{title body updatedAt} ... on Issue{title number url state}} fieldValues(first:20){nodes{... on ProjectV2ItemFieldSingleSelectValue{name field{... on ProjectV2FieldCommon{name}}}}}}}"
              : "";
      async function readProject(after) {
        const info = (
          await graph(
            `query($owner:String!,$n:Int!${p.action === "projectItems" ? ",$after:String,$filter:String" : ""}){user(login:$owner){projectV2(number:$n){id title public ${selection}}}}${listing ? " fragment option on ProjectV2ItemFieldSingleSelectValue{name}" : ""}`,
            {
              owner,
              n: project,
              ...(p.action === "projectItems" && {
                after,
                filter:
                  p.activeOnly && !listing ? 'status:Todo,"In Progress"' : null,
              }),
            },
          )
        ).user?.projectV2;
        if (!info || info.public)
          throw Error("非公開の運営Projectを照合できません");
        return info;
      }
      if (listing) return projectPage(readProject, p);
      const info = await readProject(p.after ?? null);
      if (p.action === "projectItems" || p.action === "projectFields")
        return info;
      if (p.action === "addDraft") {
        if (!p.title?.trim() || !p.body?.trim())
          throw Error("下書きの件名と本文が必要です");
        return graph(
          "mutation($p:ID!,$t:String!,$b:String!){addProjectV2DraftIssue(input:{projectId:$p,title:$t,body:$b}){projectItem{id}}}",
          { p: info.id, t: p.title, b: p.body },
        );
      }
      if (p.action === "addIssue") {
        const v = await request(path + "/issues/" + number());
        return graph(
          "mutation($p:ID!,$i:ID!){addProjectV2ItemById(input:{projectId:$p,contentId:$i}){item{id}}}",
          { p: info.id, i: v.node_id },
        );
      }
      let itemId = p.itemId;
      if (/^[0-9]+$/.test(itemId))
        itemId = (
          await request(
            `/users/${encodeURIComponent(owner)}/projectsV2/${project}/items/${itemId}`,
          )
        ).node_id;
      async function readItem() {
        const item = (
          await graph(
            "query($id:ID!){node(id:$id){... on ProjectV2Item{id type project{id public} content{... on DraftIssue{id title body updatedAt}}}}}",
            { id: itemId },
          )
        ).node;
        if (item?.project?.id !== info.id || item.project.public)
          throw Error("別のProjectの項目です");
        return item;
      }
      const item = await readItem();
      if (p.action === "setProjectField") {
        return graph(
          "mutation($p:ID!,$i:ID!,$f:ID!,$o:String!){updateProjectV2ItemFieldValue(input:{projectId:$p,itemId:$i,fieldId:$f,value:{singleSelectOptionId:$o}}){projectV2Item{id}}}",
          { p: info.id, i: item.id, f: p.fieldId, o: p.optionId },
        );
      }
      if (item.type !== "DRAFT_ISSUE" || !item.content?.id)
        throw Error("非公開Projectの下書きだけが対象です");
      const draft = item.content;
      const revision = createHash("sha256")
        .update(JSON.stringify(draft))
        .digest("hex");
      if (p.action === "readProjectItem")
        return {
          itemId: item.id,
          revision,
          title: draft.title,
          body: draft.body,
        };
      if (p.action !== "updateDraft") throw Error("未対応の操作");
      if (
        (!p.title && !p.body) ||
        [p.title, p.body].some((v) => v !== undefined && !v.trim())
      )
        throw Error("変更する件名または本文を指定してください");
      const matches = (v) =>
        v?.id === draft.id &&
        v.title === (p.title ?? draft.title) &&
        v.body === (p.body ?? draft.body);
      if (!matches(draft)) {
        if (revision !== p.expectedRevision)
          throw Error(
            "下書きの版を確認し、readProjectItemで読み直してください",
          );
        await graph(
          "mutation($input:UpdateProjectV2DraftIssueInput!){updateProjectV2DraftIssue(input:$input){draftIssue{id}}}",
          { input: { draftIssueId: draft.id, title: p.title, body: p.body } },
        );
        if (!matches((await readItem()).content))
          throw Error("下書きの読戻しが一致しません");
      }
      return { itemId: item.id, verified: true };
    },
  );
}
