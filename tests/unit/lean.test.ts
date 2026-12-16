import { spawn } from "node:child_process";
import { expect, test, vi } from "vitest";
import { lean } from "../../packages/server/src/runtime/lean.js";

// 失敗を返す場合も本物のパイプで確かめる。Lean本体の判定は別に照合する。
vi.mock("node:child_process", async (original) => {
  const child = await original<typeof import("node:child_process")>();
  const stub = `
    let n = 0;
    require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
      const { text, fail } = JSON.parse(line);
      if (fail === "exit") process.exit(1);
      if (fail === "invalid") return console.log("{");
      console.log(JSON.stringify(fail ? { error: fail } : { text, n: ++n }));
    });
  `;
  return {
    ...child,
    spawn: vi.fn(() =>
      child.spawn(process.execPath, ["-e", stub], {
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      }),
    ),
  };
});

test("同じプロセスに順に送り、失敗した要求だけを止めて次の要求で起動し直す", async () => {
  const texts = ["行を\n分ける", "確定", "受領"];
  expect(await Promise.all(texts.map((text) => lean({ text })))).toEqual(
    texts.map((text, i) => ({ text, n: i + 1 })),
  );
  expect(spawn).toHaveBeenCalledTimes(1);
  for (const [fail, reason] of [
    ["入力不正", "入力不正"],
    ["invalid", "読み取れません"],
    ["exit", "終了しました"],
  ] as const) {
    const failed = lean({ fail });
    const next = lean({ text: "次" });
    await expect(failed).rejects.toThrow(reason);
    await expect(next).resolves.toEqual({ text: "次", n: 1 });
  }
  expect(spawn).toHaveBeenCalledTimes(4);
  const process = vi.mocked(spawn).mock.results.at(-1)!.value;
  process.kill();
});
