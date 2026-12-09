import { afterEach, expect, test, vi } from "vitest";
import { Health, HealthEvent } from "@gestaloka/contracts";
import { createApp } from "../../apps/api/src/app.js";
import { requestStages } from "@gestaloka/server/access";

const apps: Awaited<ReturnType<typeof createApp>>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

test("公開Zodスキーマに従うHTTP応答とSSEメッセージを返す", async () => {
  const app = await createApp();
  apps.push(app);
  const response = await app.inject("/api/health");
  expect(response.statusCode).toBe(200);
  expect(Health.parse(response.json())).toEqual({
    service: "gestaloka",
    status: "ok",
  });
  const stream = await app.inject({
    url: "/api/health/events",
    headers: { accept: "text/event-stream" },
  });
  expect(stream.headers["content-type"]).toContain("text/event-stream");
  const data = stream.body
    .split("\n")
    .find((line) => line.startsWith("data:"))
    ?.slice(5);
  expect(HealthEvent.parse(JSON.parse(data!))).toEqual({
    type: "health",
    data: response.json(),
  });
});

test("SSEを受け付けないクライアントには明示的に406を返す", async () => {
  const app = await createApp();
  apps.push(app);
  const response = await app.inject({
    url: "/api/health/events",
    headers: { accept: "application/json" },
  });
  expect(response.statusCode).toBe(406);
});

test("1秒以上かかった要求を経路と所要時間つきで記録する", async () => {
  const app = await createApp();
  apps.push(app);
  const lines: string[] = [];
  const warning = vi.spyOn(console, "warn").mockImplementation((value) => {
    lines.push(String(value));
  });
  await app.inject("/api/health");
  expect(lines).toEqual([]);
  let time = 0;
  const now = vi
    .spyOn(performance, "now")
    .mockImplementation(() => (time += 1500));
  try {
    await app.inject("/api/health?view=screen");
    // 要求の処理の中で記録した段階が、同じ要求の記録に載る。
    const parse = vi.spyOn(Health, "parse").mockImplementationOnce((value) => {
      requestStages.getStore()!.work = 7;
      return value as never;
    });
    await app.inject("/api/health");
    parse.mockRestore();
    await app.inject({
      method: "POST",
      url: "/api/health",
      payload: { command: "say" },
    });
  } finally {
    now.mockRestore();
    warning.mockRestore();
  }
  expect(lines.map((line) => JSON.parse(line))).toEqual([
    {
      event: "slow-request",
      method: "GET",
      route: "/api/health",
      view: "screen",
      status: 200,
      elapsedMs: expect.any(Number),
    },
    expect.objectContaining({ route: "/api/health", stages: { work: 7 } }),
    expect.objectContaining({ method: "POST", command: "say", status: 404 }),
  ]);
});
