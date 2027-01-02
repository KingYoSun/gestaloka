import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { registerAssessment } from "../../infra/production/openclaw/assessment.mjs";
import { complete } from "../../infra/production/openclaw/completion.mjs";
import {
  codeScope,
  recordIndex,
  registerOperations,
} from "../../infra/production/openclaw/operations.mjs";
import plugin from "../../infra/production/openclaw/index.mjs";

test("関数の定義と呼び出し元を特定し、文字列中の呼び出しは除外する", async () => {
  const code = [
    "class Example {",
    "  #test(x: string) {",
    "    return x.trim();",
    "  }",
    "  run() { const v = this.#test(''); }",
    "}",
    "const text = 'this.#test()';",
  ];
  const v = await codeScope("example.ts", code, { symbol: "test" });
  assert.equal(v.text, code.slice(1, 4).join("\n"));
  assert.deepEqual(v.callers, [{ name: "#test", caller: "run", line: 5 }]);
  const hit = await codeScope("example.ts", code, { query: "trim" });
  assert.equal(hit.hits[0].scope, "#test");
});

async function projectTool(dir) {
  await mkdir(join(dir, "keys"));
  await writeFile(join(dir, "keys", "github"), "test");
  let factory;
  registerOperations(
    {
      registerHttpRoute() {},
      on() {},
      registerTool(t, { name }) {
        if (name === "gestaloka_github") factory = t;
      },
    },
    {
      operationsAgent: "main",
      operationsDirectory: dir,
      github: { owner: "owner", repository: "repo", project: 2 },
    },
  );
  assert.equal(factory.create({ agentId: "resident" }), null);
  return factory.create({ agentId: "main", assertInvocationCurrent() {} });
}

test("Projectの全件を本文なしで小分けに返し、欠落・重複・変化を全件に見せない", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "project-list-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tool = await projectTool(dir);
  const url = "https://github.com/users/owner/projects/2";
  const types = ["DRAFT_ISSUE", "ISSUE", "PULL_REQUEST", "REDACTED"];
  const states = ["Todo", "Done", "In Progress", null, "Done"];
  let nodes = Array.from({ length: 230 }, (_, i) => ({
    id: "item" + i,
    fullDatabaseId: String(1000 + i),
    type: types[i % 4],
    content: [{}, { url: "issue/" + i }, { url: "pull/" + i }, null][i % 4],
    status: states[i % 5] && { name: states[i % 5] },
    handling: i % 7 ? { name: '"'.repeat(i % 3 ? 5 : 9000) } : null,
  }));
  const hidden = nodes[201];
  hidden.content = null;
  let fault = () => {};
  const sent = [];
  t.mock.method(globalThis, "fetch", async (target, { body }) => {
    const { query, variables } = JSON.parse(body);
    sent.push({ target, query, variables });
    const from = Number(variables.after ?? 0);
    const size = Number(/items\(first:(\d+)/.exec(query)[1]);
    const result = {
      data: {
        user: {
          projectV2: {
            id: "project",
            public: false,
            url,
            items: {
              totalCount: nodes.length,
              pageInfo: {
                hasNextPage: from + size < nodes.length,
                endCursor: String(from + size),
              },
              nodes: nodes.slice(from, from + size),
            },
          },
        },
      },
    };
    const at = nodes.indexOf(hidden) - from;
    if (at >= 0 && at < size)
      result.errors = [
        {
          type: "FORBIDDEN",
          message: "forbidden",
          path: ["user", "projectV2", "items", "nodes", at, "content"],
        },
      ];
    return fault(from, result) ?? Response.json(result);
  });
  const call = async (args) => {
    const { content, details } = await tool.execute("call", {
      action: "projectItems",
      ...args,
    });
    if (!args.after) assert.ok(content[0].text.length <= 8000);
    return details;
  };
  for (const activeOnly of [false, true]) {
    const first = await call({ page: 1, activeOnly });
    const pages = [first];
    while (pages.length < first.pages)
      pages.push(
        await call({
          page: pages.length + 1,
          activeOnly,
          expectedRevision: first.revision,
        }),
      );
    const items = pages.flatMap((v) => v.items);
    const expected = nodes
      .map((v, i) => ({ ...v, n: i + 1 }))
      .filter((v) => !activeOnly || v.status?.name !== "Done");
    assert.deepEqual(
      items.map((v) => [v.n, v.id, v.type]),
      expected.map((v) => [v.n, v.id, v.type]),
    );
    assert.deepEqual(
      [first.total, first.projectTotal],
      [expected.length, nodes.length],
    );
    for (const key of ["ref", "status", "handling"])
      assert.equal(
        first.unverified[key],
        items.filter((v) => v[key] === "未確認").length,
      );
    assert.equal(
      first.unverified.ref,
      expected.filter((v) => !v.content).length,
    );
    assert.equal(
      first.unverified.handling,
      expected.filter((v) => !v.handling).length,
    );
  }
  const before = await call({ page: 2 });
  const { revision } = before;
  assert.deepEqual(
    (await call({ page: 1 })).items.slice(0, 3).map((v) => v.ref),
    [url + "?pane=issue&itemId=1000", "issue/1", "pull/2"],
  );
  const faults = [
    [/502/, 100, () => new Response("", { status: 502 })],
    [
      /途中で失敗/,
      100,
      (_, r) => {
        r.errors = [{ message: "途中で失敗", path: ["nodes", 0, "content"] }];
      },
    ],
    [/総数と一致しません/, 200, ({ items }) => void items.nodes.pop()],
    [/読取中に一覧が/, 100, ({ items }) => void (items.nodes[0] = nodes[99])],
    [/読取中に一覧が/, 100, ({ items }) => void (items.nodes[1] = nodes[100])],
    [/照合できません/, 100, (project) => void (project.public = true)],
    // The rows add up in each case below, so the count alone would accept them.
    [
      /続きを読めません/,
      200,
      ({ items }) => void (items.pageInfo = { hasNextPage: true }),
    ],
    [
      /続きを読めません/,
      200,
      ({ items }, _, from) => {
        if (from < 400) items.pageInfo.hasNextPage = true;
      },
    ],
    [
      /読取中に一覧が/,
      200,
      ({ items }, _, from) => {
        if (from === 200) items.pageInfo.hasNextPage = true;
        else items.totalCount++;
      },
    ],
    [/IDを読めない/, 100, ({ items }) => void (items.nodes[0] = null)],
    [
      /IDを読めない/,
      100,
      ({ items }) => void (items.nodes[0] = { ...items.nodes[0], id: null }),
    ],
  ];
  for (const [message, start, f] of faults) {
    fault = (from, r) =>
      from >= start ? f(r.data.user.projectV2, r, from) : undefined;
    await assert.rejects(call({ page: 2 }), message);
  }
  fault = () => {};
  assert.deepEqual(await call({ page: 2, expectedRevision: revision }), before);
  await assert.rejects(call({ page: before.pages + 1 }), /ページは1から/);
  nodes = [nodes[1], nodes[0], ...nodes.slice(2)];
  assert.notEqual((await call({ page: 2 })).revision, revision);
  await assert.rejects(
    call({ page: 2, expectedRevision: revision }),
    /一覧が変わりました/,
  );
  assert.ok(
    sent.every(
      (v) =>
        v.target === "https://api.github.com/graphql" &&
        v.query.startsWith("query(") &&
        v.variables.n === 2 &&
        v.variables.filter === null,
    ),
  );
  const current = await call({ after: "30", page: 2, activeOnly: true });
  assert.deepEqual(current.items.nodes, nodes.slice(30, 60));
  assert.equal(sent.at(-1).variables.filter, 'status:Todo,"In Progress"');
});

