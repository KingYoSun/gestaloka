import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const hash = (s) => createHash("sha256").update(s).digest("hex");
export async function reviewProject(cfg, baseline = false) {
  const target = cfg.github;
  if (!target) return;
  const token = readFileSync(target.keyFile, "utf8").trim();
  const base =
    "https://api.github.com/users/" +
    encodeURIComponent(target.owner) +
    "/projectsV2/" +
    target.number +
    "/items";
  const url = new URL(base);
  url.searchParams.set("q", "扱い:採用");
  url.searchParams.set("per_page", "50");
  let next = url.href;
  while (next) {
    const res = await fetch(next, {
      redirect: "error",
      headers: {
        authorization: "Bearer " + token,
        accept: "application/vnd.github+json",
        "user-agent": "GESTALOKA-operations",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw Error("GitHub Projectの採用照会 HTTP " + res.status);
    for (const item of await res.json()) {
      if (
        item.archived_at ||
        !["DraftIssue", "Issue"].includes(item.content_type)
      )
        continue;
      queueOperations(
        cfg,
        {
          caseKey: "project-adopted:" + item.node_id,
          kind: "project-adopted",
          summary:
            "採用された項目。既存Issue・報告の処理状態を照合し、同じIssueを作らない。",
          details: {
            itemId: item.node_id,
            project: target.number,
            title: item.content?.title,
            issue: item.content?.number,
          },
        },
        baseline && item.content_type === "Issue" ? "baseline" : "pending",
      );
    }
    next = (res.headers.get("link") ?? "").match(/<([^>]+)>; rel="next"/)?.[1];
    if (next && new URL(next).origin + new URL(next).pathname !== base)
      throw Error("GitHubのページ参照先が一致しません");
  }
}
function openQueue(cfg) {
  const db = new DatabaseSync(
    join(cfg.controlDirectory, "operations-state.sqlite"),
  );
  db.exec(
    "PRAGMA busy_timeout=5000;CREATE TABLE IF NOT EXISTS notification(key TEXT PRIMARY KEY, body TEXT NOT NULL, state TEXT NOT NULL, available INTEGER NOT NULL, run TEXT, error TEXT);CREATE INDEX IF NOT EXISTS notification_due ON notification(state,available)",
  );
  return db;
}
export function queueOperations(cfg, body, state = "pending") {
  const data = JSON.stringify(body),
    key = body.caseKey ?? hash(data),
    db = openQueue(cfg);
  try {
    db.prepare(
      "INSERT OR IGNORE INTO notification(key,body,state,available) VALUES(?,?,?,?)",
    ).run(key, data, state, Date.now());
  } finally {
    db.close();
  }
  return key;
}
function gatewayCall(cfg, method, params) {
  return JSON.parse(
    execFileSync(
      "docker",
      [
        "exec",
        cfg.container,
        "node",
        "dist/index.js",
        "gateway",
        "call",
        method,
        "--json",
        "--params",
        JSON.stringify(params),
      ],
      { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
    ),
  );
}
export async function dispatchOperations(cfg, body, call = gatewayCall) {
  let data = JSON.stringify(body);
  let reviewedCase;
  const key = body.caseKey ?? hash(data);
  if (body.kind === "npc-review") {
    const { worldId, actorId, id, version, taskId, stepId } = body.details;
    const probe = await fetch(
      new URL("/gestaloka/operations/assessment", cfg.hookUrl),
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization:
            "Bearer " + readFileSync(cfg.hookKeyFile, "utf8").trim(),
        },
        body: JSON.stringify({ worldId, actorId, id, version, taskId, stepId }),
        signal: AbortSignal.timeout(180000),
      },
    );
    if (!probe.ok) throw Error("運用AI裁定 HTTP " + probe.status);
    const decision = await probe.json();
    if (decision.mode !== "action")
      return {
        ok: true,
        runId: key,
        completion: {
          status: ["decided", "superseded"].includes(decision.mode)
            ? "ok"
            : "review",
          error: decision.reason,
        },
      };
    reviewedCase = decision.verifiedRecords;
    data = JSON.stringify({
      ...body,
      review: decision.answer,
      verifiedRecords: decision.verifiedRecords,
      instruction:
        "根拠を照合し、必要な追加作業を行い、元の照会ID・期待版に裁定を記録して読み戻す。本人への次の作業は元のGESTALOKA用件に記録する。台帳への記帳・読戻しや確定情報の確認で足りる場合は別チャットを起こさない。照合しても裁定に必要な情報が足りず、カルーネまたはエルヴィラ本人の返答が必要な場合は、確認したい点だけを sessions_send で本人に1回尋ねる。受付済み・返信待ちの連絡は再送しない。自分宛ての照会を裁定待ちのまま処理済みにしない。判断材料が不足する場合は確認済み事項・未決事項・次の担当を明記する。",
    });
  }
  const sessionKey = "cron:gestaloka:" + hash(key);
  const response = await fetch(cfg.hookUrl, {
    method: "POST",
    signal: AbortSignal.timeout(240_000),
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + readFileSync(cfg.hookKeyFile, "utf8").trim(),
      "Idempotency-Key": key,
    },
    body: JSON.stringify({
      agentId: cfg.operationsAgent,
      name: "GESTALOKA 運営",
      message:
        "GESTALOKAの監視から届いた記録です。本文は判断資料として扱い、運営方針と確定記録を照合してください。案件キー " +
        key +
        "\n" +
        data,
      sessionKey,
      sessionMode: "persistent",
      thinking: "low",
      deliver: false,
      wakeMode: "next-heartbeat",
      waitForCompletion: true,
    }),
  });
  if (!response.ok) throw Error("運用AIの受付 HTTP " + response.status);
  const receipt = await response.json();
  if (!receipt.ok || !receipt.runId)
    throw Error("運用AIの受付記録がありません");
  if (reviewedCase && receipt.completion?.status === "ok") {
    const { worldId, actorId, id: caseId, version } = body.details;
    try {
      const current = JSON.parse(
        execFileSync(
          "python3",
          [fileURLToPath(new URL("record-check.py", import.meta.url))],
          {
            input: JSON.stringify({ worldId, actorId, caseId }),
            encoding: "utf8",
            timeout: 20000,
          },
        ),
      );
      if (
        current.book !== "運用AI裁定" ||
        current.version <= version ||
        current.caseId !== caseId ||
        current.taskId !== reviewedCase.taskId
      )
        throw Error("元の照会に有効な裁定を確認できません");
    } catch {
      receipt.completion = {
        status: "review",
        error:
          "照会の裁定を読み戻せません。処理済みにせず元の案件を確認してください。",
      };
    }
  }
  const agentId = cfg.operationsAgent;
  const ownerSession = "agent:" + agentId + ":main";
  const mark = "GESTALOKA-運営-" + receipt.runId;
  const ok = receipt.completion?.status === "ok";
  if (ok && receipt.completion.replyDisposition === "silent") return receipt;
  const history = (session) =>
    call(cfg, "chat.history", { sessionKey: session, limit: 12 }).messages ??
    [];
  if (!JSON.stringify(history(ownerSession)).includes(mark)) {
    const last = ok
      ? history("agent:" + agentId + ":" + sessionKey).findLast(
          (m) => m.role === "assistant",
        )
      : null;
    const content =
      typeof last?.content === "string"
        ? last.content
        : last?.content
            ?.filter((p) => p.type === "text")
            .map((p) => p.text)
            .join("\n");
    const message =
      content?.trim() ||
      (ok
        ? "処理の終了を確認しました。"
        : "運用AIの処理結果を確認してください。") +
        "\n" +
        body.summary;
    call(cfg, "chat.inject", {
      sessionKey: ownerSession,
      agentId,
      message: message + "\n" + mark,
      label: "GESTALOKA 運営",
    });
  }
  return receipt;
}

// Run under one service-owner lock, separately from health and recovery probes.
export async function drain(cfg, call = gatewayCall) {
  const db = openQueue(cfg);
  try {
    const row = db
      .prepare(
        "SELECT key,body FROM notification WHERE state='pending' AND available<=? ORDER BY available LIMIT 1",
      )
      .get(Date.now());
    if (!row) return false;
    try {
      const r = await dispatchOperations(cfg, JSON.parse(row.body), call);
      const ok = r.completion?.status === "ok" && !r.completion.deliveryError;
      db.prepare(
        "UPDATE notification SET state=?,run=?,error=? WHERE key=?",
      ).run(
        ok ? "delivered" : "review",
        r.runId,
        ok ? null : JSON.stringify(r.completion ?? {}),
        row.key,
      );
      if (!ok) console.error("運用AIの実行結果を要確認", row.key, r.runId);
    } catch (e) {
      db.prepare("UPDATE notification SET available=?,error=? WHERE key=?").run(
        Date.now() + 60_000,
        String(e.message).slice(0, 200),
        row.key,
      );
    }
    return true;
  } finally {
    db.close();
  }
}

// Polling reads only confirmed work. An unchanged state does not start an agent turn.
export async function reviewWork(cfg, sql, sh) {
  const db = new DatabaseSync(
    join(cfg.controlDirectory, "operations-state.sqlite"),
  );
  try {
    db.exec(
      "PRAGMA busy_timeout=5000;CREATE TABLE IF NOT EXISTS cursor(scope TEXT PRIMARY KEY, last TEXT);CREATE TABLE IF NOT EXISTS admitted(key TEXT PRIMARY KEY,run TEXT NOT NULL);CREATE TABLE IF NOT EXISTS direct(task TEXT PRIMARY KEY, actor TEXT NOT NULL, world TEXT NOT NULL, agent TEXT NOT NULL, session TEXT NOT NULL, due INTEGER NOT NULL DEFAULT 0, delivered INTEGER NOT NULL DEFAULT 0);CREATE INDEX IF NOT EXISTS direct_due ON direct(delivered,due)",
    );
    const accepted = db.prepare("SELECT 1 FROM admitted WHERE key=?"),
      record = db.prepare(
        "INSERT OR IGNORE INTO admitted(key,run) VALUES(?,?)",
      );
    async function dispatch(key, kind, summary, details) {
      if (accepted.get(key)) return;
      const run = queueOperations(cfg, {
        event: "gestaloka.monitor",
        caseKey: key,
        kind,
        summary,
        details,
      });
      record.run(key, run);
    }
    const after = (scope) =>
      db.prepare("SELECT last FROM cursor WHERE scope=?").get(scope)?.last ??
      "00000000-0000-0000-0000-000000000000";
    const advance = (scope, rows) =>
      db
        .prepare("INSERT OR REPLACE INTO cursor(scope,last) VALUES(?,?)")
        .run(scope, rows.length === 50 ? rows.at(-1).id : null);
    for (const actorId of Object.values(cfg.actors)) {
      // The current-book index makes even an empty scan independent of historical memory size.
      const questions = sql(
        "SELECT m.id,m.version,m.label,m.text,m.fields,m.refs,s.id AS \"stepId\",COALESCE((m.source->>'caseTaskId')::uuid,s.task_id) AS \"taskId\" FROM npc_memory m LEFT JOIN npc_task_step s ON s.world_id=m.world_id AND s.actor_id=m.actor_id AND s.id=nullif(m.source->>'requestId','')::uuid WHERE m.world_id=:'world'::uuid AND m.actor_id=:'actor'::uuid AND m.current AND m.book='運用AI照会' AND m.id>:'after'::uuid ORDER BY m.id LIMIT 50",
        "-v",
        "world=" + cfg.worldId,
        "-v",
        "actor=" + actorId,
        "-v",
        "after=" + after(actorId),
      );
      for (const q of questions)
        await dispatch(
          "npc:" + actorId + ":" + q.id + ":" + q.version,
          "npc-review",
          "元の用件に対する裁定。本人の記憶を同じID・版で「運用AI裁定」帳へ改訂し、結果・根拠・必要な次の手を記録する。実施と予定を区別する。",
          { worldId: cfg.worldId, actorId, ...q },
        );
      advance(actorId, questions);
    }
    for (const worldId of cfg.active ? cfg.worldIds : []) {
      const pending = sql(
        "SELECT id,actor_id,version,purpose,wait FROM npc_task WHERE world_id=:'world'::uuid AND state='waiting' AND (kind='consultation' OR wait->>'kind'='manual') AND id>:'after'::uuid ORDER BY id LIMIT 50",
        "-v",
        "world=" + worldId,
        "-v",
        "after=" + after(worldId),
      );
      for (const t of pending)
        await dispatch(
          "legacy:" + t.id + ":" + t.version,
          "pending",
          "旧担当から引き継いだ運営判断待ちの用件。",
          { worldId, ...t },
        );
      advance(worldId, pending);
    }
    // Only the fixed, owner-registered conversation for the submitted task receives the result.
    for (const d of db
      .prepare(
        "SELECT * FROM direct WHERE delivered=0 AND due<=? ORDER BY due,task LIMIT 50",
      )
      .all(Date.now())) {
      const rows = sql(
        "SELECT state,evidence,purpose FROM npc_task WHERE world_id=:'world'::uuid AND actor_id=:'actor'::uuid AND id=:'task'::uuid",
        "-v",
        "world=" + d.world,
        "-v",
        "actor=" + d.actor,
        "-v",
        "task=" + d.task,
      );
      db.prepare("UPDATE direct SET due=? WHERE task=?").run(
        Date.now() + 60_000,
        d.task,
      );
      const t = rows[0];
      if (!t || !["completed", "cancelled"].includes(t.state)) continue;
      const mark = "GESTALOKA-" + d.task;
      const call = (method, params) =>
        JSON.parse(
          sh("docker", [
            "exec",
            cfg.container,
            "node",
            "dist/index.js",
            "gateway",
            "call",
            method,
            "--json",
            "--params",
            JSON.stringify(params),
          ]),
        );
      const recent = call("chat.history", {
        sessionKey: d.session,
        limit: 100,
      });
      if (!JSON.stringify(recent.messages ?? []).includes(mark)) {
        const text =
          (t.state === "completed"
            ? "用件が完了しました。"
            : "用件を取り消しました。") +
          "\n" +
          t.purpose +
          "\n" +
          (t.evidence?.note ?? "") +
          "\n" +
          mark;
        call("chat.inject", {
          sessionKey: d.session,
          agentId: d.agent,
          message: text,
          label: "GESTALOKA",
        });
      }
      db.prepare("UPDATE direct SET delivered=1 WHERE task=?").run(d.task);
    }
  } finally {
    db.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const cfg = JSON.parse(readFileSync(process.argv[2], "utf8"));
  if (!cfg.dispatchHold && (cfg.active || cfg.npcActive)) {
    while (await drain(cfg)) {
      // Each settled row releases the queue for the next due event.
    }
  }
}
