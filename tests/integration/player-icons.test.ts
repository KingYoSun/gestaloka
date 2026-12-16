import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import sharp from "sharp";
import { readFile, writeFile } from "node:fs/promises";
import { join as pathJoin } from "node:path";
import { cliVersionHeader, playerCli } from "../support/player-cli.js";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { WorldAccess } from "@gestaloka/server/access";
import { createApp } from "../../apps/api/src/app.js";
import { fixtureRuntime } from "../support/provider.js";
import { fixtureBody } from "../support/model.js";
import { fixtureAuth } from "../support/auth.js";
import { isolatedDatabases } from "../support/isolated-db.js";
import type { WorldProposal } from "@gestaloka/server/agent";
import { startPlayLoop } from "../../apps/worker/src/play-loop.js";
import {
  withDrainedWorker,
  workerSocket,
} from "../../apps/worker/src/deployment.js";

const isolated = isolatedDatabases(),
  scope = `icons-${randomUUID()}`;
let runtime: Awaited<ReturnType<typeof fixtureRuntime>>["runtime"],
  access: WorldAccess,
  auth: Awaited<ReturnType<typeof fixtureAuth>>,
  app: Awaited<ReturnType<typeof createApp>>,
  admin: Awaited<ReturnType<typeof auth.person>>,
  one: Awaited<ReturnType<typeof auth.person>>,
  two: typeof one,
  world: string,
  graph: string,
  preset: string;
type Player = {
  entry: string;
  actor: string;
  name: string;
  icon: string | null;
};
let a: Player, b: Player, c: Player;
const picture = async (color: string) =>
  (
    await sharp({
      create: { width: 24, height: 16, channels: 3, background: color },
    })
      .png()
      .toBuffer()
  ).toString("base64");
const put = (cookie: string, entry: string, image: string | null) =>
  app.inject({
    method: "PUT",
    url: `/api/worlds/${world}/players/${entry}/icon`,
    headers: { cookie, "x-gestaloka-request": "1" },
    payload: { image },
  });
const knowledge = (person: typeof one, actor: string) =>
  app.inject({
    url: `/api/worlds/${world}/knowledge?actorId=${actor}`,
    headers: { cookie: person.cookie },
  });

beforeAll(async () => {
  await isolated.setup();
  let sequence = 0;
  ({ runtime } = await fixtureRuntime(
    scope,
    (content) => {
      const proposal = content as WorldProposal;
      if (proposal.newParticipantId)
        return {
          ...proposal,
          changes: {
            ...proposal.changes,
            nodes: proposal.changes.nodes.map((n) =>
              n.id === proposal.newParticipantId
                ? { ...n, text: `村民${++sequence}` }
                : n,
            ),
            edges: proposal.changes.edges.filter(
              (e) =>
                e.kind !== "see" || e.text === "あなたが初めて知覚した景色",
            ),
          },
        };
      return content;
    },
    isolated.databases,
  ));
  access = new WorldAccess(runtime);
  auth = await fixtureAuth(isolated.databases.postgres);
  await access.setup();
  app = await createApp(access, auth.identity, undefined, auth.operations);
  admin = await auth.person();
  one = await auth.person();
  two = await auth.person();
  world = (
    await access.create(admin.id, {
      requestId: randomUUID(),
      prompt: "アイコンの共有を検証する世界",
      budgetUsd: 100,
    })
  ).id;
  await runtime.tick(world);
  graph = (await runtime.get(world)).world_id!;
  await access.command(admin.id, world, {
    requestId: randomUUID(),
    command: "finish",
  });
  await auth.operations.execute(admin.id, randomUUID(), {
    operation: "worlds.configure",
    worldId: world,
    title: "アイコンの村",
    description: "",
    published: true,
    accepting: true,
    dailySpLimit: 73,
    dailySpResetTime: "06:15",
    reason: "検証",
  });
  preset = randomUUID();
  const invitation = await auth.worldInvite(admin.id, world, 2);
  for (const person of [one, two])
    await auth.operations.execute(person.id, randomUUID(), {
      operation: "account.register",
      invitation,
    });
  await auth.operations.execute(admin.id, randomUUID(), {
    operation: "presets.put",
    presetId: preset,
    title: "村民",
    description: "",
    settings: "この地に暮らす",
    expectedVersion: 0,
    reason: "検証",
  });
}, 60000);
afterAll(async () => {
  await app?.close();
  for (const suffix of [
    "",
    "-play",
    "-scenes",
    "-joins",
    "-shared-scenes",
    "-scene-deadlines",
  ])
    await isolated.databases.queue.deleteQueue(`e2e-${scope}${suffix}`);
  if (graph)
    await isolated.databases.graph.executeQuery(
      "MATCH(n) WHERE n.worldId=$world DETACH DELETE n",
      { world: graph },
    );
  await isolated.close();
});