test("運営だけが指定Projectの下書きを現行版から編集し、読戻しまで確認する", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "project-edit-"));
  const prepare = t.mock.method(DatabaseSync.prototype, "prepare");
  t.after(() => {
    prepare.mock.calls[0]?.this.close();
    return rm(dir, { recursive: true, force: true });
  });
  const tool = await projectTool(dir);
  const item = {
    id: "item",
    project: { id: "project", public: false },
    type: "DRAFT_ISSUE",
    content: { id: "draft", title: "題", body: "元" },
  };
  const edits = [];
  const issues = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (url.endsWith("/issues/5"))
      return Response.json({
        number: 5,
        created_at: "start",
        closed_at: "end",
      });
    if (url.endsWith("/pulls/6"))
      return Response.json({ number: 6, changed_files: 1, merged_at: "end" });
    if (url.includes("/pulls/6/files"))
      return Response.json([
        { filename: "source.ts", status: "modified", patch: "omit" },
      ]);
    if (url.includes("/search/issues?")) {
      assert.match(new URL(url).searchParams.get("q"), /is:open in:title/);
      return Response.json({ items: issues });
    }
    if (url.endsWith("/repos/owner/repo/issues")) {
      const issue = { ...JSON.parse(opts.body), number: 1, html_url: "issue" };
      issues.push(issue);
      return Response.json(issue);
    }
    if (url.endsWith("/projectsV2/2/items/123"))
      return Response.json({ node_id: item.id });
    const { query, variables } = JSON.parse(opts.body);
    if (query.includes("timelineItems")) {
      const pr = { number: 6, repository: { nameWithOwner: "owner/repo" } };
      return Response.json({
        data: {
          repository: {
            issue: {
              timelineItems: {
                nodes: [
                  { source: pr },
                  { closer: pr },
                  { subject: { repository: { nameWithOwner: "different" } } },
                ],
              },
            },
          },
        },
      });
    }
    if (query.includes("items(first:")) {
      assert.equal(variables.filter, 'status:Todo,"In Progress"');
      assert.equal(variables.after, "cursor");
    }
    if (query.startsWith("mutation")) {
      edits.push(variables.input);
      Object.assign(item.content, variables.input);
      return Response.json({
        data: { updateProjectV2DraftIssue: { draftIssue: { id: "draft" } } },
      });
    }
    if (variables.id === "item") return Response.json({ data: { node: item } });
    return Response.json({
      data: { user: { projectV2: { id: "project", public: false } } },
    });
  });
  const call = async (action, args = {}) =>
    (await tool.execute("call", { action, itemId: "123", ...args })).details;
  const issue = await call("readIssue", { number: 5 });
  assert.deepEqual(
    [issue.createdAt, issue.closedAt, issue.relatedPulls.map((v) => v.number)],
    ["start", "end", [6]],
  );
  assert.deepEqual((await call("readPull", { number: 6 })).files, [
    { path: "source.ts", status: "modified" },
  ]);
  await call("projectItems", { activeOnly: true, after: "cursor" });
  const problem = {
    caseKey: "failure",
    title: "作成に失敗する",
    body: "検証方法",
  };
  await assert.rejects(
    call("createIssue", { ...problem, body: "@01234567" }),
    /識別子/,
  );
  assert.equal((await call("createIssue", problem)).number, 1);
  const duplicate = await call("createIssue", {
    ...problem,
    caseKey: "another",
  });
  assert.equal(duplicate.existing, true);
  assert.equal(issues.length, 1);
  const { revision } = await call("readProjectItem");
  const edit = {
    expectedRevision: revision,
    caseKey: "case/1",
    body: "元と追記",
  };
  await assert.rejects(
    call("updateDraft", { ...edit, caseKey: "" }),
    /caseKey/,
  );
  item.project.id = "other";
  await assert.rejects(call("updateDraft", edit), /別のProject/);
  item.project.id = "project";
  item.type = "ISSUE";
  await assert.rejects(call("updateDraft", edit), /下書き/);
  item.type = "DRAFT_ISSUE";
  item.content.body = "並行更新";
  await assert.rejects(call("updateDraft", edit), /読み直し/);
  item.content.body = "元";
  assert.equal((await call("updateDraft", edit)).verified, true);
  assert.equal((await call("updateDraft", edit)).verified, true);
  assert.deepEqual(edits, [{ draftIssueId: "draft", body: edit.body }]);
  assert.equal(item.content.title, "題");
});

