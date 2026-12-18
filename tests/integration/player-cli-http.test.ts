import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { playerCli } from "../support/player-cli.js";

test("候補と根拠を選び、版・資料量・予定SPを確認してから同じ要求を送る", async () => {
  const app = Fastify();
  const cli = await playerCli(app);
  try {
    const profile = join(cli.directory, "profile.json");
    const worldId = randomUUID(),
      item = randomUUID(),
      skill = randomUUID(),
      law = randomUUID();
    await writeFile(
      profile,
      JSON.stringify({
        server: cli.base,
        worldId,
        deviceId: randomUUID(),
        secret: "local",
      }),
    );
    const run = (...args: string[]) => cli.run(profile, ...args);
    const choices: unknown[] = [],
      sent: unknown[] = [];
    const offer = {
      fields: [
        {
          slot: "material",
          label: "材料",
          optional: false,
          options: [{ id: item, label: "紙" }],
        },
      ],
      evidence: [
        { id: skill, label: "折り方" },
        { id: law, label: "技法" },
      ],
      ready: false,
      usedBytes: 100,
      limitBytes: 100,
      materialBytes: 20,
      materialLimitBytes: 20,
      expectedSp: 1,
      revision: "first",
    };
    app.post("/api/worlds/:id/session/choices", async ({ body }) => {
      choices.push(body);
      return offer;
    });
    app.post("/api/worlds/:id/session", async ({ body, query }) => {
      sent.push({ body, query });
      return { state: "accepted" };
    });
    const craft = ["play", "--template", "craft"];
    expect((await run("play", "--template")).help).toContain("--pick");
    const initial = await run(...craft);
    expect(initial).toMatchObject({
      ready: false,
      remainingBytes: 0,
      remainingMaterialBytes: 0,
      guide: expect.stringContaining("--submit"),
    });
    const material = initial.fields[0].options[0].id;
    expect(material).toMatch(/^@/);
    const picks = [
      ...craft,
      "--pick",
      "method=process",
      "--pick",
      "material=" + material,
      "--evidence",
      initial.evidence[0].id,
      "--evidence",
      initial.evidence[1].id,
    ];
    expect((await run(...picks, "--quote")).expectedSp).toBe(1);
    expect(choices.at(-1)).toMatchObject({
      template: "craft",
      picks: { method: "process", material: item },
      evidence: [skill, law],
      terms: true,
    });
    expect(await run(...picks, "--submit")).toMatchObject({
      code: "SELECTION_REQUIRED",
    });
    offer.ready = true;
    expect(await run(...picks, "--submit", "--expected-sp", "0")).toMatchObject(
      { code: "SP_QUOTE_CHANGED" },
    );
    for (const limit of ["usedBytes", "materialBytes"] as const) {
      offer[limit]++;
      expect(await run(...picks, "--submit")).toMatchObject({
        code: "JUDGMENT_MATERIAL_LIMIT",
        [limit === "usedBytes" ? "remainingBytes" : "remainingMaterialBytes"]:
          -1,
        fields: initial.fields,
        evidence: initial.evidence,
        [limit]: offer[limit],
      });
      offer[limit]--;
    }
    expect(sent).toEqual([]);
    offer.revision = "new";
    const action = await run(...picks, "--submit", "--expected-sp", "1");
    expect(action.result.state).toBe("accepted");
    const body = {
      ...(choices.at(-1) as object),
      command: "choose",
      revision: "new",
    };
    expect(sent).toEqual([{ body, query: { expectedSp: "1" } }]);
    const before = choices.length;
    expect(await run("recover", "--request", action.requestId)).toEqual(action);
    expect(sent[1]).toEqual(sent[0]);
    expect(choices).toHaveLength(before);
    await run(
      ...craft,
      "--pick",
      "product=compose",
      "--pick",
      "title=" + material,
      "--pick",
      "property=縫い目に A=B と記す",
      "--quote",
    );
    expect(choices.at(-1)).toMatchObject({
      picks: {
        product: "compose",
        title: material,
        property: "縫い目に A=B と記す",
      },
    });
    const file = join(cli.directory, "legacy.json");
    await writeFile(
      file,
      JSON.stringify({
        command: "apply",
        action: {
          type: "state",
          targetId: item,
          text: "束ねる",
          description: "束になった",
        },
        expectedSp: 1,
        dependencies: [],
      }),
    );
    expect((await run("play", "--file", file)).message).toContain(
      "--template state",
    );
    expect((await run(...craft, "--text", "材料を使う")).state).toBe("error");
    expect(
      (await run(...craft, "--pick", "method=a", "--pick", "method=b")).state,
    ).toBe("error");
    expect(sent).toHaveLength(2);
  } finally {
    await cli.close();
    await app.close();
  }
});

