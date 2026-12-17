import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { playerCli } from "../support/player-cli.js";

test("CLIは法則を初回に1件照会し、読み直すまでは改訂前の確認値で申請する", async () => {
  const app = Fastify();
  const cli = await playerCli(app);
  try {
    const profile = join(cli.directory, "profile.json");
    const file = join(cli.directory, "observe.json");
    const worldId = randomUUID(),
      targetId = randomUUID(),
      lawId = randomUUID(),
      updated = randomUUID();
    await writeFile(
      profile,
      JSON.stringify({
        server: cli.base,
        worldId,
        deviceId: randomUUID(),
        secret: "local",
      }),
    );
    const queries: unknown[] = [],
      sent: unknown[] = [];
    let revision = lawId;
    app.get("/api/worlds/:id/reports", async (request) => {
      queries.push(request.query);
      const law = {
        name: "透かし",
        scope: "observe",
        condition: "光に透かす",
        outcome: "模様を読む",
        adjustment: 1,
        maxOutput: 1,
      };
      return {
        date: "2026-12-16",
        dailyLimit: 10,
        turnsPerReport: 3,
        maxCharacters: 1200,
        version: 1,
        turns: 0,
        sent: 0,
        allowance: 1,
        available: 1,
        laws: { items: [{ lawId, revision, law }], next: null },
      };
    });
    app.post("/api/worlds/:id/session", async (request) => {
      sent.push(request.body);
      return { state: "accepted" };
    });
    const run = (...args: string[]) => cli.run(profile, ...args);
    await run(
      "observe",
      "--target",
      targetId,
      "--text",
      "光に透かす",
      "--law-id",
      lawId,
    );
    revision = updated;
    await writeFile(
      file,
      JSON.stringify({
        command: "observe",
        text: "光に透かす",
        targetId,
        dependencies: [],
        lawId,
      }),
    );
    await run("play", "--file", file);
    const page = await run("report", "--laws");
    await run("play", "--file", file, "--law-id", page.laws.items[0].lawId);
    expect(queries).toEqual([{ laws: "1", lawId }, { laws: "1" }]);
    expect(sent).toMatchObject(
      [lawId, lawId, updated].map((lawRevision) => ({ lawId, lawRevision })),
    );
  } finally {
    await cli.close();
    await app.close();
  }
});