test("報告を閉じる前に同じ世界・案件・実行の原記録を読み、調査だけでは書き込まない", async () => {
  let factory, end;
  const writes = [];
  const reads = [];
  registerOperations(
    {
      registerHttpRoute() {},
      registerTool(t, { name }) {
        if (name === "gestaloka_operations") factory = t;
      },
      on(name, fn) {
        if (name === "agent_end") end = fn;
      },
    },
    { operationsAgent: "main", worldIds: ["one", "two"], recordCheck: true },
    async (op, args) => {
      writes.push([op, args.reportId]);
      return {};
    },
    async (_cfg, req) => {
      reads.push(req);
      return { reportId: req.reportId, worldId: req.worldId };
    },
  );
  const ctx = {
    agentId: "main",
    sessionKey: "session",
    runId: "run",
    assertInvocationCurrent() {},
  };
  const invoke = (operation, reportId, worldId = "one", context = ctx) =>
    factory.create(context).execute("call", {
      operation,
      worldId,
      args: { reportId },
      requestId: "request",
    });
  const close = (...args) => invoke("reports.put", ...args);
  const tool = factory.create(ctx);
  const fields = {
    reportId: "report",
    terms: ["運搬", "朝"],
    since: "2026-01-01T00:00:00Z",
    until: "2026-01-02T00:00:00Z",
    before: "12",
    recordId: "10",
    commitId: "commit",
  };
  const request = {
    operation: "reports.evidence",
    worldId: "one",
    args: fields,
  };
  const schema = (
    await tool.execute("schema", { ...request, schemaOnly: true })
  ).details;
  for (const key of Object.keys(fields)) {
    assert.ok(schema.properties[key]);
    assert.deepEqual(
      tool.parameters.properties.args.properties[key],
      schema.properties[key],
    );
  }
  assert.equal(schema.properties.account.type, "boolean");
  await tool.execute("account", {
    ...request,
    args: {
      reportId: "report",
      account: true,
      userId: "other",
      actorId: "other",
    },
  });
  assert.deepEqual(reads.pop(), {
    worldId: "one",
    reportId: "report",
    account: true,
  });
  await assert.rejects(close("report"), /reports.evidence/);
  await tool.execute("lookup", {
    ...request,
    args: { ...fields, worldId: "two", caseId: "other" },
  });
  assert.deepEqual(reads, [{ ...fields, worldId: "one" }]);
  await assert.rejects(close("another"), /reports.evidence/);
  await assert.rejects(close("report", "two"), /reports.evidence/);
  await assert.rejects(
    close("report", "one", { ...ctx, runId: "next" }),
    /reports.evidence/,
  );
  assert.deepEqual(writes, []);
  await close("report");
  assert.deepEqual(writes, [["reports.put", "report"]]);
  end({}, ctx);
  await assert.rejects(close("report"), /reports.evidence/);
});
import {
  queueOperations,
  drain,
  dispatchOperations,
} from "../../infra/production/monitor/openclaw.mjs";

test("新着報告と採用案件に同じ起票・継続条件を渡す", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "triage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const hookKeyFile = join(dir, "hook");
  await writeFile(hookKeyFile, "test");
  const cfg = {
    hookKeyFile,
    hookUrl: "http://test/hooks/agent",
    operationsAgent: "main",
  };
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const { message } = JSON.parse(init.body);
    assert.match(message, /product-acceptance/);
    assert.match(message, /searchIssues・searchPulls/);
    assert.match(message, /精算待ち・復旧待ちはIn Progress/);
    assert.match(message, /修正済み・確認待ち=本番に反映済み/);
    if (message.includes('"kind":"reports"'))
      assert.match(message, /reports.evidence/);
    return Response.json({
      ok: true,
      runId: "run",
      completion: { status: "ok", replyDisposition: "silent" },
    });
  });
  for (const kind of ["reports", "project-adopted"])
    await dispatchOperations(cfg, { kind, summary: "確認", details: {} });
});