async function join(person: typeof one, color?: string): Promise<Player> {
  const entry = randomUUID();
  const command = {
    operation: "worlds.join" as const,
    worldId: world,
    presetId: preset,
    presetVersion: 1,
  };
  await auth.operations.execute(person.id, entry, command, {
    players: access.players,
  });
  let icon: string | null = null;
  if (color) {
    const response = await put(person.cookie, entry, await picture(color));
    expect(response.statusCode).toBe(200);
    icon = response.json().image;
  }
  // The image belongs to the request while generation is still asynchronous, including a replay.
  await auth.operations.execute(person.id, entry, command, {
    players: access.players,
  });
  expect(
    (await access.players.list(person.id, world, undefined, entry)).items[0],
  ).toMatchObject({ state: "joining", actorId: null, icon });
  await access.players.tick(entry);
  const player = (await access.players.list(person.id, world, undefined, entry))
    .items[0]!;
  expect(player.icon).toBe(icon);
  return { entry, actor: player.actorId!, name: player.name!, icon };
}

test.each([false, true])(
  "配備時は人物の保存を待ち、期限超過なら旧ワーカーで処理を続ける（期限超過=%s）",
  async (timeout) => {
    const { queue, postgres } = isolated.databases;
    const players = access.players;
    const invitation = await auth.worldInvite(admin.id, world, 2);
    const first = await auth.person();
    const second = await auth.person();
    for (const person of [first, second])
      await auth.operations.execute(person.id, randomUUID(), {
        operation: "account.register",
        invitation,
      });
    const submit = (person: typeof first, id: string) =>
      auth.operations.execute(
        person.id,
        id,
        {
          operation: "worlds.join",
          worldId: world,
          presetId: preset,
          presetVersion: 1,
        },
        { players },
      );
    const entry = randomUUID();
    const nextEntry = randomUUID();
    const player = () => players.list(first.id, world, undefined, entry);
    const model = runtime.agent.model;
    const transport = model.transport;
    let release!: () => void;
    let reviewing = false;
    const responseGate = new Promise<void>((resolve) => (release = resolve));
    const review = vi
      .spyOn(model, "transport")
      .mockImplementation(async (...args) => {
        const input = fixtureBody(args[1]).messages?.find(
          (message: { role: string }) => message.role === "user",
        );
        if (!reviewing && input && JSON.parse(input.content).commitReview) {
          reviewing = true;
          await responseGate;
        }
        return transport(...args);
      });
    const workers = [
      {
        start: () => players.work(),
        stop: vi.fn(() => queue.offWork(players.queueName, { wait: true })),
      },
    ];
    const path = workerSocket(process.pid);
    const idle = async () => {};
    const stop = await startPlayLoop(
      { tickNpcs: idle, expire: idle, deliverReservations: idle },
      path,
      undefined,
      workers,
    );
    let replaced = false;
    let deployment: Promise<void> | undefined;
    const queued = async () =>
      (await queue.findJobs(players.queueName, { data: { id: nextEntry } }))[0]
        ?.state;
    const reviews = async () =>
      (
        await postgres.query(
          "SELECT state FROM llm_call WHERE response_id=$1 AND request->>'role'='world-commit'",
          [entry],
        )
      ).rows;
    try {
      await workers[0]!.start();
      await submit(first, entry);
      await vi.waitFor(() => expect(reviewing).toBe(true), { timeout: 5000 });
      const { commit_id: commitId } = (
        await postgres.query(
          "SELECT o.commit_id FROM world_join j JOIN world_operation o ON o.id=j.operation_id WHERE j.id=$1",
          [entry],
        )
      ).rows[0];
      const verifyActor = async () => {
        const { actorId, state } = (await player()).items[0]!;
        expect(state).toBe("ready");
        expect(actorId).toEqual(expect.any(String));
        expect(await reviews()).toEqual([{ state: "complete" }]);
        const receipt = await runtime.agent.store.receipt(graph, commitId);
        expect(
          receipt?.changes.nodes.filter((node) => node.id === actorId),
        ).toHaveLength(1);
        expect(
          (await players.list(first.id, world)).items.map(
            (item) => item.actorId,
          ),
        ).toEqual([actorId]);
      };
      const hold = spawn(process.execPath, [
        "apps/worker/dist/deployment.js",
        "hold",
        path,
      ]);
      const attempt = withDrainedWorker(
        hold,
        async () => {
          await verifyActor();
          expect(await queued()).toBe("created");
          await stop();
          replaced = true;
        },
        timeout ? 3000 : 10000,
      );
      deployment = timeout
        ? expect(attempt).rejects.toThrow("処理の保存待ちが上限")
        : attempt;
      await vi.waitFor(() => expect(workers[0]!.stop).toHaveBeenCalledOnce());
      await submit(second, nextEntry);
      await delay(1100);
      expect(await queued()).toBe("created");
      expect(await reviews()).toEqual([{ state: "pending" }]);
      expect((await player()).items[0]).toMatchObject({
        state: "joining",
        actorId: null,
      });
      expect(replaced).toBe(false);
      if (timeout) await deployment;
      release();
      await deployment;
      expect(replaced).toBe(!timeout);
      if (timeout) await vi.waitFor(verifyActor, { timeout: 5000 });
      else await players.work();
      await vi.waitFor(
        async () => {
          expect(await queued()).toBe("completed");
          expect(
            (await players.list(second.id, world, undefined, nextEntry))
              .items[0]?.actorId,
          ).toEqual(expect.any(String));
        },
        { timeout: 5000 },
      );
    } finally {
      release();
      await deployment?.catch(() => {});
      await stop();
      await queue.offWork(players.queueName, { wait: true });
      review.mockRestore();
    }
  },
);

