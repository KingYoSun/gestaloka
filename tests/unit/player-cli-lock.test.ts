import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { PlayerReferences } from "../../packages/player-cli/src/references.js";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [world, device, actor, next, scene] = [1, 2, 3, 4, 5].map(id);

test.concurrent.each([["end-turn"], ["say", "--text", "こんにちは"]])(
  "手元の記録がロックされていても、確定した%sの結果を成功として返す",
  async (...args) => {
    const sent: { command: string; requestId: string }[] = [];
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      if (request.method === "POST") sent.push(JSON.parse(body));
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify(
          request.method === "POST"
            ? {
                state: "accepted",
                turnId: next,
                members: [{ actorId: actor, sceneId: scene }],
              }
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
    const folder = await mkdtemp(join(tmpdir(), "gestaloka-lock-"));
    const profile = join(folder, "profile.json");
    const path = join(`${profile}.requests`, "references.sqlite");
    await mkdir(`${profile}.requests`);
    await writeFile(
      profile,
      JSON.stringify({
        server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        worldId: world,
        deviceId: device,
        secret: "test",
      }),
    );
    const holder = new PlayerReferences(path)["db"];
    holder.exec("BEGIN IMMEDIATE");
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [
        "--import",
        "tsx",
        "packages/player-cli/src/main.ts",
        ...args,
        "--profile",
        profile,
      ]);
      expect(sent).toMatchObject([{ command: args[0] }]);
      expect(JSON.parse(stdout)).toMatchObject({
        requestId: sent[0]!.requestId,
        result: { state: "accepted", turnId: next },
      });
    } finally {
      holder.close();
      server.close();
      await rm(folder, { recursive: true, maxRetries: 5 });
    }
  },
  60000,
);