test("台帳に裁定済みならチャットを起動せず、追加作業は運用AIに届く", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gestaloka-review-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const hookKeyFile = join(dir, "key");
  await writeFile(hookKeyFile, "test");
  const cfg = {
    hookKeyFile,
    hookUrl: "http://test/hooks/agent",
    operationsAgent: "main",
  };
  const body = {
    kind: "npc-review",
    caseKey: "case",
    details: { id: "case", version: 1 },
  };
  const requests = [];
  let mode = "decided";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    requests.push(String(url));
    if (String(url).endsWith("/assessment"))
      return Response.json({
        mode: JSON.parse(init.body).finalize ? "decided" : mode,
        answer: "本人に追加確認する",
      });
    assert.match(JSON.parse(init.body).message, /本人の返答が必要な場合は/);
    return Response.json({
      ok: true,
      runId: "run",
      completion: { status: "ok", replyDisposition: "silent" },
    });
  });
  const noChat = () => assert.fail("chat RPC");
  assert.equal(
    (await dispatchOperations(cfg, body, noChat)).completion.status,
    "ok",
  );
  assert.deepEqual(requests, ["http://test/gestaloka/operations/assessment"]);
  mode = "action";
  await dispatchOperations(cfg, body, noChat);
  assert.deepEqual(requests.slice(1), [
    "http://test/gestaloka/operations/assessment",
    cfg.hookUrl,
    "http://test/gestaloka/operations/assessment",
  ]);
});

test("推論先の制限時だけ同じ入力を代替モデルへ渡す", async () => {
  const selection = { primary: "first/model", fallbacks: ["second/model"] };
  const config = { agents: { defaults: { model: selection } } };
  const input = {
    agentId: "npc",
    messages: [],
    requiredAuthMode: "oauth",
    responseFormat: { type: "json_object" },
  };
  for (const failure of [
    null,
    { stopReason: "error" },
    Object.assign(new Error("quota"), { status: 429 }),
    Object.assign(new Error("denied"), {
      code: "LLM_COMPLETION_NOT_AUTHORIZED",
    }),
  ]) {
    const calls = [];
    const api = {
      config,
      runtime: {
        llm: {
          async complete(req) {
            calls.push(req);
            if (!req.model && failure instanceof Error) throw failure;
            return !req.model && failure ? failure : { text: "ok" };
          },
        },
      },
    };
    if (failure?.code) {
      await assert.rejects(complete(api, input), failure);
      assert.equal(calls.length, 1);
      continue;
    }
    assert.equal((await complete(api, input)).text, "ok");
    assert.deepEqual(
      calls,
      failure
        ? [
            input,
            { ...input, model: "second/model", requiredAuthMode: undefined },
          ]
        : [input],
    );
  }
});