test("製作テンプレートと技能・個数増加の申請で、材料・元技能・補助を選び、同じ要求で再送する", async () => {
  const app = Fastify();
  const cli = await playerCli(app);
  try {
    const profile = join(cli.directory, "profile.json");
    const worldId = randomUUID(),
      deviceId = randomUUID(),
      actorId = randomUUID(),
      id = randomUUID();
    const run = (...args: string[]) => cli.run(profile, ...args);
    const { help } = await run("play", "--template");
    for (const option of [
      "craft",
      "craft-leaves",
      "craft-fumble",
      "learn",
      "increase-count",
      "--aid-used",
      "--aid-success",
      "--consume-skill",
      "--material",
      "--intent",
      "--method",
      "--leaves",
      "--fumble",
      "--when-condition",
      "--stages",
    ])
      expect(help).toContain(option);
    await writeFile(
      profile,
      JSON.stringify({ server: cli.base, worldId, deviceId, secret: "local" }),
    );
    let checks = 0;
    const sent: unknown[] = [];
    app.get("/api/player-device", async () => {
      checks++;
      return {
        id: deviceId,
        worldId,
        actorId,
        state: "ready",
        presetId: null,
        presetVersion: null,
        joinId: null,
      };
    });
    app.post<{ Body: { command: string } }>(
      "/api/worlds/:id/session",
      async ({ body, query }) => {
        if (body.command === "search") return { material: { id } };
        sent.push({ body, query });
        return { state: "accepted" };
      },
    );
    const short = (await run("search", "--kind", "self")).result.material.id;
    const method = "すき枠で紙をすく",
      text = `${short} の水を使い、${method}`,
      label = "手すき紙",
      basis = "薄い紙";
    const play = (name: string, ...args: string[]) =>
      run(
        "play",
        "--template",
        name,
        "--material",
        short,
        "--text",
        text,
        "--label",
        label,
        "--basis",
        basis,
        ...args,
      );
    expect(await play("craft", "--method", method, "--quote")).toEqual({
      expectedSp: 1,
    });
    expect((await play("craft-leaves")).message).toContain("--leaves");
    expect((await play("craft", "--file", "action.json")).state).toBe("error");
    expect((await play("craft", "--intent", "other")).message).toContain(
      "--intent",
    );
    expect((await play("learn", "--intent", "supply")).message).toContain(
      "--intent",
    );
    expect(checks).toBe(0);
    expect(sent).toHaveLength(0);
    const operation = { type: "create", holder: actorId, label, basis };
    const request = (plan: object) => ({
      command: "apply",
      requestId: expect.any(String),
      expectedSp: 1,
      dependencies: [],
      references: { [short]: id },
      action: {
        type: "generate",
        plans: [
          { text, materials: [{ id, leaves: null }], operation, ...plan },
        ],
      },
    });
    await play("craft");
    await play(
      "craft-leaves",
      "--intent",
      "craft",
      "--method",
      method,
      "--leaves",
      "空の桶",
      "--material-count",
      "2",
      "--count",
      "3",
    );
    const last = await play(
      "craft-fumble",
      "--intent",
      "craft",
      "--method",
      method,
      "--leaves",
      "空の桶",
      "--fumble",
      "手が冷える",
      "--minutes",
      "5",
      "--release",
      "温める",
      "--expected-sp",
      "1",
    );
    expect(sent).toEqual([
      { body: request({}), query: {} },
      {
        body: request({
          intent: "craft",
          method,
          materials: [{ id, count: 2, leaves: "空の桶" }],
          operation: { ...operation, count: 3 },
        }),
        query: {},
      },
      {
        body: request({
          intent: "craft",
          method,
          materials: [{ id, leaves: "空の桶" }],
          fumble: { text: "手が冷える", minutes: 5, release: "温める" },
        }),
        query: { expectedSp: "1" },
      },
    ]);
    expect(await run("recover")).toEqual(last);
    expect(sent[3]).toEqual(sent[2]);
    const used = randomUUID(),
      other = randomUUID(),
      compass = randomUUID(),
      state = "方位を示す光が消えた";
    const learn = (...args: string[]) =>
      run(
        "play",
        "--template",
        "learn",
        "--text",
        "星と潮の読み方を統合する",
        "--skill",
        "夜の航路を選べる",
        "--basis",
        "星と潮を見て航路を決めた",
        "--consume-skill",
        short,
        "--consume-skill",
        other,
        "--aid-used",
        used,
        ...args,
      );
    expect(await learn("--quote")).toEqual({ expectedSp: 1 });
    await learn("--aid-success", `${compass}=${state}`);
    const plan = {
      text: "星と潮の読み方を統合する",
      aids: [
        { id: used, when: "used" },
        { id: compass, when: "success", text: state },
      ],
      operation: {
        type: "learn",
        person: actorId,
        text: "夜の航路を選べる",
        basis: "星と潮を見て航路を決めた",
        consumeSkillIds: [id, other],
      },
    };
    expect(sent[4]).toMatchObject({
      body: { expectedSp: 1, action: { type: "generate", plans: [plan] } },
    });
    await run("recover");
    expect(sent[5]).toEqual(sent[4]);
    await run(
      "play",
      "--template",
      "increase-count",
      "--id",
      short,
      "--count",
      "8",
      "--text",
      "追加分の紙をすく",
      "--aid-used",
      `${other}=${state}`,
    );
    expect(sent[6]).toMatchObject({
      body: {
        expectedSp: 1,
        action: {
          type: "increase-count",
          itemId: id,
          count: 8,
          text: "追加分の紙をすく",
          aids: [{ id: other, when: "used", text: state }],
        },
      },
    });
    const file = join(cli.directory, "plans.json");
    await writeFile(
      file,
      JSON.stringify({
        command: "apply",
        action: {
          type: "generate",
          plans: [
            { ...plan, operation: [operation, plan.operation] },
            { text, operation, intent: "craft" },
          ],
        },
      }),
    );
    expect(await run("play", "--file", file, "--quote")).toEqual({
      expectedSp: 2,
    });
    expect(
      (await run("play", "--file", file, "--intent", "craft")).message,
    ).toContain("--intent");
    expect(checks).toBe(4);
    const treat = (...args: string[]) =>
      run(
        "play",
        "--template",
        "treat",
        "--text",
        "傷口を洗って布を当てる",
        "--target",
        other,
        "--state-id",
        used,
        "--performed",
        "傷口に布を当てた",
        ...args,
      );
    await treat(
      "--description",
      "指に布を巻いている",
      "--minutes",
      "30",
      "--release",
      "布を外す",
      "--restrict",
      "move",
    );
    expect(sent[7]).toMatchObject({
      body: {
        expectedSp: 1,
        action: {
          type: "state",
          targetId: other,
          performed: "傷口に布を当てた",
          effects: [
            {
              targetId: other,
              endStateIds: [used],
              states: [
                {
                  text: "指に布を巻いている",
                  minutes: 30,
                  release: "布を外す",
                  commandRestrictions: ["move"],
                },
              ],
            },
          ],
        },
      },
    });
    await treat();
    expect(sent[8]).toMatchObject({
      body: { action: { effects: [{ states: [], endStateIds: [used] }] } },
    });
    await run(
      "play",
      "--template",
      "end",
      "--text",
      "包帯を外す",
      "--state-id",
      short,
    );
    expect(sent[9]).toMatchObject({
      body: {
        action: {
          type: "state",
          operation: "end",
          targetId: actorId,
          endStateIds: [id],
        },
      },
    });
    await run(
      "play",
      "--template",
      "oppose",
      "--target",
      other,
      "--text",
      "通路をふさぐ",
      "--description",
      "足を止める",
      "--failed",
      "横を通られた",
    );
    expect(sent[10]).toMatchObject({
      body: {
        action: {
          type: "oppose",
          targetId: other,
          failed: "横を通られた",
          effects: [{ targetId: other, states: [{ text: "足を止める" }] }],
        },
      },
    });
    await run(
      "play",
      "--template",
      "attach",
      "--id",
      short,
      "--carry-slots",
      "3",
    );
    expect(sent[11]).toMatchObject({
      body: {
        expectedSp: 0,
        action: { type: "attach", itemId: id, carrySlots: 3 },
      },
    });
    const effect = [
      "--restore",
      `${short}=2`,
      "--buff",
      "体が温まっている",
      "--turns",
      "3",
      "--use-leaves",
      "空の瓶",
    ];
    const use = {
      satisfies: [id],
      restore: { [id]: 2 },
      buff: { text: "体が温まっている", turns: 3 },
      leaves: "空の瓶",
    };
    await run(
      "play",
      "--template",
      "consume",
      "--id",
      other,
      "--on-self",
      "--text",
      "湯を飲む",
      ...effect,
    );
    expect(sent[12]).toMatchObject({
      body: {
        expectedSp: 0,
        action: {
          type: "direct",
          operations: [{ type: "consume", id: other, onSelf: true, use }],
        },
      },
    });
    await play(
      "craft-leaves",
      "--leaves",
      "空の桶",
      "--purpose",
      "medium",
      ...effect,
    );
    expect(sent[13]).toMatchObject({
      body: {
        action: {
          plans: [
            {
              materials: [{ id, leaves: "空の桶", purpose: "medium" }],
              operation: { use },
            },
          ],
        },
      },
    });
    await play("craft", "--summons", "イワナ", "--purpose", "source");
    expect(sent[14]).toMatchObject({
      body: {
        action: {
          plans: [
            {
              materials: [{ id, purpose: "source" }],
              operation: { summons: "イワナ" },
            },
          ],
        },
      },
    });
    await play("craft", "--carry-slots", "2", "--purpose", "payment");
    expect(sent[15]).toMatchObject({
      body: {
        action: {
          plans: [
            {
              materials: [{ id, purpose: "payment" }],
              operation: { carrySlots: 2 },
            },
          ],
        },
      },
    });
    const mixed = [
      "--material-count",
      "2",
      "--purpose",
      "medium",
      "--leaves",
      "空の桶",
      "--material",
      other,
      "--material",
      compass,
      "--purpose",
      "source",
    ];
    expect(await play("craft-leaves", ...mixed, "--quote")).toEqual({
      expectedSp: 1,
    });
    const made = await play("craft-leaves", ...mixed);
    expect(sent.at(-1)).toEqual({
      body: request({
        materials: [
          { id, count: 2, purpose: "medium", leaves: "空の桶" },
          { id: other, leaves: null },
          { id: compass, purpose: "source" },
        ],
      }),
      query: {},
    });
    expect(await run("recover")).toEqual(made);
    expect(sent.at(-1)).toEqual(sent.at(-2));
    const before = sent.length;
    expect(
      (await run("play", "--file", file, "--material", other)).message,
    ).toContain("materials");
    expect(
      (await play("craft", "--material-count", "2", "--material-count", "1"))
        .state,
    ).toBe("error");
    expect(
      (
        await play(
          "craft-leaves",
          "--leaves",
          "桶",
          "--purpose",
          "source",
          "--material",
          other,
        )
      ).state,
    ).toBe("error");
    expect(
      (
        await run(
          "play",
          "--template",
          "craft",
          "--text",
          text,
          "--label",
          label,
          "--basis",
          basis,
          "--purpose",
          "medium",
          "--material",
          short,
          "--material",
          other,
        )
      ).state,
    ).toBe("error");
    expect(sent).toHaveLength(before);
    const when = "本人が作業場に着いたら";
    const atPlace = (place: string) => ({
      eq: ["$actor.directPlaceId", place],
    });
    expect((await learn("--when", when)).message).toContain("--when-condition");
    await learn(
      "--aid-success",
      `${compass}=${state}`,
      "--when",
      when,
      "--when-condition",
      JSON.stringify(atPlace(short)),
    );
    expect(sent.at(-1)).toMatchObject({
      body: { action: { when, whenCondition: atPlace(id), plans: [plan] } },
    });
    const stages = [
      {
        outcome: { kind: "item", text: "紙の束" },
        needs: [{ by: "action", label: "紙をすく", count: 2 }],
      },
      { outcome: { kind: "item", text: "帳面" }, waitMinutes: 60 },
    ];
    await writeFile(file, JSON.stringify(stages));
    await run(
      "play",
      "--template",
      "craft",
      "--text",
      "紙をすいて帳面を綴じる",
      "--label",
      "帳面",
      "--basis",
      "揃えた紙を綴じる",
      "--stages",
      file,
    );
    expect(sent.at(-1)).toMatchObject({
      body: {
        expectedSp: 1,
        action: {
          growth: true,
          stages,
          plans: [
            { operation: { type: "create", holder: actorId, label: "帳面" } },
          ],
        },
      },
    });
    const sand = [
      "play",
      "--template",
      "craft",
      "--text",
      "浜の砂を一握り取る",
      "--label",
      "砂",
      "--basis",
      "浜の砂",
    ];
    expect((await run(...sand, "--quote")).message).toContain("--material");
    await run(...sand, "--intent", "supply");
    expect(sent.at(-1)).toMatchObject({
      body: {
        expectedSp: 1,
        action: { plans: [{ intent: "supply", operation: { label: "砂" } }] },
      },
    });
  } finally {
    await cli.close();
    await app.close();
  }
});