test("補足を検索・整理しても選択と行動の送信を分け、改訂拒否はそのまま表示する", async () => {
  const app = Fastify(),
    cli = await playerCli(app);
  try {
    const profile = join(cli.directory, "profile.json");
    await writeFile(
      profile,
      JSON.stringify({
        server: cli.base,
        worldId: randomUUID(),
        deviceId: randomUUID(),
        secret: "local",
      }),
    );
    const item = randomUUID(),
      next = randomUUID(),
      sourceVersion = "version-1";
    const row = {
      label: "板",
      id: item,
      kind: "item",
      sourceVersion,
      reason: "手持ち",
      cost: { usedBytes: 45, materialBytes: 30 },
      summarizableText: "白く塗った板が一枚ある。",
    };
    const queries: unknown[] = [],
      edits: unknown[] = [],
      commands: unknown[] = [];
    app.post("/api/worlds/:id/session/choices", async ({ body }) => {
      queries.push(body);
      return {
        fields: [],
        evidence: [row],
        nextEvidence: next,
        ready: true,
        revision: "rev",
        expectedSp: 0,
        usedBytes: 100,
        limitBytes: 400,
        materialBytes: 90,
        materialLimitBytes: 200,
      };
    });
    app.post("/api/worlds/:id/session/evidence", async ({ body }, reply) => {
      edits.push(body);
      if ((body as { summary?: string }).summary)
        return reply.status(409).send({
          code: "EVIDENCE_MEANING_CHANGED",
          message: "原文の条件を変えられません",
        });
      return row;
    });
    app.post("/api/worlds/:id/session", async ({ body }) => {
      commands.push(body);
      return { state: "accepted" };
    });
    const run = (...args: string[]) =>
      cli.run(profile, "play", "--template", "observe", ...args);
    const page = await run(
      "--query",
      "板",
      "--kind",
      "item",
      "--tag",
      "加工",
      "--category",
      "材料",
      "--bookmarked",
    );
    expect(queries.at(-1)).toMatchObject({
      research: {
        query: "板",
        kind: "item",
        category: "材料",
        tag: "加工",
        bookmarked: true,
      },
    });
    const short = page.evidence[0].id;
    expect(page.nextEvidence).toMatch(/^@/);
    expect(page.evidence[0]).toMatchObject({
      sourceVersion,
      reason: "手持ち",
      cost: row.cost,
      summarizableText: row.summarizableText,
    });
    const choose = ["--pick", "target=" + short, "--evidence", short];
    const following = await run(
      ...choose,
      "--related",
      short,
      "--after",
      page.nextEvidence,
    );
    expect(following).toMatchObject({
      selectedEvidence: [short],
      remainingBytes: 300,
      remainingMaterialBytes: 110,
      research: { relatedTo: short, after: page.nextEvidence },
    });
    expect(queries.at(-1)).toMatchObject({
      picks: { target: item },
      evidence: [item],
      research: { relatedTo: item, after: next },
    });
    const edit = ["--edit-evidence", short, "--source-version", sourceVersion];
    expect((await run(...edit, "--bookmark", "--submit")).state).toBe("error");
    expect(edits).toEqual([]);
    await run(
      ...edit,
      "--set-tags",
      "加工、白",
      "--set-category",
      "材料",
      "--bookmark",
    );
    expect(edits.at(-1)).toEqual({
      requestId: expect.any(String),
      id: item,
      sourceVersion,
      tags: ["加工", "白"],
      category: "材料",
      bookmarked: true,
    });
    await run(...edit, "--set-tags", "", "--set-category", "", "--unbookmark");
    expect(edits.at(-1)).toMatchObject({
      tags: [],
      category: null,
      bookmarked: false,
    });
    const denied = await run(...edit, "--revise-definition", "赤い板");
    expect(denied).toMatchObject({
      code: "EVIDENCE_MEANING_CHANGED",
      message: "原文の条件を変えられません",
    });
    expect(edits.at(-1)).toEqual({
      requestId: expect.any(String),
      id: item,
      sourceVersion,
      summary: "赤い板",
    });
    expect(commands).toEqual([]);
    await run(...choose, "--tag", "加工", "--submit");
    expect(queries.at(-1)).toMatchObject({ research: { tag: "加工" } });
    expect(commands).toEqual([
      {
        command: "choose",
        template: "observe",
        picks: { target: item },
        evidence: [item],
        revision: "rev",
        requestId: expect.any(String),
      },
    ]);
  } finally {
    await cli.close();
    await app.close();
  }
});