test("2ユーザーの画像を参加要求に結び付け、同じ持ち主の人物を分離する", async () => {
  a = await join(one, "red");
  b = await join(one);
  c = await join(two, "blue");
  expect(a.icon).not.toBe(c.icon);
  expect(
    (await access.players.list(one.id, world)).items
      .map((p) => p.actorId)
      .sort(),
  ).toEqual([a.actor, b.actor].sort());
  const changed = await put(one.cookie, a.entry, await picture("green"));
  expect(changed.statusCode).toBe(200);
  a.icon = changed.json().image;
  expect(
    (await access.players.list(one.id, world, undefined, b.entry)).items[0]!
      .icon,
  ).toBeNull();
  const read = await app.inject({
    url: `/api/worlds/${world}/players/${a.entry}`,
    headers: { cookie: one.cookie },
  });
  expect(read.json().player).toMatchObject({
    actorId: a.actor,
    name: a.name,
    icon: a.icon,
  });
  expect((await put(one.cookie, c.entry, null)).statusCode).toBe(404);
  const hidden = await app.inject({
    url: `/api/worlds/${world}/players/${c.entry}`,
    headers: { cookie: one.cookie },
  });
  expect(hidden.json()).toEqual({ player: null });
  expect((await knowledge(one, c.actor)).statusCode).toBe(404);
});

test("一般公開の話だけ、画面のHTMLにOGPを入れて人物アイコン・作品名・添付画像のカードを返す", async () => {
  const post = async (payload: Record<string, unknown>) =>
    (
      await app.inject({
        method: "POST",
        url: `/api/worlds/${world}/stories`,
        headers: { cookie: two.cookie, "x-gestaloka-request": "1" },
        payload: { requestId: randomUUID(), body: "本文", ...payload },
      })
    ).json().storyId as string;
  const open = await post({
    title: '港の"夜"<と>朝',
    author: "語り手",
    public: true,
    body: `**港**に&着いた。\n\n${"長い航海の果てに。".repeat(20)}`,
    image: await picture("navy"),
    episodeTitle: "到着",
  });
  await post({ storyId: open, episodeTitle: "出航" });
  const closed = await post({ title: "内緒の話", author: "語り手" });
  const page = await app.inject(`/stories/${open}`);
  expect(page.statusCode).toBe(200);
  const meta = Object.fromEntries(
    [
      ...page.body.matchAll(
        /<meta (?:property|name)="([^"]+)" content="([^"]*)"/g,
      ),
    ].map(([, key, value]) => [key, value]),
  );
  expect(meta).toMatchObject({
    "og:title": "港の&#34;夜&#34;&#60;と&#62;朝 第1話 到着",
    "og:url": expect.stringMatching(
      new RegExp(`/stories/${open}\\?episode=1$`),
    ),
    "og:image": expect.stringMatching(
      new RegExp(`/api/stories/${open}/episodes/1/og\\.jpg\\?v=[0-9a-f]{16}$`),
    ),
    "twitter:card": "summary_large_image",
  });
  expect(meta["og:description"]).toMatch(
    /^港に&#38;着いた。 長い航海の果てに。/,
  );
  expect([...meta["og:description"]!.replaceAll("&#38;", "&")]).toHaveLength(
    100,
  );
  expect(page.body).toContain('<div id="root"></div>');
  const second = await app.inject(`/stories/${open}?episode=2`);
  expect(second.body).toContain(
    'content="港の&#34;夜&#34;&#60;と&#62;朝 第2話 出航"',
  );
  expect(second.body).not.toContain(meta["og:image"]);
  const card = await app.inject(
    meta["og:image"]!.replace(/^https?:\/\/[^/]+/, ""),
  );
  expect(card.statusCode).toBe(200);
  expect(card.headers["content-type"]).toBe("image/jpeg");
  expect(await sharp(card.rawPayload).metadata()).toMatchObject({
    format: "jpeg",
    width: 1200,
    height: 630,
  });
  const plain = await app.inject(`/api/stories/${open}/episodes/2/og.jpg`);
  expect(plain.statusCode).toBe(200);
  for (const hidden of [closed, randomUUID()]) {
    const html = await app.inject(`/stories/${hidden}`);
    expect(html.statusCode).toBe(200);
    expect(html.body).not.toContain("og:");
    expect(html.body).not.toContain("内緒");
    expect(
      (await app.inject(`/api/stories/${hidden}/episodes/1/og.jpg`)).statusCode,
    ).toBe(404);
  }
  expect(
    (await app.inject(`/api/stories/${open}/episodes/3/og.jpg`)).statusCode,
  ).toBe(404);
});