test("複数のNPCの初期品と、昇格時の人物像・技能の根拠を送れる", async () => {
  const app = Fastify();
  const cli = await playerCli(app);
  try {
    const profile = join(cli.directory, "profile.json"),
      file = join(cli.directory, "proposal.json"),
      source = randomUUID();
    await writeFile(
      profile,
      JSON.stringify({
        server: cli.base,
        worldId: randomUUID(),
        deviceId: randomUUID(),
        secret: "local",
      }),
    );
    const sent: unknown[] = [];
    app.post("/api/worlds/:id/session", async ({ body }) => {
      sent.push(body);
      return { state: "accepted" };
    });
    const run = (...args: string[]) => cli.run(profile, ...args);
    const items = [
      { label: "銀貨", count: 5 },
      { label: "干し網", count: 1 },
    ];
    const description = "干し網を細い糸で繕う商人。銀貨を5枚持つ。";
    const say = (...options: string[]) =>
      run(
        "say",
        "--text",
        "市に商人たちが着いた",
        "--npc",
        "商人",
        "--npc-items",
        JSON.stringify(items),
        ...options,
      );
    expect((await say()).state).toBe("error");
    await say(
      "--npc-profile",
      description,
      "--npc",
      "売り子",
      "--npc-profile",
      "手ぶらの売り子",
      "--npc",
      "案内人",
    );
    const proposal = {
      additions: [{ text: "自分を「うち」と呼ぶ。", basis: "うちに任せて" }],
      skills: [
        {
          text: "細い糸で干し網の破れを繕える。",
          basis: "干し網を細い糸で繕う",
        },
      ],
    };
    await writeFile(file, JSON.stringify(proposal));
    await run(
      "promote-npc",
      "--source",
      source,
      "--index",
      "0",
      "--text",
      "市の商人",
      "--file",
      file,
    );
    expect(sent).toMatchObject([
      {
        command: "say",
        instantNpcs: [
          { name: "商人", description, items },
          { name: "売り子", description: "手ぶらの売り子" },
          "案内人",
        ],
      },
      {
        command: "promote-npc",
        sourceRequestId: source,
        npcIndex: 0,
        description: "市の商人",
        profile: proposal,
      },
    ]);
  } finally {
    await cli.close();
    await app.close();
  }
});

