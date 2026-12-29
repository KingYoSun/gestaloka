import type { QueryConfig } from "neo4j-driver";
import type pg from "pg";
import { AccessError } from "../http/access-error.js";

/**
 * 1つの時点を読み取り専用で読む。1文と、その2倍で取引全体をDB側で打ち切り、書き込みは拒否する。
 * 上限は取引ごとで、接続待ちと、照会が読む取引の合計は含まない。
 */
export async function readSnapshot<T>(
  pool: Pick<pg.Pool, "connect">,
  read: (db: pg.PoolClient) => Promise<T>,
  timeoutMs = 5000,
): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await db.query(
      "SELECT set_config('statement_timeout',$1,true),set_config('transaction_timeout',$2,true)",
      [String(timeoutMs), String(timeoutMs * 2)],
    );
    return await read(db);
  } finally {
    await db.query("ROLLBACK").then(
      () => db.release(),
      (error) => db.release(error),
    );
  }
}

/**
 * グラフの読み取りを待つ。渡す設定を問い合わせに付け、待つのをやめた後の処理もDB側で打ち切る。
 * 失敗と時間切れは undefined で返し、呼ぶ側が欠測として示す。
 */
export type ReadWithin = <T>(
  read: (config: QueryConfig) => Promise<T>,
  timeoutMs?: number,
) => Promise<T | undefined>;
export async function readWithin<T>(read: Promise<T>, timeoutMs: number) {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      read,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, timeoutMs, undefined);
      }),
    ]);
  } catch (error) {
    console.error("世界の記録の読み取りに失敗", error);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 同時に進める照会の数を抑える。待つのをやめた読み取りも、裏で終わるまで枠を空けない。
 * 一度読めなかった照会は、続くグラフの読み取りを始めない。
 */
export class ReadSlots {
  #active = 0;
  constructor(readonly limit = 2) {}
  async run<T>(work: (within: ReadWithin) => Promise<T>): Promise<T> {
    if (this.#active >= this.limit)
      throw new AccessError(
        503,
        "READ_BUSY",
        "ほかの照会を処理中です。時間をおいて読み直してください",
      );
    this.#active++;
    const reads: Promise<unknown>[] = [];
    let failed = false;
    try {
      return await work(async (read, timeout = 10000) => {
        if (failed) return undefined;
        const pending = read({ transactionConfig: { timeout } });
        reads.push(pending);
        const result = await readWithin(pending, timeout);
        failed ||= result === undefined;
        return result;
      });
    } finally {
      void Promise.allSettled(reads).then(() => this.#active--);
    }
  }
}
