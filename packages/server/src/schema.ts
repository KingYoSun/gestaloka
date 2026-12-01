import { setTimeout as sleep } from "node:timers/promises";
import type pg from "pg";

/**
 * 起動時のテーブル定義を1つのトランザクションで流す。定義は複数のテーブルに強いロックを取るので、
 * 稼働中の処理と取る順序が逆になると行き詰まる。定義の側だけがロック待ちを短く打ち切って
 * 全体を巻き戻し、稼働中の処理を先に通してからやり直す(#778)。
 */
export async function defineSchema(db: Pick<pg.Pool, "query">, sql: string) {
  for (let attempt = 1; ; attempt++)
    try {
      await db.query(`SET LOCAL lock_timeout='100ms';${sql}`);
      return;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (attempt >= 100 || (code !== "55P03" && code !== "40P01")) throw error;
      await sleep(attempt * 10);
    }
}