test("説明式の候補と固定表の召喚対象・試み・ファンブルを申請できる", async () => {
  const app = Fastify();
  const cli = await playerCli(app);
  try {
    const profile = join(cli.directory, "profile.json"),
      file = join(cli.directory, "prizes.json"),
      targetId = randomUUID();
    await writeFile(
      profile,
      JSON.stringify({
        server: cli.base,
        worldId: randomUUID(),
        deviceId: randomUUID(),
        secret: "local",
      }),
    );
    const sent: unknown[] = [];
    app.post("/api/worlds/:id/session", async ({ body }) => {
      sent.push(body);
      return { state: "accepted" };
    });
    const description = "森の生き物か、足跡を調べる技能を授ける",
      result = { kind: "item", label: "ヤモリの召喚石", summons: "ヤモリ" },
      candidates = [result, { kind: "skill", text: "足跡の深さを比べる" }];
    await writeFile(file, JSON.stringify(candidates));
    await cli.run(
      profile,
      "draw-configure",
      "--target",
      targetId,
      "--description",
      description,
      "--file",
      file,
    );
    const entry = {
      command: "draw-table-put",
      targetId,
      revision: 2,
      result,
      attempt: "岩の隙間から石を取り出す",
      fumble: { text: "指がしびれる", minutes: 5, release: "手を温める" },
    };
    await writeFile(file, JSON.stringify(entry));
    await cli.run(profile, "play", "--file", file);
    expect(sent).toMatchObject([
      { command: "draw-configure", targetId, description, candidates },
      entry,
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
    const mark = randomUUID();
    const observation = {
      targetId: randomUUID(),
      observerId: deviceId,
      text: "一度きりの印を使い、巻紙を開いて読む",
      finding: "紙の端は湿っている",
      contents: "渡し船は日暮れまで運航する。",
      aids: [{ id: mark, when: "used" }],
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
      if (body.command === "observe") {
        if ("query" in body) {
          expect(body.query).toEqual({ kind: "seek" });
          return { found: [], spentSp: 0 };
        }
        expect(body).toMatchObject({ ...observation, dependencies: [] });
        return { state: "accepted", spentSp: 0 };
      }
      if (body.action?.type === "observe") {
        expect(body.action).toEqual({ type: "observe", ...observation });
        return { state: "accepted", spentSp: 0 };
      }
      expect(body.dependencies).toEqual(dependencies);
      expect(body).not.toHaveProperty("dependencyRequestId");
      applied++;
      return { state: "accepted" };
    });
    const run = (...args: string[]) => cli.run(profile, ...args);
    expect(
      (
        await run(
          "observe",
          "--target",
          observation.targetId,
          "--observer",
          deviceId,
          "--text",
          observation.text,
          "--finding",
          observation.finding,
          "--contents",
          observation.contents,
          "--aid-used",
          mark,
        )
      ).result,
    ).toMatchObject({ state: "accepted", spentSp: 0 });
    expect((await run("observe", "--kind", "seek")).result).toMatchObject({
      found: [],
      spentSp: 0,
    });
    await writeFile(
      actionFile,
      JSON.stringify({
        command: "apply",
        action: { type: "observe", ...observation },
        expectedSp: 0,
        dependencies: [],
      }),
    );
    expect((await run("play", "--file", actionFile)).result).toEqual({
      state: "accepted",
      spentSp: 0,
    });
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
    const fromId = randomUUID(),
      toId = randomUUID(),
      placeId = randomUUID();
    const entries = [{ payload: { placeId, entries: [{ result }] } }];
    app.get("/api/player-device", async () => device);
    app.get("/api/worlds/:id/session", async () => ({ ...criteria, entries }));
    app.post("/api/worlds/:id/session", async ({ body }) => {
      expect(body).toMatchObject({
        command: "explore",
        fromId,
        toId,
        geography: {
          route: "石段を上る",
          description: "鐘が一つ下がっている",
          exit: "橋を渡って通りへ出る",
          partOf: true,
          series: "港町",
          links: [{ targetId: placeId, text: "裏階段から中庭へ下りる" }],
        },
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
    const status = await cli.run(profile, "status");
    const action = await cli.run(
      profile,
      "explore",
      "--from",
      fromId,
      "--label",
      "鐘楼",
      "--text",
      "通路の先を調べる",
      "--route",
      "石段を上る",
      "--description",
      "鐘が一つ下がっている",
      "--part-of",
      "--series",
      "港町",
      "--to",
      toId,
      "--exit",
      "橋を渡って通りへ出る",
      "--link",
      `${status.entries[0].payload.placeId}=裏階段から中庭へ下りる`,
      "--expected-sp",
      "1",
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
