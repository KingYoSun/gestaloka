import type pg from "pg";
import { AccessError } from "../http/access.js";

/** 1つの時点を読み取り専用で読む。文と取引全体の時間をDB側で打ち切り、書き込みは拒否する。 */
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

/** グラフの問い合わせに渡し、待つのをやめた後の処理もDB側で打ち切る。 */
export const graphLimit = (timeout = 10000) => ({
  transactionConfig: { timeout },
});

/** グラフの読み取りを待つ。失敗と時間切れは undefined で返し、呼ぶ側が欠測として示す。 */
export type ReadWithin = <T>(
  read: Promise<T>,
  timeoutMs?: number,
) => Promise<T | undefined>;
async function readWithin<T>(read: Promise<T>, timeoutMs = 10000) {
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

/** 同時に進める照会の数を抑える。待つのをやめた読み取りも、裏で終わるまで枠を空けない。 */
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
    try {
      return await work((read, timeoutMs) => {
        reads.push(read);
        return readWithin(read, timeoutMs);
      });
    } finally {
      void Promise.allSettled(reads).then(() => this.#active--);
    }
  }
}
