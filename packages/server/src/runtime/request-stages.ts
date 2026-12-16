import { AsyncLocalStorage } from "node:async_hooks";

// 1件のHTTP要求の中で、名前を付けた処理にかかった時間。遅い要求の記録に添える。
export const requestStages = new AsyncLocalStorage<Record<string, number>>();

export async function stage<T>(name: string, work: () => Promise<T>) {
  const stages = requestStages.getStore();
  if (!stages) return work();
  const started = performance.now();
  stages[name] ??= 0;
  try {
    return await work();
  } finally {
    const ms = performance.now() - started;
    stages[name] = name.startsWith("judgment.")
      ? Math.round((stages[name] + ms) * 1000) / 1000
      : stages[name] + Math.round(ms);
  }
}

// 製作の受付中だけ記録する。同一要求で複数回通る段階は所要時間を合計する。
export function judgmentStage<T>(
  name:
    | "lawSelect"
    | "lawConfirm"
    | "facts"
    | "selection"
    | "jev"
    | "lean"
    | "roll"
    | "commit",
  work: () => Promise<T>,
) {
  return requestStages.getStore()?.["judgment.total"] === undefined
    ? work()
    : stage("judgment." + name, work);
}