test("簡潔な終了・検索応答でも確定履歴と本人の依存版を失わない", async () => {
  const app = Fastify();
  const cli = await playerCli(app);
  try {
    const profile = join(cli.directory, "profile.json");
    const actionFile = join(cli.directory, "action.json");
    const worldId = randomUUID(),
      deviceId = randomUUID(),
      sceneId = randomUUID();
    let actorId = randomUUID();
    const dependencies = [{ key: "node:" + actorId, version: 7 }];
    await writeFile(
      profile,
      JSON.stringify({ server: cli.base, worldId, deviceId, secret: "local" }),
    );
    app.get("/api/player-device", async () => ({
      id: deviceId,
      worldId,
      actorId,
      state: "ready",
      presetId: null,
      presetVersion: null,
      joinId: null,
    }));
    const archive = {
      entries: [{ id: 1, payload: "出来事" }],
      legacy: ["記録"],
    };
    let applied = 0;
    app.post<{
      Body: {
        command: string;
        dependencies?: unknown;
        action?: { type: string };
      };
    }>("/api/worlds/:id/session", async ({ body }) => {
      if (body.command === "finish")
        return {
          sceneId,
          result: archive,
          action: { message: "終了" },
          unreadNotices: 1,
        };
      if (body.command === "search")
        return { material: { label: "観察" }, dependencies };
      expect(body.dependencies).toEqual(dependencies);
      expect(body).not.toHaveProperty("dependencyRequestId");
      applied++;
      return { state: "accepted" };
    });
    const run = (...args: string[]) => cli.run(profile, ...args);
    expect((await run("finish")).result.result).toEqual(archive);
    const finish = await run("finish", "--view", "compact");
    expect(finish).toMatchObject({
      state: "finished",
      result: { result: {}, action: { message: "終了" }, unreadNotices: 1 },
    });
    expect(finish.result.result).toEqual({});
    expect(
      (await run("search", "--kind", "self")).result.dependencies,
    ).toHaveLength(1);
    const search = await run("search", "--kind", "self", "--view", "compact");
    expect(search.result).toEqual({
      material: { label: "観察" },
      dependencyRequestId: search.requestId,
    });
    await writeFile(
      actionFile,
      JSON.stringify({
        command: "apply",
        expectedSp: 0,
        action: { type: "summon", itemId: randomUUID() },
        dependencyRequestId: search.requestId,
      }),
    );
    expect((await run("play", "--file", actionFile)).result.state).toBe(
      "accepted",
    );
    actorId = randomUUID();
    expect(await run("play", "--file", actionFile)).toMatchObject({
      state: "error",
    });
    expect(applied).toBe(1);
    // 申請の形式エラーは、合う種別の欄だけを場所つきで示す。
    await writeFile(
      actionFile,
      JSON.stringify({
        command: "apply",
        expectedSp: 0,
        action: {
          type: "direct",
          text: "品を置く",
          operations: [
            { type: "move", item: actorId, from: actorId, to: sceneId },
          ],
        },
      }),
    );
    const invalid = await run("play", "--file", actionFile);
    expect(invalid).toMatchObject({ state: "error", code: "CLI_ERROR" });
    expect(JSON.parse(invalid.message)).toEqual([
      expect.objectContaining({ path: ["operations", 0, "basis"] }),
    ]);
    expect(applied).toBe(1);
  } finally {
    await cli.close();
    await app.close();
  }
});

