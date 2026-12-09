import { AsyncLocalStorage } from "node:async_hooks";

// 1件のHTTP要求の中で、名前を付けた処理にかかった時間。遅い要求の記録に添える。
export const requestStages = new AsyncLocalStorage<Record<string, number>>();

export async function stage<T>(name: string, work: () => Promise<T>) {
  const stages = requestStages.getStore();
  if (!stages) return work();
  const started = performance.now();
  try {
    return await work();
  } finally {
    stages[name] =
      (stages[name] ?? 0) + Math.round(performance.now() - started);
  }
}
