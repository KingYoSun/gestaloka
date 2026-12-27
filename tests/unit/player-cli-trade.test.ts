import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { localTime } from "../../packages/player-cli/src/references.js";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [world, device, actor, request, commit] = [1, 2, 3, 4, 5].map(id);
const trade = {
  requestId: request,
  state: "accepted",
  trade: {
    at: "2026-12-27T00:00:00.000Z",
    role: "buyer",
    counterpart: "記録なし",
    items: [{ label: "布", count: 3 }],
    payment: [{ label: "青石", count: 9 }],
    unitPrice: "青石×3",
  },
};
// 対応前のサーバーは trade の指定を落とし、通常の結果を返す。
const received = {
  requestId: request,
  state: "accepted",
  receiptResult: {
    applicationId: request,
    outcome: "accepted",
    turn: 3,
    at: "2026-12-27T00:00:00.000Z",
    message: "旧名の人物が「申請の原文」を受領しました",
  },
};
const confirmed = {
  requestId: request,
  state: "confirmed",
  commitId: commit,
  sp: { reserved: 0, spent: 0 },
};

test.concurrent.each([
  ["売買", ["--trade"], { ...trade, message: "旧名の人物" }, trade],
  ["受領の結果", ["--trade"], received, undefined],
  ["確定の結果", ["--trade"], confirmed, undefined],
  [
    "形の違う売買",
    ["--trade"],
    { ...received, trade: "旧名の人物" },
    undefined,
  ],
  ["指定なしの受領の結果", [], received, received],
  ["指定なしの確定の結果", [], confirmed, confirmed],
] as const)(
  "request-result は、--trade では売買の明細だけを出力する（%s）",
  async (_name, args, body, expected) => {
    const asked: (string | undefined)[] = [];
    const server = createServer((incoming, response) => {
      const result = incoming.url?.includes("/session/requests/");
      if (result) asked.push(incoming.url);
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify(
          result
            ? body
            : {
                id: device,
                worldId: world,
                actorId: actor,
                joinId: null,
                presetId: null,
                presetVersion: null,
                state: "ready",
              },
        ),
      );
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const folder = await mkdtemp(join(tmpdir(), "gestaloka-trade-"));
    const profile = join(folder, "profile.json");
    try {
      await writeFile(
        profile,
        JSON.stringify({
          server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          worldId: world,
          deviceId: device,
          secret: "test",
        }),
      );
      const run = await new Promise<{
        code: unknown;
        stdout: string;
        stderr: string;
      }>((done) =>
        execFile(
          process.execPath,
          [
            "--import",
            "tsx",
            "packages/player-cli/src/main.ts",
            "request-result",
            "--request",
            request!,
            "--full-ids",
            "--profile",
            profile,
            ...args,
          ],
          (error, stdout, stderr) =>
            done({ code: error?.code ?? 0, stdout, stderr }),
        ),
      );
      expect(asked).toEqual([
        `/api/worlds/${world}/session/requests/${request}${args.length ? "?trade=true" : ""}`,
      ]);
      expect(run.code).toBe(expected ? 0 : 1);
      const output = expected ?? {
        state: "error",
        code: "CLI_ERROR",
        message: "接続先のサーバーは売買の照会に対応していません",
      };
      expect(JSON.parse(run.stdout)).toEqual(
        JSON.parse(JSON.stringify(output, localTime)),
      );
      if (args.length)
        expect(run.stdout + run.stderr).not.toMatch(/旧名|原文|commitId/);
    } finally {
      server.close();
      await rm(folder, { recursive: true, force: true });
    }
  },
);