test("通常statusで受け取った本人の履歴を、接続先を照会せずに読み直す", async () => {
  const app = Fastify();
  const cli = await playerCli(app);
  try {
    const profile = join(cli.directory, "profile.json");
    const worldId = randomUUID();
    const deviceId = randomUUID();
    const actorId = randomUUID();
    const firstScene = randomUUID();
    const secondScene = randomUUID();
    const connection = { server: cli.base, worldId, deviceId, secret: "local" };
    const device = {
      id: deviceId,
      worldId,
      actorId,
      joinId: null,
      presetId: null,
      presetVersion: null,
      state: "ready",
    };
    await writeFile(profile, JSON.stringify(connection));
    const entries = Array.from({ length: 22 }, (_, index) => ({
      id: String(index + 1),
      payload: { text: `観察 ${index + 1}` },
    }));
    const nextEntry = { id: "23", payload: { text: "次の場面" } };
    let sceneId = firstScene;
    let deviceReads = 0;
    const reads: string[] = [];
    app.get("/api/player-device", async () => {
      ++deviceReads;
      return device;
    });
    app.get<{ Querystring: { after: string } }>(
      "/api/worlds/:id/session",
      async ({ query: { after } }) => {
        reads.push(after);
        const received = (
          sceneId === firstScene ? entries : [nextEntry]
        ).filter(({ id }) => Number(id) > Number(after));
        return {
          viewerId: device.actorId,
          sceneId,
          entries: received,
          nextCursor: received.at(-1)?.id ?? after,
        };
      },
    );
    const run = (...args: string[]) => cli.run(profile, ...args, "--full-ids");
    expect(await run("status")).toEqual({
      state: "ready",
      device,
      viewerId: actorId,
      sceneId: firstScene,
      entries,
      nextCursor: "22",
    });
    const cached = (...args: string[]) =>
      run("status", "--view", "cached", ...args);
    expect(await cached()).toEqual({
      state: "cached",
      sceneId: firstScene,
      entries: entries.slice(2),
      previous: "3",
    });
    expect(await cached("--before", "3")).toEqual({
      state: "cached",
      sceneId: firstScene,
      entries: entries.slice(0, 2),
    });
    expect(await cached("--after", "0")).toEqual({
      state: "cached",
      sceneId: firstScene,
      entries: entries.slice(0, 20),
      next: "20",
    });
    expect(reads).toEqual(["0"]);
    expect(deviceReads).toBe(1);

    expect((await run("status")).entries).toEqual([]);
    expect((await cached("--after", "20")).entries).toEqual(entries.slice(20));
    sceneId = secondScene;
    expect((await run("status")).entries).toEqual([nextEntry]);
    expect(await cached()).toEqual({
      state: "cached",
      sceneId: secondScene,
      entries: [nextEntry],
    });
    expect(
      (await cached("--scene", firstScene, "--after", "20")).entries,
    ).toEqual(entries.slice(20));
    for (const scope of [
      { deviceId: randomUUID() },
      { worldId: randomUUID() },
    ]) {
      await writeFile(profile, JSON.stringify({ ...connection, ...scope }));
      expect((await cached("--scene", firstScene)).entries).toEqual([]);
    }
    await writeFile(profile, JSON.stringify(connection));
    device.actorId = randomUUID();
    expect((await run("status")).entries).toEqual([]);
    expect((await cached("--scene", firstScene)).entries).toEqual([]);
    expect(reads).toEqual(["0", "22", "22", "23"]);
    expect(deviceReads).toBe(4);
  } finally {
    await cli.close();
    await app.close();
  }
});

