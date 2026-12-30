import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("複数対象の手当ては表示した版で送信し、recover は同じ本文を再送する", async () => {
  const [world, device, actor, first, second, wound, otherWound] = [
    1, 2, 3, 4, 5, 6, 7,
  ].map(id);
  const submissions: { requestId: string; revision: string }[] = [];
  let revision = "a".repeat(64);
  const server = createServer(async (request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url?.includes("/session/choices")) {
      response.end(
        JSON.stringify({
          ready: true,
          revision,
          expectedSp: 1,
          fields: [],
          evidence: [],
          usedBytes: 0,
          materialBytes: 0,
          limitBytes: 30000,
          materialLimitBytes: 24000,
        }),
      );
    } else if (request.url?.startsWith(`/api/worlds/${world}/session`)) {
      let body = "";
      for await (const chunk of request) body += chunk;
      submissions.push(JSON.parse(body));
      response.end(JSON.stringify({ state: "accepted" }));
    } else {
      response.end(
        JSON.stringify({
          id: device,
          worldId: world,
          actorId: actor,
          state: "ready",
          joinId: null,
          presetId: null,
          presetVersion: null,
        }),
      );
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const folder = await mkdtemp(join(tmpdir(), "gestaloka-treat-"));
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
    const run = (...args: string[]) =>
      new Promise<{ code: unknown; data: unknown }>((resolve, reject) =>
        execFile(
          process.execPath,
          [
            "--import",
            "tsx",
            "packages/player-cli/src/main.ts",
            "--profile",
            profile,
            "--full-ids",
            ...args,
          ],
          (error, stdout, stderr) => {
            try {
              resolve({ code: error?.code ?? 0, data: JSON.parse(stdout) });
            } catch {
              reject(new Error(stdout + stderr));
            }
          },
        ),
      );
    const single = [
      "play",
      "--template",
      "treat",
      "--pick",
      `target=${first}`,
      "--pick",
      `state=${wound}`,
    ];
    const multi = [
      ...single,
      "--pick",
      `target2=${second}`,
      "--pick",
      `target2State=${otherWound}`,
    ];
    const old = revision;
    expect(await run(...multi)).toMatchObject({
      code: 0,
      data: { revision: old },
    });
    expect(await run(...multi, "--submit")).toMatchObject({
      code: 1,
      data: { code: "REVISION_REQUIRED" },
    });
    revision = "b".repeat(64);
    expect(await run(...multi, "--submit", "--revision", old)).toMatchObject({
      code: 1,
      data: { code: "CHOICE_CHANGED" },
    });
    expect(submissions).toHaveLength(0);
    expect(await run(...multi)).toMatchObject({ code: 0, data: { revision } });
    expect(
      await run(...multi, "--submit", "--revision", revision),
    ).toMatchObject({
      code: 0,
      data: { result: { state: "accepted" } },
    });
    const [firstSent] = submissions;
    expect(firstSent).toMatchObject({ revision });
    revision = "c".repeat(64);
    expect(
      await run("recover", "--request", firstSent!.requestId),
    ).toMatchObject({
      code: 0,
      data: { result: { state: "accepted" } },
    });
    expect(submissions).toEqual([firstSent, firstSent]);
    expect(await run(...single, "--submit")).toMatchObject({
      code: 0,
      data: { result: { state: "accepted" } },
    });
    expect(submissions[2]).toMatchObject({ revision });
  } finally {
    server.close();
    await rm(folder, { recursive: true, force: true });
  }
}, 30000);