test("照会資料で決められるときは一度の裁定を保存し、再送で推論を繰り返さない", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gestaloka-assessment-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "keys"));
  await writeFile(join(dir, "keys", "hook"), "test");
  await writeFile(join(dir, "standing-policy.md"), "合意済みの期日を引き継ぐ");
  const request = {
    worldId: "world",
    actorId: "actor",
    id: "case",
    version: 2,
    stepId: "step",
  };
  let route,
    runs = 0,
    writes = 0,
    taskUpdates = 0;
  let task = {
    id: "task",
    state: "waiting",
    version: 3,
    wait: { kind: "time", at: "2026-12-19T01:00:00Z" },
    evidence: { kind: "receipt", id: "memo", outcome: "accepted" },
  };
  let memory = {
    id: "case",
    version: 2,
    book: "運用AI照会",
    source: { caseTaskId: "task", caseVersion: 2 },
    label: "期日",
    text: "双方が翌日の期日を確認した",
    references: [],
    fields: null,
  };
  registerAssessment(
    {
      registerHttpRoute(r) {
        route = r;
      },
      runtime: {
        llm: {
          async complete({ messages }) {
            assert.deepEqual(JSON.parse(messages[0].content).verifiedRecords, {
              caseId: "case",
              taskId: "task",
              identity: "unverified",
            });
            assert.equal(JSON.parse(messages[0].content).task.id, "task");
            assert.equal(
              JSON.parse(messages[0].content).standingPolicy,
              "合意済みの期日を引き継ぐ",
            );
            if (++runs === 1) throw new Error("inference interrupted");
            return {
              text: JSON.stringify({
                mode: "decision",
                answer: "合意した期日を使う",
              }),
            };
          },
        },
      },
    },
    {
      operationsDirectory: dir,
      recordCheck: true,
      worldId: "world",
      actors: { resident: "actor" },
      operationsAgent: "main",
    },
    async (op, args) => {
      if (op === "npcs.memory.read") return { items: [memory] };
      if (op === "npcs.tasks.list")
        return {
          items: [task],
          steps: [
            {
              id: "memo",
              at: "2026-12-12T01:00:00Z",
              outcome: { command: "memo", state: "pending" },
            },
          ],
        };
      if (op === "npcs.tasks.put") {
        taskUpdates++;
        assert.equal(args.command.expectedVersion, 3);
        assert.equal(args.command.state, "ready");
        task = {
          ...task,
          state: "ready",
          directive: args.command.note,
          version: 4,
          wait: null,
        };
        return { taskId: "task" };
      }
      assert.equal(op, "npcs.memory.put");
      assert.equal(args.entry.fields, undefined);
      writes++;
      memory = {
        ...args.entry,
        version: 3,
        at: "2026-12-12T01:10:00Z",
        source: { caseTaskId: "task" },
      };
      return { id: "case", version: 3 };
    },
    async (_cfg, q) => {
      assert.deepEqual(
        [q.worldId, q.actorId, q.caseId, q.version],
        ["world", "actor", "case", 2],
      );
      return { caseId: q.caseId, taskId: "task", identity: "unverified" };
    },
  );
  async function invoke(params) {
    const req = Readable.from([Buffer.from(JSON.stringify(params))]);
    req.method = "POST";
    req.headers = { authorization: "Bearer test" };
    let status, body;
    await route.handler(req, {
      writeHead(code) {
        status = code;
      },
      end(data) {
        body = JSON.parse(data);
      },
    });
    assert.equal(status, 200);
    return body.mode;
  }
  await assert.rejects(invoke(request), /inference interrupted/);
  assert.equal(await invoke(request), "decided");
  assert.equal(await invoke(request), "decided");
  assert.deepEqual([runs, writes, taskUpdates], [2, 1, 1]);
  memory = { ...memory, version: 5, text: "予定が決まっている" };
  task = {
    ...task,
    state: "waiting",
    wait: { kind: "time", scheduled: true },
    directive: null,
  };
  assert.equal(
    await invoke({ ...request, version: 4, finalize: true }),
    "review",
  );
  assert.deepEqual([runs, writes, taskUpdates], [2, 1, 1]);
  // Retry a saved verdict even without a waitReason or a memo receipt.
  memory.source.caseVersion = 4;
  task.version = 3;
  task.wait = { kind: "time" };
  task.evidence = null;
  assert.equal(
    await invoke({ ...request, version: 4, taskId: "other" }),
    "review",
  );
  assert.equal(await invoke({ ...request, version: 4 }), "decided");
  assert.equal(await invoke({ ...request, version: 4 }), "decided");
  assert.deepEqual([runs, writes, taskUpdates], [2, 1, 2]);
  const row = {
    id: "case",
    version: 2,
    book: "a",
    label: "b",
    text: "あ".repeat(2000),
  };
  assert.equal(
    recordIndex("npcs.memory.read", { query: {} }, { items: [row] }).items[0]
      .preview.length,
    96,
  );
  assert.equal(
    recordIndex("npcs.memory.read", { query: { id: "case" } }, { items: [row] })
      .items[0].text,
    row.text,
  );
});

test("渡す品と数が決まった裁定は用件の指示に渡す文を添え、運用AI本体が書いた裁定も同じ裁定にかけてそろえる", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gestaloka-assessment-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "keys"));
  await writeFile(join(dir, "keys", "hook"), "test");
  const hand =
    "\nこの用件の中で、用件の相手へ銀貨を500渡す。結果は、渡すときに添える言葉で伝える。相手がその場にいなければ、後で受け取れる受け渡しで送る。";
  const inquiry = {
    id: "case",
    version: 2,
    book: "運用AI照会",
    source: { caseTaskId: "task" },
    label: "報奨",
    text: "報奨はいくらか。この用件では支払わない",
    fields: null,
  };
  let route, memory, task, reply, asked;
  registerAssessment(
    {
      registerHttpRoute(r) {
        route = r;
      },
      runtime: {
        llm: {
          async complete({ systemPrompt, messages }) {
            assert.match(systemPrompt, /handOverに\{label,count\}を返す/);
            assert.match(
              systemPrompt,
              /規程や先例が見つからないことは、確認の不足ではなく裁定の対象である/,
            );
            asked = JSON.parse(messages[0].content);
            return { text: JSON.stringify(reply) };
          },
        },
      },
    },
    {
      operationsDirectory: dir,
      worldId: "world",
      actors: { resident: "actor" },
      operationsAgent: "main",
    },
    async (op, args) => {
      if (op === "npcs.memory.read")
        return { items: [args.query.version === 2 ? inquiry : memory] };
      if (op === "npcs.tasks.list") return { items: [task], steps: [] };
      if (op === "npcs.tasks.put") {
        task = { ...task, directive: args.command.note };
        return { taskId: "task" };
      }
      assert.equal(op, "npcs.memory.put");
      memory = { ...args.entry, version: 3, source: inquiry.source };
      return { id: "case", version: 3 };
    },
  );
  const invoke = async (params) => {
    const req = Readable.from([
      Buffer.from(
        JSON.stringify({ worldId: "world", actorId: "actor", ...params }),
      ),
    ]);
    req.method = "POST";
    req.headers = { authorization: "Bearer test" };
    let body;
    await route.handler(req, {
      writeHead() {},
      end(data) {
        body = JSON.parse(data);
      },
    });
    return body.mode;
  };
  const start = (verdict) => {
    memory = verdict
      ? { ...inquiry, version: 3, book: "運用AI裁定", text: verdict }
      : inquiry;
    task = { id: "task", state: "ready", version: 1 };
    asked = undefined;
  };

  // 窓口の裁定。記録には裁定の本文だけを残し、用件の指示に渡す文を添える。
  start();
  reply = {
    mode: "decision",
    answer: "報奨は500と決まった",
    handOver: { label: "銀貨", count: 500 },
  };
  assert.equal(await invoke({ id: "case", version: 2 }), "decided");
  assert.equal(memory.text, "報奨は500と決まった");
  assert.equal(task.directive, "報奨は500と決まった" + hand);

  // 運用AI本体が書いた裁定。本文を確かめた事実として同じ裁定にかけ、渡すものが決まっていれば次の手をそろえる。
  start("報奨は500。この用件では支払わず、別に渡す");
  reply = {
    mode: "decision",
    answer: "報奨は500。同じ用件で渡す",
    handOver: { label: "銀貨", count: 500 },
  };
  assert.equal(
    await invoke({ id: "case2", version: 2, finalize: true }),
    "decided",
  );
  assert.equal(asked.question, inquiry.text);
  assert.deepEqual(asked.verifiedRecords, {
    照合で確かめた事実: "報奨は500。この用件では支払わず、別に渡す",
  });
  assert.equal(memory.text, "報奨は500。この用件では支払わず、別に渡す");
  assert.equal(task.directive, "報奨は500。同じ用件で渡す" + hand);

  // 渡すものが決まらない裁定と、数の形が崩れた返答では、本体が書いた裁定をそのまま用件へ渡す。
  for (const [id, handOver] of [
    ["case3", undefined],
    ["case4", { label: "銀貨", count: "500" }],
  ]) {
    start("橋の使用は認めない");
    reply = { mode: "decision", answer: "書き直した文", handOver };
    assert.equal(await invoke({ id, version: 2, finalize: true }), "decided");
    assert.equal(task.directive, "橋の使用は認めない");
  }
});

