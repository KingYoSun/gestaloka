import { timingSafeEqual } from "node:crypto";

async function save(db, name, value) {
  await db
    .prepare("INSERT OR REPLACE INTO monitor(name,data) VALUES(?,?)")
    .bind(name, JSON.stringify(value))
    .run();
}

const reasons = {
  api: "公開APIの確認に3回連続で失敗しました。",
  host: "主機の監視報告が5分以上届いていません。",
};
const recovered = {
  api: "公開APIの正常な応答を確認しました。",
  host: "主機の監視報告が再開しました。",
  backup: "新しいバックアップの保管と検証が完了しました。",
};

export async function check(env, ok, now) {
  const rows = await env.DB.prepare("SELECT name,data FROM monitor").all();
  const { host, state = { started: now } } = Object.fromEntries(
    rows.results.map((r) => [r.name, JSON.parse(r.data)]),
  );
  const minute = 60000;
  const missing = now - (host?.at ?? state.started) >= 5 * minute;
  state.errors = ok ? 0 : (state.errors ?? 0) + 1;
  const alerts = {
    api: state.errors >= 3 ? true : ok ? false : null,
    host: missing ? true : host ? false : null,
  };
  const failure =
    host?.failedAt > (host?.lastAt ?? 0)
      ? "バックアップの取得または保管検証に失敗しました。"
      : !host?.lastAt
        ? "バックアップの保管検証成功を確認できません。"
        : now - host.lastAt >= 14 * 60 * minute
          ? "最後に確認したバックアップの保管検証成功から14時間以上経過しました。"
          : null;
  if (host) alerts.backup = failure ? true : missing ? null : false;
  for (const [kind, down] of Object.entries(alerts)) {
    if (down === null || down === !!state[kind]) continue;
    const message = down
      ? kind === "backup"
        ? failure
        : reasons[kind]
      : recovered[kind];
    try {
      await env.EMAIL.send({
        from: env.MAIL_FROM,
        to: env.MAIL_TO,
        subject: `[GESTALOKA] ${down ? "異常" : "回復"} ${kind}`,
        text: `${message}\n確認時刻（UTC） ${new Date(now).toISOString()}`,
      });
      state[kind] = down;
      console.log({ event: "monitor_mail", kind, down });
    } catch {
      console.error({ event: "monitor_mail_failed", kind, down });
    }
  }
  await save(env.DB, "state", state);
}

export default {
  async fetch(request, env) {
    const encode = new TextEncoder();
    const actual = encode.encode(request.headers.get("authorization") ?? "");
    const expected = encode.encode(`Bearer ${env.REPORT_TOKEN}`);
    if (
      request.method !== "POST" ||
      !env.REPORT_TOKEN ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    )
      return new Response(null, { status: 403 });
    const report = await request.json().catch(() => null);
    const at = Date.now();
    const valid = (t) =>
      t === null || (Number.isSafeInteger(t) && t > 0 && t <= at + 60000);
    if (!valid(report?.lastAt) || !valid(report?.failedAt))
      return new Response(null, { status: 400 });
    await save(env.DB, "host", {
      at,
      lastAt: report.lastAt,
      failedAt: report.failedAt,
    });
    return new Response(null, { status: 204 });
  },
  async scheduled(_controller, env) {
    const at = new Date().toISOString();
    const signal = AbortSignal.timeout(10_000);
    let status = null;
    let cfRay = null;
    let failure = null;

    try {
      const response = await fetch(env.HEALTH_URL, {
        cache: "no-store",
        cf: { cacheTtlByStatus: { "100-599": -1 } },
        redirect: "manual",
        signal,
      });
      status = response.status;
      cfRay = response.headers.get("cf-ray");
      if (status === 200) {
        const health = await response.json();
        if (health?.service !== "gestaloka" || health.status !== "ok") {
          failure = "invalid_health";
        }
      } else {
        failure = "http_status";
        await response.body?.cancel();
      }
    } catch (error) {
      if (signal.aborted) failure = "timeout";
      else if (error instanceof SyntaxError) failure = "invalid_health";
      else failure ??= "fetch_error";
    }

    console.log({
      event: "api_probe",
      at,
      ok: failure === null,
      status,
      cfRay,
      failure,
    });
    if (env.DB) await check(env, failure === null, Date.now());
  },
};
