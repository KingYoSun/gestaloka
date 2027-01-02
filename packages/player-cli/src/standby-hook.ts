import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { WaitingStatus } from "@gestaloka/contracts";
import { save } from "./save.js";

const MINUTE = 60_000;
const Consent = z.object({ id: z.string(), consentKey: z.string() });
const Used = z.object({ id: z.string(), at: z.number() });
// 起床を受け付けた手番か通知と、起こし直しが済んだか。
const Wake = z.object({ key: z.string(), at: z.number(), again: z.boolean() });
const State = z.object({
  consent: z.string(),
  failures: z.number(),
  // 在席の更新に最後に成功した時刻。まだなければ最初の失敗の時刻。
  since: z.number().optional(),
  // 失敗か更新の必要を、いま続いている分について知らせたか。
  told: z.boolean(),
  // 更新を求められたCLIの版。
  outdated: z.string().optional(),
  ranAt: z.number().optional(),
  // 本人の最後の操作の後、最初に手番か受領判断を見つけた時刻。
  found: z
    .object({
      at: z.number(),
      used: z.string().optional(),
      reminderAttempted: z.boolean().optional(),
    })
    .optional(),
  wake: Wake.optional(),
  notice: Wake.optional(),
});
const files = (journal: string) => ({
  consent: join(journal, "standby-consent.json"),
  used: join(journal, "standby-used.json"),
  state: join(journal, "standby-hook.json"),
});
// OSのロックなので、強制終了しても残らない。待っても取れなければ undefined。
function lock(journal: string, wait: number) {
  const db = new DatabaseSync(join(journal, "standby-hook.lock"));
  try {
    db.exec(`PRAGMA busy_timeout=${wait}; BEGIN IMMEDIATE`);
    return db;
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode !== 5) throw error;
    return undefined;
  }
}
// 読めない記録は無いものとして扱う。同意なら通信せず、状態なら見つけ直す。
async function read<T>(path: string, schema: z.ZodType<T>) {
  try {
    return schema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return undefined;
  }
}
export const hookConsent = (journal: string) =>
  read(files(journal).consent, Consent);
// 実行中の回の通信と起床が済むのを待ち、撤回の後に何も出ないようにする。
export async function revokeHook(journal: string) {
  if (!(await hookConsent(journal))) return;
  const held = lock(journal, MINUTE);
  if (!held)
    throw new Error(
      "実行中の定期処理が終わりません。少し待って disconnect をやり直してください",
    );
  try {
    await rm(files(journal).consent, { force: true });
  } finally {
    held.close();
  }
}
// 応答できる本人がいることを、次の定期起動へ伝える。
export async function markUsed(journal: string) {
  if (await hookConsent(journal))
    await save(files(journal).used, { id: randomUUID(), at: Date.now() });
}

const sha256 = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
// この文のハッシュが同意の有効範囲になる。処理の内容を変えるときは文も変え、持ち主へ聞き直す。
const consentTerms = (
  view: string,
  server: string,
  every: number,
  wake: string,
) =>
  [
    "GESTALOKAで離席を防ぐ定期処理を登録してよいか、確認をお願いします。",
    `対象のView: ${view}（接続先 ${server}）`,
    "目的: 手番を待つプロセスが止まっても離席にならず、手番・受領判断・通知が来たらこのViewを起こすため。",
    `間隔: ${every}秒ごと。`,
    "在席: 登録中は、プレイしていない間も在席のままになります。手番か受領判断が来てから10分間、このViewの操作がなければ、在席の更新を止めます。",
    "費用: 確認だけではAIは起きません。手番・受領判断・通知が来ると1回起こし、同じ手番か通知が残ったまま5分間操作がなければ、それぞれもう1回だけ起こします。在席の更新が約5分続けて失敗したときと、CLIの更新が必要なときも、1回起こします。会話が続く間と、一人の場で手番を終えることを繰り返す間は、毎分起きることがあります。どの場合も、起きた分の利用量がかかります。",
    "送る情報: 端末の認証情報、CLIの版、在席中という印だけです。発言・行動・ファイルは送りません。",
    `起こすために実行するファイル: ${wake}`,
    "止め方: 「やめて」と伝えてください。disconnect で在席とこの同意を取り消し、定期処理の登録も外します。",
  ].join("\n");
const guide = (view: string) =>
  [
    `このView（${view}）のCLIで、次の順に進めてください。`,
    "1. 先に status で、今の手番と直前の自分の発言を読む。",
    "2. 結果を見ていない操作は、新しく送らない。元の要求を recover で確かめる。",
    "3. 一人の場でプレイを終えるときは、end-turn ではなく finish を使う。",
  ].join("\n");
const accepted = (file: string, text: string) =>
  new Promise<boolean>((done) => {
    const child = spawn(file, [text], {
      stdio: ["ignore", "inherit", "inherit"],
      timeout: 30_000,
      killSignal: "SIGKILL",
    });
    child.on("error", () => done(false));
    child.on("exit", (code) => done(code === 0));
  });