test("人物の台帳操作は宛先を固定し、同じ直接指示を一つの要求・返送先につなぐ", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gestaloka-claw-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "keys"));
  await writeFile(
    join(dir, "keys", "mcp-access.json"),
    JSON.stringify({ token: "test", exp: Date.now() + 200000 }),
  );
  const tools = new Map(),
    calls = [];
  plugin.register({
    pluginConfig: {
      worldId: "world",
      actors: { first: "actor-1", second: "actor-2" },
      operationsAgent: "main",
      controlDirectory: dir,
      api: "http://test",
    },
    registerTool: (factory, { name }) => tools.set(name, factory),
    registerHttpRoute: () => {},
  });
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const r = JSON.parse(init.body);
    if (r.method === "notifications/initialized")
      return new Response(null, { status: 202 });
    if (r.method === "initialize")
      return Response.json({ result: { protocolVersion: "2025-11-25" } });
    calls.push(r.params.arguments);
    return Response.json({
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({ taskId: r.params.arguments.requestId }),
          },
        ],
      },
    });
  });
  const factory = tools.get("gestaloka_instruction");
  assert.equal(
    factory.create({ agentId: "second", senderIsOwner: false }),
    null,
  );
  const ctx = {
    agentId: "first",
    senderIsOwner: true,
    runId: "run",
    currentMessageId: "message",
    sessionKey: "conversation",
    assertInvocationCurrent() {},
  };
  const args = {
    person: "second",
    purpose: "本を返す",
    completion: "持ち主が受け取る",
  };
  await factory.create(ctx).execute("call", args);
  await factory.create({ ...ctx, runId: "retry" }).execute("call2", args);
  assert.equal(calls[0].actorId, "actor-1");
  assert.equal(calls[0].requestId, calls[1].requestId);
  assert.equal("wait" in calls[0].command, false);
  // 時刻だけの依頼は送る前に止め、選び直しを同じ会話のまま一件だけ登録する。
  const timed = { ...args, waitUntil: "2099-01-01T00:00:00Z" },
    direct = (scheduled, currentMessageId) =>
      factory
        .create({ ...ctx, currentMessageId, sessionKey: currentMessageId })
        .execute("call", { ...timed, scheduled });
  await assert.rejects(
    direct(undefined, "chosen"),
    /scheduledがないため、まだ登録していません.*true.*false/,
  );
  assert.equal(calls.length, 2);
  await direct(true, "chosen");
  await direct(false, "early");
  assert.deepEqual(
    calls.slice(2).map((call) => call.command.wait),
    [true, false].map((scheduled) => ({
      kind: "time",
      at: timed.waitUntil,
      scheduled,
    })),
  );
  const db = new DatabaseSync(join(dir, "operations-state.sqlite"));
  try {
    assert.deepEqual(
      db
        .prepare("SELECT session FROM direct")
        .all()
        .map((x) => x.session),
      ["conversation", "chosen", "early"],
    );
  } finally {
    db.close();
  }
});