test("作品と各話の停止を独立に扱い、解除や復元で取下げや停止中の内容を公開しない", async () => {
  // @ts-expect-error 運営用のNodeスクリプトには型宣言がない。
  const moderation = await import("../../infra/production/story-review.mjs");
  const { reviewStory, restoreStoryHolds } = moderation;
  // @ts-expect-error 運営用のNodeスクリプトには型宣言がない。
  const { Withdrawals } = await import("../../infra/production/withdrawal.mjs");
  const pool = isolated.databases.postgres;
  const authority = randomUUID();
  const engine = {
    pool,
    env: { ...process.env, OPERATIONS_TOKEN_SECRET: randomUUID() },
    load: async () => authority,
  };
  const withdrawals = new Withdrawals(engine);
  await withdrawals.db.end();
  withdrawals.db = pool;
  await withdrawals
    .authority(engine.env.OPERATIONS_TOKEN_SECRET, true)
    .catch((e: Error) => {
      if (e.message !== "WITHDRAWAL_LEDGER_UNAVAILABLE") throw e;
    });
  await withdrawals.query("register", [
    createHash("sha256")
      .update("withdrawal-ledger:" + engine.env.OPERATIONS_TOKEN_SECRET)
      .digest("hex"),
    authority,
  ]);
  const control = { ...engine, withdrawals };
  const write = async (payload: Record<string, unknown>) => {
    const res = await app.inject({
      method: "POST",
      url: `/api/worlds/${world}/stories`,
      headers: { cookie: two.cookie, "x-gestaloka-request": "1" },
      payload: { requestId: randomUUID(), ...payload },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().storyId as string;
  };
  const image = await picture("#482036");
  const data = {
    title: "夜の波",
    author: "水鳥",
    body: "秘密の岸",
    image,
    public: true,
  };
  const storyId = await write(data);
  await write({ storyId, body: "夜明け" });
  const review = (decision: string, episode?: number) =>
    reviewStory(control, {
      action: "story-review",
      storyId,
      episode,
      decision,
      reason: "掲載範囲の確認",
    });
  const api = `/api/stories/${storyId}`;
  const get = (url: string, cookie?: string) =>
    app.inject({ url, headers: cookie ? { cookie } : {} });
  const list = async (cookie?: string) =>
    (await get("/api/stories", cookie))
      .json()
      .items.find((item: { id: string }) => item.id === storyId);
  expect((await get("/auth/privacy")).body).toContain(
    'id="contact">問い合わせ先 <a href="mailto:operator@example.test"',
  );
  const cover = (await list()).image;
  const card = api + "/episodes/1/og.jpg";
  expect((await get(cover)).headers["cdn-cache-control"]).toBe(
    "public, max-age=86400",
  );
  expect((await get(card)).headers["cache-control"]).toBe("no-store");
  const req = randomUUID();
  await auth.operations.execute(one.id, req, {
    operation: "stories.read",
    storyId,
    episode: "1",
  });
  const lookup = { operation: "requests.read" as const, id: req };
  const lookupId = randomUUID();
  await auth.operations.execute(one.id, lookupId, lookup);
  await review("hold", 1);
  for (const id of [lookupId, randomUUID()])
    await expect(
      auth.operations.execute(one.id, id, lookup),
    ).rejects.toMatchObject({ status: 404 });
  await expect(
    auth.operations.execute(one.id, req, {
      operation: "stories.read",
      storyId,
      episode: "1",
    }),
  ).rejects.toMatchObject({ status: 404 });
  for (const cookie of [undefined, one.cookie]) {
    expect(await list(cookie)).toMatchObject({ image: null, latestEpisode: 2 });
    const page = await get(api, cookie);
    expect(page.headers["cache-control"]).toContain("no-store");
    expect(page.json()).toMatchObject({
      episodes: [{ number: 2 }],
      episode: { body: "夜明け" },
      previousEpisode: null,
    });
    for (const url of [api + "?episode=1&image=1", card, cover]) {
      const denied = await get(url, cookie);
      expect(denied.statusCode).toBe(404);
      expect(denied.headers["cache-control"]).toContain("no-store");
    }
  }
  expect((await get(`/stories/${storyId}?episode=1`)).body).not.toContain(
    "og:",
  );
  await review("hold");
  for (const cookie of [undefined, one.cookie]) {
    expect(await list(cookie)).toBeUndefined();
    expect((await get(api, cookie)).statusCode).toBe(404);
  }
  expect(await list(two.cookie)).toBeDefined();
  expect(
    (await get(api + "?episode=1&image=1", two.cookie)).json().episode.image,
  ).toBeTruthy();
  await write({ operation: "edit", storyId, episode: 1, body: "修正済み" });
  expect(await review("inspect", 1)).toMatchObject({
    story: { body: "修正済み", episode_suspended: true },
    latest: { suspended: true },
  });
  await review("release");
  expect((await get(api + "?episode=1")).statusCode).toBe(404);
  await review("release", 1);
  expect((await get(api)).json().episode.body).toBe("修正済み");
  expect((await get(cover)).statusCode).toBe(200);
  await restoreStoryHolds(control, authority, "2000-01-01T00:00:00.000Z");
  expect(await list()).toBeUndefined();
  const other = await write({ ...data, title: "別作品" });
  expect((await get(cover)).statusCode).toBe(200);
  expect((await get("/api/stories/" + other)).statusCode).toBe(200);
  await write({ operation: "delete", storyId, episode: 1 });
  await write({ operation: "edit", storyId, public: false });
  await review("release", 1);
  await review("release");
  expect(await list()).toBeUndefined();
  expect((await get(api, one.cookie)).json().episode.number).toBe(2);
  await review("hold");
  await write({ operation: "delete", storyId });
  await review("release");
  expect(await list(two.cookie)).toBeUndefined();
});
test("名前を識別できる観測だけに顔を添え、未知・匿名・未観測の情報を返さない", async () => {
  expect(JSON.stringify((await knowledge(one, a.actor)).json())).not.toContain(
    c.icon,
  );
  const event = randomUUID(),
    anonymous = randomUUID(),
    commit = randomUUID();
  const namedText = `${c.name}が手を振った。`;
  const changes = {
    nodes: [event, anonymous].map((id) => ({
      id,
      kind: "event" as const,
      text: "共有の出来事",
      period: { from: 0, until: 0 },
    })),
    revisions: [],
    endEdges: [],
    edges: [
      ...[event, anonymous].map((target) => ({
        id: randomUUID(),
        kind: "happen" as const,
        source: c.actor,
        target,
        period: { from: 0, until: 0 },
      })),
      ...[
        { source: a.actor, target: event, text: namedText },
        {
          source: a.actor,
          target: anonymous,
          text: `正体不明の人影が、${c.name}の噂を口にした。`,
        },
        { source: c.actor, target: a.actor, text: `${a.name}と出会った。` },
      ].map((e) => ({
        ...e,
        id: randomUUID(),
        kind: "see" as const,
        period: { from: 0 },
      })),
    ],
  };
  await runtime.agent.store.commit(
    await runtime.agent.store.claim(graph, commit),
    runtime.agent.store.context(graph),
    { commitId: commit, at: 0, changes },
  );
  const items = (await knowledge(one, a.actor)).json().items;
  expect(
    items.find((i: { text: string }) => i.text === namedText).characters,
  ).toEqual([]);
  expect(
    items.find((i: { text: string }) => i.text.startsWith("正体不明"))
      .characters,
  ).toEqual([]);
  expect(JSON.stringify((await knowledge(one, b.actor)).json())).not.toContain(
    c.icon,
  );
  expect(
    (await knowledge(two, c.actor))
      .json()
      .items.find((i: { text: string }) => i.text.includes(a.name)).characters,
  ).toEqual([{ actorId: a.actor, name: a.name, icon: a.icon }]);

  const opened = { scene: { id: randomUUID() } };
  await isolated.databases.postgres.query(
    "INSERT INTO world_scene(id,construction_id,actor_id,state,data) VALUES($1,$2,$3,'active',$4)",
    [
      opened.scene.id,
      world,
      a.actor,
      {
        worldId: graph,
        commandId: randomUUID(),
        at: 0,
        startedAt: 0,
        actions: [],
        events: [],
        choices: [],
      },
    ],
  );
  const scene = (await access.scenes.latest(
    world,
    isolated.databases.postgres,
    false,
    a.actor,
  ))!;
  scene.data.background = {
    type: "background",
    synopsis: namedText,
    participants: [a.actor, c.actor],
    facts: [],
    unknowns: [],
    creations: [],
    beliefs: [],
    perceptions: [
      { observerId: a.actor, sourceIds: [c.actor], text: namedText },
    ],
  };
  scene.data.events = [
    {
      id: event,
      actorId: c.actor,
      text: "内部の出来事",
      period: { from: 0, until: 0 },
      receipts: [
        {
          observerId: a.actor,
          text: namedText,
          information: [{ id: c.actor, evidence: namedText }],
        },
      ],
    },
    {
      id: randomUUID(),
      actorId: c.actor,
      text: c.name,
      period: { from: 0, until: 0 },
      receipts: [
        { observerId: a.actor, text: `${c.name}の噂を語る見知らぬ人影。` },
      ],
    },
  ];
  scene.data.actions = [
    { id: randomUUID(), text: "声をかける", state: "complete" },
  ];
  await isolated.databases.postgres.query(
    "UPDATE world_scene SET data=$2 WHERE id=$1",
    [scene.id, scene.data],
  );
  for (const compact of [true, false]) {
    const view = (await access.scene(one.id, world, compact, a.actor)).scene!;
    expect(view.synopsisCharacters).toEqual([
      { actorId: c.actor, name: c.name, icon: c.icon },
    ]);
  }
  const records = await access.sceneRecords(one.id, world, {
    actorId: a.actor,
    sceneId: opened.scene!.id,
    kind: "events",
  });
  expect(records.items.find((i) => i.text === namedText)!.characters).toEqual([
    { actorId: c.actor, name: c.name, icon: c.icon },
  ]);
  expect(
    records.items.find((i) => i.text === `${c.name}の噂を語る見知らぬ人影。`)!
      .characters,
  ).toEqual([]);
  expect(
    (await knowledge(one, a.actor))
      .json()
      .items.find((i: { text: string }) => i.text === namedText).characters,
  ).toEqual([{ actorId: c.actor, name: c.name, icon: c.icon }]);
  expect(
    (
      await access.sceneRecords(one.id, world, {
        actorId: a.actor,
        sceneId: scene.id,
        kind: "actions",
      })
    ).items[0]!.characters,
  ).toEqual([{ actorId: a.actor, name: a.name, icon: a.icon }]);
});

test("不正画像で成立済みの参加と以前の画像を失わず、再試行・解除・旧人物を扱う", async () => {
  for (const image of [
    "bad",
    (
      await sharp({
        create: { width: 4097, height: 1, channels: 3, background: "red" },
      })
        .png()
        .toBuffer()
    ).toString("base64"),
  ])
    expect((await put(one.cookie, a.entry, image)).statusCode).toBe(400);
  expect(
    (await access.players.list(one.id, world, undefined, a.entry)).items[0],
  ).toMatchObject({ state: "ready", icon: a.icon });
  const retried = await put(one.cookie, b.entry, await picture("gold"));
  expect(retried.statusCode).toBe(200);
  expect((await put(one.cookie, b.entry, null)).json()).toEqual({
    image: null,
  });
  expect((await access.player(one.id, world, b.actor)).viewerId).toBe(b.actor);
  // Existing grants without a world_join row use the same settings API.
  await isolated.databases.postgres.query(
    "DELETE FROM world_join WHERE id=$1",
    [b.entry],
  );
  expect(
    (await access.players.list(one.id, world, undefined, b.entry)).items[0]!
      .icon,
  ).toBeNull();
  expect(
    (await put(one.cookie, b.entry, await picture("orange"))).statusCode,
  ).toBe(200);
  const csrf = await app.inject({
    method: "PUT",
    url: `/api/worlds/${world}/players/${a.entry}/icon`,
    headers: {
      cookie: one.cookie,
      origin: "https://other.invalid",
      "x-gestaloka-request": "1",
    },
    payload: { image: null },
  });
  expect(csrf.statusCode).toBe(403);
});

test("CLIから参加時の画像を復旧し、Webとの更新・解除と村民単位の認可を共有する", async () => {
  const fixture = await playerCli(app),
    { base, directory } = fixture;
  // This test uses the same IDs in CLI output, HTTP paths and database assertions.
  const run = (profile: string, ...args: string[]) =>
    fixture.run(profile, ...args, "--full-ids");
  const profiles = [
    pathJoin(directory, "one.json"),
    pathJoin(directory, "two.json"),
  ];
  const red = pathJoin(directory, "red.png"),
    blue = pathJoin(directory, "blue.png"),
    bad = pathJoin(directory, "bad.png");
  await writeFile(red, Buffer.from(await picture("red"), "base64"));
  await writeFile(blue, Buffer.from(await picture("blue"), "base64"));
  await writeFile(bad, "not an image");
  const webUrl = "https://play.example.test";
  vi.stubEnv("ORY_APP_URL", webUrl);
  try {
    const first = await run(
        profiles[0]!,
        "connect",
        "--server",
        base,
        "--world",
        world,
      ),
      second = await run(
        profiles[1]!,
        "connect",
        "--server",
        base,
        "--world",
        world,
      );
    expect(
      (await fixture.approve(one.cookie, first.userCode, `preset:${preset}:1`))
        .statusCode,
    ).toBe(302);
    expect(
      (await fixture.approve(two.cookie, second.userCode, `preset:${preset}:1`))
        .statusCode,
    ).toBe(302);
    fixture.dropNextResponse(`/api/worlds/${world}/players/${first.id}/icon`);
    const lost = await run(profiles[0]!, "join", "--icon", red);
    expect(lost.state).toBe("error");
    expect(lost.requestId).not.toBe(first.id);
    const recovered = await run(profiles[0]!, "recover");
    expect(recovered.requestId).toBe(lost.requestId);
    expect(recovered.state).toBe("joining");
    expect(recovered.welcome).toBeUndefined();
    const failed = await run(profiles[1]!, "join", "--icon", bad);
    expect(failed.code).toBe("ICON_INVALID");
    expect(
      (await access.players.list(two.id, world, undefined, second.id)).items[0],
    ).toMatchObject({ state: "joining", icon: null });
    expect((await run(profiles[1]!, "icon", "--file", blue)).state).toBe(
      "joining",
    );
    await access.players.tick(first.id);
    await access.players.tick(second.id);
    const web = (cookie: string, id: string) =>
      app.inject({
        url: `/api/worlds/${world}/players/${id}`,
        headers: { cookie },
      });
    const firstPlayer = (await web(one.cookie, first.id)).json().player,
      secondPlayer = (await web(two.cookie, second.id)).json().player;
    const ready = await run(profiles[0]!, "status");
    expect(ready.state).toBe("ready");
    expect(ready.welcome).toMatchObject({
      instruction: expect.stringContaining("リンクを含めて"),
      guideUrl: `${webUrl}/api/player-cli/SKILL.md`,
      markdown: expect.stringContaining("アイコンの村"),
    });
    expect(ready.welcome.markdown).toContain(firstPlayer.name);
    expect(ready.welcome.markdown).toContain("1日73 SP");
    expect(ready.welcome.markdown).toContain("毎日06:15（日本時間）");
    expect(ready.welcome.markdown).toContain(
      `[この世界のプレイヤー一覧](${webUrl}/worlds/${world})`,
    );
    expect(ready.welcome.markdown).toContain(
      `[この世界のSTORIES](${webUrl}/stories?worldId=${world})`,
    );
    expect((await run(profiles[0]!, "status")).welcome).toBeUndefined();
    const resumed = await run(profiles[1]!, "recover");
    expect(resumed.state).toBe("ready");
    expect(resumed.welcome.markdown).toContain(secondPlayer.name);
    expect(recovered.result).toEqual({ hasIcon: true });
    expect(firstPlayer.icon).toMatch(/^\/api\/images\/[0-9a-f]{64}\.webp$/);
    // ADR-173・175: 名前を知る人だけが読め、中身は変わらないので長く保存させ、端は1日で手放す。
    const served = await app.inject({ url: firstPlayer.icon });
    expect(served.statusCode).toBe(200);
    expect(served.headers).toMatchObject({
      "content-type": "image/webp",
      "cache-control": "public, max-age=31536000, immutable",
      "cdn-cache-control": "public, max-age=86400",
    });
    expect(await sharp(served.rawPayload).metadata()).toMatchObject({
      format: "webp",
    });
    expect(
      (await app.inject({ url: `/api/images/${"0".repeat(64)}.webp` }))
        .statusCode,
    ).toBe(404);
    expect(secondPlayer.icon).not.toBe(firstPlayer.icon);
    expect(firstPlayer.actorId).not.toBe(secondPlayer.actorId);
    expect((await run(profiles[0]!, "icon")).player).toEqual(firstPlayer);
    const changed = await put(one.cookie, first.id, await picture("green"));
    expect((await run(profiles[0]!, "icon")).player.icon).toBe(
      changed.json().image,
    );
    const beforeBad = (await run(profiles[0]!, "icon")).player.icon;
    expect((await run(profiles[0]!, "icon", "--file", bad)).code).toBe(
      "ICON_INVALID",
    );
    expect((await web(one.cookie, first.id)).json().player.icon).toBe(
      beforeBad,
    );
    const updated = await run(profiles[0]!, "icon", "--file", red);
    expect(updated).toMatchObject({
      state: "ready",
      result: { hasIcon: true },
    });
    expect(updated.result).not.toHaveProperty("image");
    const updatedIcon = (await run(profiles[0]!, "icon")).player.icon;
    expect(updatedIcon).not.toBe(beforeBad);
    expect((await web(one.cookie, first.id)).json().player.icon).toBe(
      updatedIcon,
    );
    expect((await web(two.cookie, second.id)).json().player.icon).toBe(
      secondPlayer.icon,
    );
    expect((await run(profiles[0]!, "icon", "--clear")).result).toEqual({
      hasIcon: false,
    });
    expect((await web(one.cookie, first.id)).json().player.icon).toBeNull();
    const profile = JSON.parse(await readFile(profiles[0]!, "utf8")),
      headers = {
        authorization: `Bearer ${profile.secret}`,
        "x-gestaloka-request": "1",
        ...cliVersionHeader,
      };
    for (const id of [b.entry, second.id]) {
      expect(
        (
          await app.inject({
            url: `/api/worlds/${world}/players/${id}`,
            headers,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "PUT",
            url: `/api/worlds/${world}/players/${id}/icon`,
            headers,
            payload: { image: null },
          })
        ).statusCode,
      ).toBe(403);
    }
    expect(
      (
        await app.inject({
          url: `/api/worlds/${randomUUID()}/players`,
          headers,
        })
      ).statusCode,
    ).toBe(403);
    const scoped = await app.inject({
      url: `/api/worlds/${world}/players`,
      headers,
    });
    expect(scoped.json().items.map((p: { id: string }) => p.id)).toEqual([
      first.id,
    ]);
    const extra = pathJoin(directory, "existing.json"),
      connection = await run(
        extra,
        "connect",
        "--server",
        base,
        "--world",
        world,
      );
    expect(
      (
        await fixture.approve(
          one.cookie,
          connection.userCode,
          `actor:${b.actor}`,
        )
      ).statusCode,
    ).toBe(302);
    const existing = await run(extra, "status");
    expect(existing.state).toBe("ready");
    expect(existing.welcome).toBeUndefined();
    expect((await run(extra, "icon")).player.id).toBe(b.entry);
    const legacy = await run(extra, "icon", "--file", blue);
    expect(legacy.result).toEqual({ hasIcon: true });
    expect((await web(one.cookie, b.entry)).json().player.icon).toBe(
      (await run(extra, "icon")).player.icon,
    );
    expect((await web(one.cookie, first.id)).json().player.icon).toBeNull();
    const saved = JSON.parse(await readFile(profiles[0]!, "utf8"));
    expect(saved.joinIconRequestId).toBeUndefined();
    await access.devices.revoke(one.id, first.id);
    expect((await run(profiles[0]!, "icon")).code).toBe("PLAYER_DEVICE_DENIED");
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/worlds/${world}/players/${first.id}/icon`,
          headers,
          payload: { image: null },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await isolated.databases.postgres.query(
          "SELECT id FROM world_join WHERE id=ANY($1)",
          [[first.id, second.id]],
        )
      ).rowCount,
    ).toBe(2);
  } finally {
    vi.unstubAllEnvs();
    await fixture.close();
  }
}, 120000);
