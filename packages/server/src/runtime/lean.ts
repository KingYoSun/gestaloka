import { spawn } from "node:child_process";
import { Socket } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { judgmentStage } from "./request-stages.js";

// src と dist のどちらから呼び出しても、同じサーバー用の実行ファイルを使う。
const engine = fileURLToPath(
  new URL(
    `../../dist/lean/engine${process.platform === "win32" ? ".exe" : ""}`,
    import.meta.url,
  ),
);
let send: ((line: string) => Promise<unknown>) | undefined;
let tail = Promise.resolve();

function start() {
  const child = spawn(engine, [], {
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  // 応答待ちのタイマーだけが親を生かす。親が終わればLeanは標準入力のEOFで終了する。
  child.unref();
  for (const pipe of [child.stdin, child.stdout])
    if (pipe instanceof Socket) pipe.unref();
  let timer: NodeJS.Timeout;
  let pending:
    { resolve(value: unknown): void; reject(reason: Error): void } | undefined;
  function stop(error = new Error("Leanの判定プロセスが終了しました")) {
    if (send !== request) return;
    send = undefined;
    clearTimeout(timer);
    child.kill();
    pending?.reject(error);
  }
  const failed = (cause: Error) =>
    stop(new Error("Leanの判定プロセスと通信できません", { cause }));
  child.on("error", failed);
  child.on("close", () => stop());
  child.stdin.on("error", failed);
  createInterface({ input: child.stdout })
    .on("error", failed)
    .on("line", (line) => {
      if (!pending) return stop();
      try {
        const answer = JSON.parse(line);
        if (typeof answer?.error === "string")
          return stop(new Error(`Leanの判定に失敗しました（${answer.error}）`));
        clearTimeout(timer);
        pending.resolve(answer);
        pending = undefined;
        timer = setTimeout(stop, 30_000).unref();
      } catch {
        stop(new Error("Leanの判定結果を読み取れません"));
      }
    });
  function request(line: string) {
    clearTimeout(timer);
    return new Promise<unknown>((resolve, reject) => {
      pending = { resolve, reject };
      timer = setTimeout(
        () => stop(new Error("Leanの判定が時間内に終わりませんでした")),
        30_000,
      );
      child.stdin.write(line);
    });
  }
  return request;
}

// 行に要求IDを足さずに、一度に一件だけ送る。失敗した要求は自動で再送しない。
export async function lean<T>(request: object): Promise<T> {
  return judgmentStage("lean", () => {
    const line = JSON.stringify(request) + "\n";
    const result = tail.then(() => (send ??= start())(line));
    tail = result.then(
      () => {},
      () => {},
    );
    return result as Promise<T>;
  });
}