test("セッションのCLI応答では世界の判定基準を省き、各判定の理由を返す", async () => {
  const app = Fastify();
  const cli = await playerCli(app);
  try {
    const profile = join(cli.directory, "profile.json");
    const worldId = randomUUID();
    const deviceId = randomUUID();
    const sceneId = randomUUID();
    const device = {
      id: deviceId,
      worldId,
      actorId: randomUUID(),
      joinId: null,
      presetId: null,
      presetVersion: null,
      state: "ready",
    };
    await writeFile(
      profile,
      JSON.stringify({ server: cli.base, worldId, deviceId, secret: "local" }),
    );
    const criteria = {
      creationCriteria: "物品作成の基準の本文",
      skillCriteria: "技能の基準の本文",
      exploreCriteria: "探索の基準の本文",
      fumbleCriteria: "ファンブルの基準の本文",
    };
    const result = {
      diceReasons: ["持っていた道具が有利に働きました"],
      learningReasons: ["繰り返した稽古が有利に働きました"],
      thresholdReasons: ["足場が安定しているため成功上限を上げました"],
    };
    const placeId = randomUUID();
    const entries = [{ payload: { placeId, entries: [{ result }] } }];
    app.get("/api/player-device", async () => device);
    app.get("/api/worlds/:id/session", async () => ({ ...criteria, entries }));
    let selected: unknown;
    app.post("/api/worlds/:id/session/choices", async ({ body }) => {
      selected = body;
      return {
        ready: true,
        fields: [],
        evidence: [],
        revision: "observed",
        expectedSp: 0,
        usedBytes: 10,
        limitBytes: 40,
        materialBytes: 6,
        materialLimitBytes: 20,
      };
    });
    app.post("/api/worlds/:id/session", async ({ body }) => {
      expect(body).toEqual({
        ...(selected as object),
        command: "choose",
        revision: "observed",
      });
      return { ...criteria, ...result };
    });
    for (const args of [
      ["status"],
      ["status", "--after", "0"],
      ["status", "--scene", sceneId],
      ["result", "--scene", sceneId],
    ]) {
      expect(await cli.run(profile, ...args, "--full-ids")).toEqual({
        state: "ready",
        device,
        entries,
      });
    }
    const action = await cli.run(profile, "observe", "--kind", "seek");
    const requestId = expect.any(String);
    expect(selected).toEqual({
      template: "direct",
      requestId,
      picks: {},
      evidence: [],
      direct: {
        command: "observe",
        requestId,
        query: { kind: "seek" },
        dependencies: [],
      },
    });
    expect((selected as { requestId: string }).requestId).toEqual(
      (selected as { direct: { requestId: string } }).direct.requestId,
    );
    expect(action).toEqual({ requestId: expect.any(String), result });
    expect(await cli.run(profile, "recover")).toEqual(action);
  } finally {
    await cli.close();
    await app.close();
  }
});

