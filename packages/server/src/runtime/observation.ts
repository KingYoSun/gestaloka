import type pg from "pg";

/** 1つの時点を読み取り専用で読む。長い集計はDB側で打ち切り、書き込みは拒否する。 */
export async function readSnapshot<T>(
  pool: Pick<pg.Pool, "connect">,
  read: (db: pg.PoolClient) => Promise<T>,
  timeoutMs = 5000,
): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await db.query("SELECT set_config('statement_timeout',$1,true)", [
      String(timeoutMs),
    ]);
    return await read(db);
  } finally {
    await db.query("ROLLBACK").then(
      () => db.release(),
      (error) => db.release(error),
    );
  }
}

/** 世界のグラフの読み取りを待つ上限。失敗と時間切れは undefined で返し、呼ぶ側が欠測として示す。 */
export async function readWithin<T>(
  read: Promise<T>,
  timeoutMs = 10000,
): Promise<T | undefined> {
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