test("変化通知は再送をまとめ、受付後の終端結果を確認する", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "gestaloka-relay-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const hookKeyFile = join(dir, "key");
  await writeFile(hookKeyFile, "test");
  const cfg = {
    controlDirectory: dir,
    hookKeyFile,
    hookUrl: "http://test",
    operationsAgent: "main",
  };
  const observed = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    observed.push([init.headers["Idempotency-Key"], JSON.parse(init.body)]);
    return Response.json({
      ok: true,
      runId: "run",
      completion: { status: "ok" },
    });
  });
  assert.equal(await drain(cfg), false);
  const event = {
    kind: "monitor-alert",
    caseKey: "one",
    details: { question: "支払条件" },
  };
  queueOperations(cfg, event);
  queueOperations(cfg, event);
  const shown = [],
    pending = [];
  let enqueue;
  plugin.register({
    pluginConfig: { ...cfg, operationsDirectory: dir },
    on() {},
    registerHttpRoute() {},
    registerTool() {},
    registerGatewayMethod(name, handler, options) {
      assert.equal(name, "gestaloka.reportContext");
      assert.equal(options.scope, "operator.admin");
      enqueue = handler;
    },
    session: {
      workflow: {
        async enqueueNextTurnInjection(p) {
          pending.push(p);
          return { enqueued: true, id: p.idempotencyKey };
        },
      },
    },
  });
  await assert.rejects(
    enqueue({
      params: {
        sessionKey: "agent:other:main",
        runId: "run",
        message: "確認済み",
      },
    }),
    /メイン会話/,
  );
  const gateway = (_cfg, method, p) => {
    if (method === "gestaloka.reportContext") return enqueue({ params: p });
    if (method === "chat.inject") {
      shown.push(p);
      return {};
    }
    assert.equal(method, "chat.history");
    return {
      messages: p.sessionKey.endsWith(":main")
        ? []
        : [
            {
              role: "assistant",
              content: [{ type: "text", text: "確認済み" }],
            },
          ],
    };
  };
  assert.equal(await drain(cfg, gateway), true);
  assert.equal(await drain(cfg), false);
  assert.equal(observed.length, 1);
  assert.equal(observed[0][0], "one");
  assert.equal(observed[0][1].waitForCompletion, true);
  assert.equal(observed[0][1].wakeMode, "next-heartbeat");
  assert.equal(observed[0][1].deliver, false);
  assert.equal(shown.length, 1);
  assert.match(shown[0].message, /確認済み/);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].sessionKey, "agent:main:main");
  assert.equal(pending[0].idempotencyKey, "GESTALOKA-運営-run");
  assert.match(pending[0].text, /確認済み/);
  // A replay of a displayed result must neither re-inject nor enqueue it again.
  await dispatchOperations(cfg, event, (_cfg, method) => {
    assert.equal(method, "chat.history");
    return { messages: [{ role: "assistant", content: shown[0].message }] };
  });
  assert.equal(pending.length, 1);
  await assert.rejects(
    dispatchOperations(cfg, event, (_cfg, method) => {
      if (method === "chat.history") return { messages: [] };
      assert.equal(method, "gestaloka.reportContext");
      return { id: "" };
    }),
    /登録先/,
  );
});