test("長い履歴と定型の応答を短くしても次の操作に必要な情報を読める", async () => {
  const app = Fastify();
  const cli = await playerCli(app);
  try {
    const profile = join(cli.directory, "profile.json");
    const worldId = randomUUID(),
      deviceId = randomUUID(),
      actorId = randomUUID();
    const sceneId = randomUUID(),
      storyId = randomUUID(),
      questId = randomUUID();
    const longText = "石段の下に古い水路が続いている。".repeat(100);
    const at = "2026-01-01T00:00:00Z";
    const world = "/api/worlds/:id";
    await writeFile(
      profile,
      JSON.stringify({ server: cli.base, worldId, deviceId, secret: "local" }),
    );
    let ready = false,
      sessionReads = 0;
    app.get("/api/player-device", async () => ({
      id: deviceId,
      worldId,
      actorId: ready ? actorId : null,
      joinId: null,
      presetId: null,
      presetVersion: null,
      state: ready ? "ready" : "authorized",
      character: longText,
    }));
    app.post("/api/player-devices", async () => ({
      id: deviceId,
      userCode: "試験",
      verificationPath: "/auth/player?code=test",
    }));
    const entries = Array.from({ length: 73 }, (_, id) => ({
      id: id + 1,
      payload: { text: longText.slice(0, 660) },
    }));
    app.get(`${world}/session`, async () => {
      sessionReads++;
      return { entries, legacy: [], result: { entries, legacy: [] } };
    });
    app.post(`${world}/reports`, async () => ({ sent: 1, available: 0 }));
    const viewerBodies: unknown[] = [];
    app.post(`${world}/viewers`, async (request) => {
      viewerBodies.push(request.body);
      return { viewers: [] };
    });
    app.get(`${world}/npc-promotions`, async () => ({
      items: [
        {
          id: sceneId,
          label: "水路番",
          state: "approved",
          npcId: actorId,
          description: longText,
          sourceText: longText,
          autoReview: null,
          decidedBy: deviceId,
        },
      ],
      next: sceneId,
    }));
    const view = {
      quest: {
        id: questId,
        phase: "build",
        template: { name: "石橋", instructions: longText },
        plan: { description: longText },
        buildingId: null,
      },
      requirements: [{ label: "石材", count: 3, provided: 2 }],
      next: "provide",
    };
    app.post<{ Body: { command: string } }>(
      `${world}/session`,
      async ({ body }, reply) => {
        if (body.command === "blueprint-list")
          return { quests: [view], next: null };
        if (body.command === "blueprint-show") return view;
        return reply.code(409).send({
          code: "VOICE_RESTRICTED",
          message: `声が出ません。原因の状態 @12345678「${longText}」。`,
          blockingStates: [
            { stateId: questId, shortId: "@12345678", text: longText },
          ],
        });
      },
    );
    const episode = { number: 2, title: "石橋", publishedAt: at };
    const story = {
      id: storyId,
      worldId,
      worldTitle: "試験の村",
      title: "水路の記録",
      author: "旅人",
      mine: false,
    };
    app.get("/api/stories/:id", async () => ({
      story,
      episodes: [episode],
      episode: { ...episode, body: longText },
      hasNextEpisode: false,
      nextEpisode: null,
      next: null,
    }));
    const waiting = {
      state: "standby",
      active: true,
      connected: true,
      viewerId: actorId,
      actionable: false,
      wakeKey: null,
    };
    const waitingForReturn = {
      actorId,
      name: "旅人",
      deadline: at,
      remainingSeconds: 600,
      message: "旅人の復帰を待っています",
    };
    app.post(`${world}/waiting`, async () => waiting);
    app.get(`${world}/waiting/events`, async (_request, reply) =>
      reply.type("text/event-stream").send(
        [
          {
            ...waiting,
            progress: {
              cursor: "1",
              actorId,
              updates: [],
              message: waitingForReturn.message,
              waitingForReturn,
            },
          },
          { ...waiting, state: "inactive", active: false },
        ]
          .map((frame) => `event: waiting\ndata: ${JSON.stringify(frame)}\n\n`)
          .join(""),
      ),
    );

    const run = (...args: string[]) => cli.run(profile, ...args, "--full-ids");
    const connected = await run(
      "connect",
      "--server",
      cli.base,
      "--world",
      worldId,
    );
    expect(connected).toMatchObject({
      id: deviceId,
      userCode: "試験",
      verificationUrl: `${cli.base}/auth/player?code=test`,
      device: { character: longText },
    });
    expect(connected.device).not.toHaveProperty("id");
    expect(connected).not.toHaveProperty("requestId");
    expect(await run("recover")).toEqual(connected);
    ready = true;
    const completed = await run("result", "--scene", sceneId);
    expect(completed.entries).toEqual(entries);
    expect(completed).not.toHaveProperty("result");
    expect(completed.device).not.toHaveProperty("character");
    expect(JSON.stringify(completed).length).toBeLessThan(50_000 + 3_000);
    expect(await run("report", "--text", "水路の報告")).toMatchObject({
      state: "report",
      result: { sent: 1, available: 0 },
    });
    expect(
      await run("viewers", "--target", questId, "--to", "self"),
    ).toMatchObject({ state: "ready", result: { viewers: [] } });
    // 技能の並びと種類も同じ操作で送る。
    await run("viewers", "--order", `${actorId},${questId}`);
    await run("viewers", "--target", questId, "--group", "");
    const requestId = expect.any(String);
    expect(viewerBodies).toEqual([
      { requestId, targetId: questId, viewers: [] },
      { requestId, order: [actorId, questId] },
      { requestId, targetId: questId, group: "" },
    ]);
    expect(sessionReads).toBe(1);
    expect(await run("promotions")).toEqual({
      state: "promotions",
      items: [
        { id: sceneId, label: "水路番", state: "approved", npcId: actorId },
      ],
      next: sceneId,
    });

    const play = async (input: Record<string, unknown>) => {
      const path = join(cli.directory, "play.json");
      await writeFile(path, JSON.stringify(input));
      return run("play", "--file", path);
    };
    expect((await play({ command: "blueprint-list" })).result.quests).toEqual([
      {
        quest: { id: questId, name: "石橋", phase: "build", buildingId: null },
        next: "provide",
      },
    ]);
    expect(
      (await play({ command: "blueprint-show", questId })).result.requirements,
    ).toEqual(view.requirements);
    const index = await run(
      "stories",
      "read",
      "--story",
      storyId,
      "--after",
      "1",
    );
    expect(index).toMatchObject({
      story,
      episodes: [{ number: 2, title: "石橋" }],
    });
    expect(index).not.toHaveProperty("episode");
    expect(
      (await run("stories", "read", "--story", storyId, "--episode", "2"))
        .episode.body,
    ).toBe(longText);
    const error = await cli.run(profile, "say", "--text", "こんにちは");
    expect(error).toMatchObject({
      code: "VOICE_RESTRICTED",
      message: "声が出ません。",
      blockingStates: [
        { stateId: expect.stringMatching(/^@/), text: longText },
      ],
    });
    const [waitingFrame] = await cli.lines(profile, "listen", "--resume");
    expect(waitingFrame.progress.waitingForReturn).toMatchObject({
      message: waitingForReturn.message,
      remainingSeconds: 600,
    });
    expect(waitingFrame.progress).not.toHaveProperty("message");
  } finally {
    await cli.close();
    await app.close();
  }
});