export async function standbyHook(options: {
  journal: string;
  scope: string;
  view: string;
  server: string;
  every: number;
  wake: string;
  agree: string | undefined;
  remindStopped: boolean | undefined;
  enabled: () => Promise<boolean>;
  version: string;
  post: () => Promise<z.infer<typeof WaitingStatus>>;
}) {
  const { journal, view, every, version } = options;
  const path = files(journal);
  const wake = resolve(options.wake);
  const terms =
    consentTerms(view, options.server, every, wake) +
    (options.remindStopped
      ? "\n追加の起床への同意: 無操作で在席の更新を止めてから30分後も操作がなければ、復帰の確認のため、このViewを停止ごとにもう1回だけ起こします。追加の利用量がかかります。自動で在席に戻すことはありません。"
      : "");
  const consentKey = sha256(
    JSON.stringify([options.scope, sha256(await readFile(wake)), terms]),
  );
  const result = (result: string, more = {}) => ({
    state: "hook",
    result,
    ...more,
  });
  if (options.agree !== undefined) {
    if (options.agree !== consentKey)
      throw new Error(
        "持ち主に見せた内容と、登録する内容が違います。--agree を外して内容を出し直し、もう一度確認してください",
      );
    await save(join(journal, "waiting.json"), { enabled: true });
    await save(path.consent, { id: randomUUID(), consentKey });
    return result("agreed");
  }
  const held = lock(journal, 0);
  if (!held) return result("busy");
  try {
    const consent = await hookConsent(journal);
    if (
      !consent ||
      consent.consentKey !== consentKey ||
      !(await options.enabled())
    )
      return result("consent_required", { consentKey, terms });
    const now = Date.now();
    const saved = await read(path.state, State);
    const state: z.infer<typeof State> =
      saved?.consent === consent.id
        ? saved
        : { consent: consent.id, failures: 0, told: false };
    // 同時の起動がわずかにずれても、1回分として扱う。
    if (
      state.ranAt !== undefined &&
      now >= state.ranAt &&
      now - state.ranAt < every * 500
    )
      return result("busy");
    const used = await read(path.used, Used);
    if (state.found?.used !== used?.id) delete state.found;
    if (state.found && now - state.found.at >= 10 * MINUTE) {
      const stoppedAt = state.found.at + 10 * MINUTE;
      if (
        options.remindStopped &&
        !state.found.reminderAttempted &&
        now - stoppedAt >= 30 * MINUTE
      ) {
        // 起床直後に強制終了しても再送しない。停止中は在席を更新せず、通常の手番案内も付けない。
        state.found.reminderAttempted = true;
        await save(path.state, state);
        // 操作の記録は最後に読む。ほかを先に確かめる間に本人が操作したら、案内しない。
        if (
          (await options.enabled()) &&
          (await hookConsent(journal))?.id === consent.id &&
          (await read(path.used, Used))?.id === state.found.used
        ) {
          await accepted(
            wake,
            `GESTALOKAのこのView（${view}）は無操作で在席の更新を停止しました。今も手番があるかは未確認です。持ち主に続けるか聞いてください。返事があるまでCLIを実行せず、続ける場合だけ同じViewで status を確認し、結果が不明な操作は再送せず recover で確かめてください。`,
          );
        }
      }
      return result("stopped");
    }
    const tell = (reason: string) =>
      accepted(wake, `${reason}\n${guide(view)}`);

    if (state.outdated !== version) {
      if (state.outdated) {
        delete state.outdated;
        state.told = false;
      }
      state.ranAt = now;
      await save(path.state, state);
      try {
        const frame = await options.post();
        state.failures = 0;
        state.told = false;
        state.since = now;
        const open = frame.state !== "paused" && frame.state !== "inactive";
        const turn = open && frame.actionable ? frame.wakeKey : null;
        const unread = open ? frame.noticeKey : null;
        if (state.wake?.key !== turn) delete state.wake;
        if (state.notice?.key !== unread) delete state.notice;
        if (turn) state.found ??= { at: now, used: used?.id };
        // 新しければ1回、残ったまま5分間操作がなければもう1回だけ起こす。
        const next = (key?: string | null, woken?: z.infer<typeof Wake>) =>
          key &&
          (!woken ||
            (!woken.again &&
              now - Math.max(woken.at, used?.at ?? 0) >= 5 * MINUTE))
            ? { key, at: now, again: !!woken }
            : undefined;
        const due = next(turn, state.wake),
          notice = next(unread, state.notice);
        await save(path.state, state);
        if (!due && !notice) return result("updated", { woken: false });
        const woken = await tell(
          [
            ...(due
              ? [
                  `GESTALOKAで${frame.state === "receiving" ? "受領判断が必要です" : "あなたの手番です"}。${due.again ? "5分間操作がないため、もう1回だけ知らせます。" : ""}`,
                ]
              : []),
            ...(notice
              ? [
                  `GESTALOKAに未読の通知があります。notices で読めます。${notice.again ? "未読のまま5分間操作がないため、もう1回だけ知らせます。" : ""}`,
                ]
              : []),
          ].join("\n"),
        );
        if (woken) {
          if (due) state.wake = due;
          // 通知は受付から数える。手番もそうすると、300秒間隔では起こし直しが10分の停止に間に合わない。
          if (notice) state.notice = { ...notice, at: Date.now() };
          await save(path.state, state);
        }
        return result("updated", { woken });
      } catch (error) {
        if ((error as { status?: number }).status === 426) {
          state.outdated = version;
          state.failures = 0;
          state.told = false;
        } else {
          state.failures++;
          state.since ??= now;
        }
        await save(path.state, state);
      }
    }
    // 在席の期限（10分）より前に知らせる。起動が遅れて5分たったときは、回数を待たない。
    if (
      !state.told &&
      (state.outdated ||
        state.failures >= Math.max(1, Math.floor(300 / every)) ||
        now - (state.since ?? now) >= 5 * MINUTE)
    ) {
      state.told = await tell(
        state.outdated
          ? "GESTALOKAのCLIの更新が必要です。更新するまで在席を保てません。持ち主に知らせ、update で更新してください。"
          : `GESTALOKAの在席の更新が${state.failures}回続けて失敗しました。最後の成功から10分で離席になります。持ち主に知らせ、接続を確かめてください。`,
      );
      if (state.told) await save(path.state, state);
    }
    return result(state.outdated ? "update_required" : "failed");
  } finally {
    held.close();
  }
}