async function connections(t, api, logger) {
  const dir = await mkdtemp(join(tmpdir(), "gestaloka-connection-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "keys"));
  await writeFile(join(dir, "client-id"), "秘密の接続");
  await writeFile(join(dir, "keys", "mcp-refresh"), "秘密の更新");
  await writeFile(join(dir, "keys", "github"), "秘密の鍵");
  const access = (exp) =>
    writeFile(
      join(dir, "keys", "mcp-access.json"),
      JSON.stringify({ token: "secret", exp }),
    );
  await access(Date.now() + 3600_000);
  const tools = new Map();
  plugin.register({
    pluginConfig: {
      api,
      worldId: "world",
      worldIds: ["world"],
      actors: { first: "actor" },
      operationsAgent: "main",
      controlDirectory: dir,
      operationsDirectory: dir,
      github: { owner: "owner", repository: "repo", project: 2 },
    },
    logger,
    on() {},
    registerGatewayMethod() {},
    registerHttpRoute() {},
    registerTool: (factory, { name }) => tools.set(name, factory),
  });
  const run = (name, args) =>
    tools
      .get(name)
      .create({
        agentId: "main",
        senderIsOwner: true,
        assertInvocationCurrent() {},
      })
      .execute("call", args);
  return {
    access,
    operate: (schemaOnly = false) =>
      run("gestaloka_operations", {
        worldId: "world",
        operation: "reports.list",
        args: { query: { text: "秘密の本文" } },
        schemaOnly,
      }),
    person: () =>
      run("gestaloka_records", { person: "first", kind: "guidelines" }),
    github: () => run("gestaloka_github", { action: "readIssue", number: 1 }),
  };
}

test("運営用の接続の失敗は、決まった分類の語だけを残し、元の例外をそのまま返す", async (t) => {
  const lines = [];
  const logger = { warn: (...line) => lines.push(line) };
  const { operate, person, github } = await connections(
    t,
    "http://秘密",
    logger,
  );
  let error;
  t.mock.method(globalThis, "fetch", async () => {
    throw error;
  });
  const failed = (details) => Object.assign(new TypeError("秘密の文"), details);
  const same = (e) => e === error;
  const check = async (word, value) => {
    error = value;
    await assert.rejects(operate(), same);
    assert.deepEqual(lines.splice(0), [["GESTALOKA connection: " + word]]);
  };
  for (const [word, codes] of Object.entries({
    timeout: "UND_ERR_HEADERS_TIMEOUT UND_ERR_BODY_TIMEOUT",
    "local-limit": "EAGAIN EMFILE ENFILE ENOMEM ENOBUFS EADDRNOTAVAIL",
    dns: "ENOTFOUND EAI_AGAIN",
    refused: "ECONNREFUSED",
    unreachable: "ENETUNREACH EHOSTUNREACH ENETDOWN",
    "connect-timeout": "ETIMEDOUT UND_ERR_CONNECT_TIMEOUT",
    reset: "ECONNRESET EPIPE UND_ERR_SOCKET",
    tls: "ERR_TLS_CERT_ALTNAME_INVALID ERR_SSL_WRONG_VERSION_NUMBER CERT_HAS_EXPIRED EPROTO DEPTH_ZERO_SELF_SIGNED_CERT SELF_SIGNED_CERT_IN_CHAIN UNABLE_TO_VERIFY_LEAF_SIGNATURE UNABLE_TO_GET_ISSUER_CERT UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    unknown: "秘密の値 ECONNREFUSED_秘密 TimeoutError",
  }))
    for (const code of codes.split(" "))
      await check(word, failed({ cause: failed({ code }) }));
  await check("timeout", new DOMException("秘密", "TimeoutError"));
  // 宛先ごとの失敗が並ぶときは、並び順でなく表の順で決める。
  await check(
    "local-limit",
    failed({
      cause: new AggregateError([
        failed({ code: "ECONNREFUSED" }),
        failed({ code: "EAGAIN" }),
      ]),
    }),
  );
  const loop = failed({ code: 23 });
  loop.cause = loop;
  for (const value of [loop, failed(), failed({ cause: "ECONNREFUSED" })])
    await check("unknown", value);
  for (const other of [person, github]) {
    await assert.rejects(other(), same);
    assert.deepEqual(lines, []);
  }
  for (const broken of [
    undefined,
    {
      warn() {
        throw Error("記録できない");
      },
    },
  ])
    await assert.rejects(
      (await connections(t, "http://秘密", broken)).operate(),
      same,
    );
});

test("運営用の接続は、切れた要求ごとに1行だけ残し、応答が返った失敗と成功では残さない", async (t) => {
  let respond;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const step =
      req.url === "/oauth2/token" ? "token" : JSON.parse(body).method;
    if (respond?.(step, res)) return;
    const result = {
      initialize: { protocolVersion: "2025-11-25" },
      "tools/list": { tools: [{ name: "reports_list", inputSchema: {} }] },
      "tools/call": { content: [{ type: "text", text: "{}" }] },
    }[step];
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        step === "token"
          ? { access_token: "secret", expires_in: 3600 }
          : { id: JSON.parse(body).id, result },
      ),
    );
  });
  const listen = (port) =>
    new Promise((done) => server.listen(port, "127.0.0.1", done));
  await listen(0);
  t.after(() => server.close());
  const lines = [];
  const { access, operate } = await connections(
    t,
    "http://127.0.0.1:" + server.address().port,
    { warn: (line) => lines.push(line) },
  );
  const logged = (...words) =>
    assert.deepEqual(
      lines.splice(0).sort(),
      words.map((word) => "GESTALOKA connection: " + word),
    );
  const on = (target, act) => {
    respond = (step, res) => {
      if (step !== target) return false;
      act(res);
      return true;
    };
  };
  const cut = (res) => res.destroy();
  const half = (res) => {
    res.writeHead(200, { "content-length": 100 });
    res.write("秘密");
    setTimeout(cut, 20, res);
  };
  await operate();
  await operate(true);
  logged();
  for (const step of [
    "token",
    "initialize",
    "notifications/initialized",
    "tools/list",
    "tools/call",
  ])
    for (const act of [cut, half]) {
      if (step === "token") await access(0);
      on(step, act);
      await assert.rejects(operate(step === "tools/list"), TypeError);
      logged("reset");
      await access(Date.now() + 3600_000);
    }
  // 1つの更新を待つ呼び出しがいくつあっても、失敗した要求は1つ。
  await access(0);
  on("token", cut);
  await Promise.all([operate(), operate()].map((p) => assert.rejects(p)));
  logged("reset");
  for (const status of [401, 500]) {
    on("token", (res) => res.writeHead(status).end("秘密"));
    await assert.rejects(operate(), {
      message: "GESTALOKA認証 HTTP " + status,
    });
  }
  on("token", (res) => res.end("壊れた本文"));
  await assert.rejects(operate(), SyntaxError);
  await access(Date.now() + 3600_000);
  for (const status of [401, 500]) {
    on("tools/call", (res) => res.writeHead(status).end("秘密"));
    await assert.rejects(operate(), {
      message: "GESTALOKA MCP HTTP " + status,
    });
  }
  on("tools/call", (res) => res.end('{"id":1,"error":{"message":"断り"}}'));
  await assert.rejects(operate(), { message: "GESTALOKA MCP 断り" });
  logged();
  // 同時に別の理由で失敗した要求は、それぞれの語で残る。
  on("tools/call", cut);
  const real = fetch;
  t.mock.method(globalThis, "fetch", (url, init) =>
    init.body.includes("tools/list")
      ? Promise.reject(Object.assign(Error("秘密"), { code: "EAGAIN" }))
      : real(url, init),
  );
  await Promise.all([operate(), operate(true)].map((p) => assert.rejects(p)));
  logged("local-limit", "reset");
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await assert.rejects(operate(), TypeError);
  logged("refused");
});