test("検索のHTML応答ではHTTPの情報を表示し、JSONエラーではAPIのエラーを表示する", async () => {
  const app = Fastify();
  const cli = await playerCli(app);
  try {
    const profile = join(cli.directory, "profile.json");
    await writeFile(
      profile,
      JSON.stringify({
        server: cli.base,
        worldId: randomUUID(),
        deviceId: randomUUID(),
        secret: "local-test",
      }),
    );
    app.post<{ Body: { query: { kind: string } } }>(
      "/api/worlds/:id/session",
      async (request, reply) => {
        const html = "<!DOCTYPE html><title>Proxy error</title>";
        if (request.body.query.kind === "self")
          return reply
            .code(502)
            .type("text/html")
            .header("cf-ray", "example-NRT")
            .send(html);
        if (request.body.query.kind === "surroundings")
          return reply.code(503).type("text/html").send(html);
        return reply.code(403).send({
          code: "LOGIN_REQUIRED",
          message: "ログインしてください",
        });
      },
    );
    const failure = { state: "error", requestId: expect.any(String) };
    expect(await cli.run(profile, "search", "--kind", "self")).toEqual({
      ...failure,
      code: "HTTP_ERROR",
      message:
        "サーバーの応答をJSONとして読み取れませんでした（HTTP 502、Content-Type text/html、cf-ray example-NRT）",
    });
    expect(await cli.run(profile, "search", "--kind", "surroundings")).toEqual({
      ...failure,
      code: "HTTP_ERROR",
      message:
        "サーバーの応答をJSONとして読み取れませんでした（HTTP 503、Content-Type text/html）",
    });
    expect(await cli.run(profile, "search", "--kind", "history")).toEqual({
      ...failure,
      code: "LOGIN_REQUIRED",
      message: "ログインしてください",
    });
  } finally {
    await cli.close();
    await app.close();
  }
});

test("品の説明は、持ち主・文面のない品・持っていない品を出力で区別できる", async () => {
  const app = Fastify();
  const cli = await playerCli(app);
  try {
    const profile = join(cli.directory, "profile.json");
    const worldId = randomUUID(),
      deviceId = randomUUID(),
      itemId = randomUUID();
    await writeFile(
      profile,
      JSON.stringify({ server: cli.base, worldId, deviceId, secret: "local" }),
    );
    app.get("/api/player-device", async () => ({
      id: deviceId,
      worldId,
      actorId: randomUUID(),
      state: "ready",
      presetId: null,
      presetVersion: null,
      joinId: null,
    }));
    const stored = { id: itemId, kind: "existence", text: "決まり書き" };
    // CLIは出力のIDを短縮形にする。
    const node = { ...stored, id: expect.stringMatching(/^@/u) };
    app.post("/api/worlds/:id/session", async () => ({
      material: { node: stored },
      dependencies: [],
    }));
    const empty = { origin: null, states: [], inherited: [], next: null };
    let answer: { status: number; body: object };
    app.get("/api/worlds/:id/inventory/description", async (_request, reply) =>
      reply.code(answer.status).send(answer.body),
    );
    const search = async (status: number, body: object, ...view: string[]) => {
      answer = { status, body };
      return (
        await cli.run(
          profile,
          "search",
          "--kind",
          "subject",
          "--target",
          itemId,
          ...view,
        )
      ).result.material;
    };
    const held = { ...empty, origin: "決まり五つ。" };
    expect(await search(200, held)).toEqual({ node, description: held });
    const revised = { ...held, definition: "決まり五つ" };
    expect(await search(200, revised)).toEqual({ node, description: revised });
    expect(await search(200, empty)).toEqual({ node, description: empty });
    const refused = {
      code: "ITEM_NOT_HELD",
      message: "手持ちの品を指定してください",
    };
    for (const view of [[], ["--view", "compact"]]) {
      const material = await search(404, refused, ...view);
      expect(material).toEqual({
        node,
        descriptionUnavailable: {
          code: "ITEM_NOT_HELD",
          message: expect.stringMatching(
            /持っておらず.*場所へ行く.*渡してもらう.*memo/u,
          ),
        },
      });
    }
    expect(
      await search(403, { code: "PLAYER_DEVICE_SCOPE", message: "範囲外" }),
    ).toEqual({ node });
  } finally {
    await cli.close();
  }
});
