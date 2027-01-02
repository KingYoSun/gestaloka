import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { isReadOnlyOperation, type Operation } from "@gestaloka/contracts";
import type { McpPrincipal } from "@gestaloka/server/mcp";
import type { z } from "zod";
import { createApp } from "../../apps/api/src/app.js";
import { setupBotPlayFixture } from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
type Command = z.infer<typeof Operation>;
const scope = "reportTrades.read";

// 1番が売り手、0番が買い手、2番は離れた場所の買い手、3番は売買に加わらない人。
async function trades() {
  const { access, auth, isolated } = botPlay;
  const f = await botPlay.fixture(4),
    db = isolated.databases.postgres;
  const [buyer, seller, away] = f.actors as [string, string, string];
  // 人物を製品の参加と同じ形にする。
  const joined = randomUUID();
  await db.query(
    "INSERT INTO world_operation(id,run_id,commit_id,request,system_prompt,state) VALUES($1,$1,$1,'{}','','complete')",
    [joined],
  );
  await db.query(
    `INSERT INTO world_join(id,subject_id,construction_id,operation_id,state,actor_id,at)
     SELECT id,subject_id,construction_id,$2,'ready',actor_id,0 FROM world_access WHERE construction_id=$1 AND role='player'`,
    [f.world, joined],
  );
  const create = (holder: string, label: string, count?: number) => ({
    type: "create",
    holder,
    label,
    ...(count && { count }),
    basis: "初期設定",
  });
  // 払った束が後から動くと反映先を確かめられないので、公開交換の代価は別の品にする。
  const seed = await f.apply([
    create(seller, "棚"),
    create(seller, "布", 20),
    create(buyer, "青石", 40),
    create(buyer, "赤石", 5),
    create(away, "青石", 40),
  ]);
  const shelf = seed.changes.nodes.find(({ text }) => text === "棚")!.id,
    stones = seed.changes.nodes.find(({ text }) => text === "赤石")!.id;
  const stock = await f.apply([
    { type: "locate", subjectId: shelf, text: "広場", aboutIds: [f.place] },
    create(shelf, "菓子", 20),
    { type: "grant", person: seller, storage: shelf, basis: "店" },
  ]);
  const offerId = randomUUID(),
    exchange = randomUUID();
  await f.send(1, {
    command: "offer",
    requestId: offerId,
    storageId: shelf,
    itemId: stock.changes.nodes.find(({ text }) => text === "菓子")!.id,
    count: 1,
    paymentLabel: "赤石",
    paymentCount: 1,
    text: "菓子1個を赤石1個で売ります",
  });
  expect(
    await f.send(0, {
      command: "exchange",
      requestId: exchange,
      offerId,
      paymentItemId: stones,
    }),
  ).toMatchObject({ state: "accepted" });
  await f.send(0, { command: "contact", targetId: seller });
  const admin = async (command: Command, mcp?: McpPrincipal, id?: string) =>
    auth.operations.execute(f.admin.id, id ?? randomUUID(), command, {
      players: access.players,
      ...(mcp && { mcp }),
    });
  await admin({
    operation: "npcs.put",
    worldId: f.world,
    actorId: seller,
    controller: "bot",
    userId: f.people[1]!.id,
    reason: "試験用の担当",
  });
  const offer = async (buyerId: string) => {
    await botPlay.giveTurn(f, 1);
    return (
      await f.send(1, {
        command: "offer-exchange",
        buyerId,
        itemLabel: "布",
        count: 2,
        paymentLabel: "青石",
        paymentCount: 6,
      })
    ).applicationId as string;
  };
  const receive = (i: number, applicationId: string, accept: boolean) =>
    f.send(i, { command: "receive", applicationId, accept });
  const agreed = await offer(buyer);
  await receive(0, agreed, true);
  const later = await offer(away);
  await receive(2, later, true);
  const refused = await offer(away);
  await receive(2, refused, false);
  const pending = await offer(away);

  const report = async (
    i: number,
    trade: string,
    {
      user = f.people[i]!.id,
      actor = f.actors[i]! as string | null,
      world = f.world,
      before = false,
      // 紐づけの根拠になる本文。指定しなければ、その取引の申請IDを書く。
      text = trade,
    } = {},
  ) => {
    const id = randomUUID();
    await db.query(
      `INSERT INTO player_report(id,world_id,user_id,actor_id,text,created_at)
       SELECT $1,$2,$3,$4,$5,CASE WHEN $6 THEN (SELECT received_at-interval '1 millisecond' FROM bot_request WHERE id=$7) ELSE now() END`,
      [id, world, user, actor, `秘密の申告「${text}」`, before, trade],
    );
    return id;
  };
  const grant = async (scopes: string[]) => {
    const clientId = randomUUID(),
      grantId = randomUUID(),
      granted = ["mcp.connect", ...scopes];
    await admin({
      operation: "mcp.clients.put",
      clientId,
      configuration: {
        name: "申告の照合",
        enabled: true,
        redirectUris: ["http://127.0.0.1:18981/callback"],
        scopes,
        worldIds: [f.world],
      },
      expectedVersion: 0,
      reason: "試験",
    });
    await db.query(
      "INSERT INTO mcp_grant(id,client_id,user_id,scopes,world_ids,consent_hash) VALUES($1,$2,$3,$4,$5,$6)",
      [grantId, clientId, f.admin.id, granted, [f.world], randomUUID()],
    );
    return {
      grantId,
      clientId,
      userId: f.admin.id,
      scopes: granted,
      worldIds: [f.world],
      scope: "mcp.connect",
    } satisfies McpPrincipal;
  };
  vi.spyOn(auth.operations.mcp, "hydra").mockResolvedValue({});
  const mcp = await grant([scope]);
  const read = (
    reportId: string,
    tradeId: string,
    { worldId = f.world, as = mcp, id = randomUUID() } = {},
  ) => admin({ operation: scope, worldId, reportId, tradeId }, as, id);
  // 同じ申請を、要求IDで照合した結果の売買の部分。
  const original = async (id: string) => {
    const { trade, missing } = await admin({
      operation: "playRequests.read",
      worldId: f.world,
      id,
      trade: true,
    });
    return {
      trade,
      missing: (missing as { item: string }[]).filter(({ item }) =>
        item.startsWith("trade"),
      ),
    };
  };
  const refusal = (work: Promise<unknown>) =>
    work.then(
      (value) => ({ value }),
      ({ status, code, message }) => ({ status, code, message }),
    );
  return {
    ...f,
    db,
    admin: f.admin,
    run: admin,
    grant,
    mcp,
    read,
    report,
    original,
    refusal,
    store: access.botPlay.store,
    offerId,
    exchange,
    agreed,
    later,
    refused,
    pending,
  };
}

const notFound = {
  status: 404,
  code: "REPORT_TRADE_NOT_FOUND",
  message: "この報告に紐づく取引を確認できません",
};

test("報告に紐づく取引は、当事者の報告からだけ要求IDの照合と同じ売買の結果を返し、ほかは理由を分けずに断る（#1757）", async () => {
  const t = await trades();
  const committed = { approval: "approved", settlement: "committed" },
    paid = { payment: "transferred", destination: "seller" };
  // 1〜7。公開交換の代価は、売り手の保管先に入る。
  for (const [name, i, id, expected] of [
    ["公開交換の買い手", 0, t.exchange, { settlement: "committed" }],
    ["公開交換の売り手", 1, t.exchange, { destination: "storage" }],
    ["同席で申し出て成立した側", 1, t.agreed, { ...committed, ...paid }],
    ["同席で承認して成立した側", 0, t.agreed, { ...committed, ...paid }],
    ["離れて申し出て成立した側", 1, t.later, { ...committed, ...paid }],
    ["離れて承認して成立した側", 2, t.later, { ...committed, ...paid }],
    [
      "申し出た本人の承認待ち",
      1,
      t.pending,
      { approval: "pending", settlement: "pending" },
    ],
    [
      "申し出た本人の不成立",
      1,
      t.refused,
      { approval: "declined", settlement: "not-committed" },
    ],
  ] as const) {
    const reportId = await t.report(i, id);
    const result = await t.read(reportId, id);
    expect(result, name).toEqual({
      observedAt: expect.any(String),
      completeness: "complete",
      worldId: t.world,
      reportId,
      tradeId: id,
      ...(await t.original(id)),
    });
    expect(result.trade, name).toMatchObject(expected);
  }

  // 8〜14。別の世界には、同じ取引を指す報告と、同じ人の申請がある。
  const elsewhere = randomUUID(),
    foreign = randomUUID(),
    absent = randomUUID();
  await t.db.query(
    "INSERT INTO bot_request(id,actor_id,user_id,world_id,hash,command) VALUES($1,$2,$3,$4,'fixture','exchange')",
    [foreign, t.actors[0], t.people[0]!.id, elsewhere],
  );
  const mine = await t.report(0, t.exchange),
    stranger = await t.report(3, t.exchange);
  // 同じ本人でも、本文の申請IDを省いた報告と、ほかのIDだけの報告は対象にしない。
  const written = (i: number, id: string, text: string) =>
    t.report(i, id, { text });
  const successor = { user: t.people[3]!.id };
  const denied: [string, string, string][] = [
    ["第三者", stranger, t.exchange],
    ["同席していた第三者", await t.report(3, t.agreed), t.agreed],
    [
      "別の世界の報告",
      await t.report(0, t.exchange, { world: elsewhere }),
      t.exchange,
    ],
    ["別の世界の取引", await t.report(0, foreign), foreign],
    ["ない報告", randomUUID(), t.exchange],
    ["ない取引", await t.report(0, absent), absent],
    [
      "人物のない報告",
      await t.report(0, t.exchange, { actor: null }),
      t.exchange,
    ],
    [
      "報告より後の取引",
      await t.report(0, t.exchange, { before: true }),
      t.exchange,
    ],
    [
      "買い手を後から担当した人",
      await t.report(0, t.exchange, successor),
      t.exchange,
    ],
    [
      "売り手を後から担当した人",
      await t.report(1, t.agreed, successor),
      t.agreed,
    ],
    ["相手側から見た承認待ち", await t.report(2, t.pending), t.pending],
    ["相手側から見た不成立", await t.report(2, t.refused), t.refused],
    [
      "申請IDのない本人の報告",
      await written(0, t.exchange, "菓子"),
      t.exchange,
    ],
    [
      "申請IDを途中までしか書かない本人の報告",
      await written(0, t.exchange, t.exchange.slice(0, 35)),
      t.exchange,
    ],
    [
      "別の取引のIDだけの本人の報告",
      await written(0, t.exchange, t.agreed),
      t.exchange,
    ],
    [
      "出品のIDだけの買い手の報告",
      await written(0, t.exchange, t.offerId),
      t.exchange,
    ],
    [
      "出品のIDだけの売り手の報告",
      await written(1, t.exchange, t.offerId),
      t.exchange,
    ],
  ];
  const refusals = async () => {
    for (const [name, reportId, id] of denied)
      expect(await t.refusal(t.read(reportId, id)), name).toEqual(notFound);
  };
  await refusals();
  // 大文字で書いた申請IDや、ほかのIDと並んだ申請IDも読める。
  for (const text of [
    t.exchange.toUpperCase(),
    `${t.offerId}、${t.agreed}、${t.exchange}`,
  ])
    await expect(
      t.read(await written(0, t.exchange, text), t.exchange),
    ).resolves.toHaveProperty("trade");
  // 受付時刻の記録がない申請は、本人の報告でも対象にしない。
  await t.db.query("UPDATE bot_request SET received_at=NULL WHERE id=$1", [
    t.refused,
  ]);
  expect(
    await t.refusal(t.read(await t.report(1, t.refused), t.refused)),
  ).toEqual(notFound);

  // 15。版の記録がない控えでは、成立までを示して代価は記録不足とする。
  const readReceipts = t.store.receipts.bind(t.store);
  const graph = vi.spyOn(t.store, "receipts");
  graph.mockImplementation(async (...args) =>
    (await readReceipts(...args)).map((receipt) =>
      Object.assign(receipt, { versions: undefined }),
    ),
  );
  const old = await t.read(mine, t.exchange);
  expect(old).toMatchObject({
    completeness: "partial",
    trade: { settlement: "committed", payment: "unknown" },
  });
  expect(
    new Set((old.missing as { reason: string }[]).map(({ reason }) => reason)),
  ).toEqual(new Set(["not-recorded"]));

  // 確定時刻のない控えでは、時刻なしで本人と確かめられる人だけが読める。通知のない承認した側は、明細と同じく読めない。
  await t.db.query(
    "DELETE FROM exchange_notice WHERE request_id=$1 AND actor_id=$2",
    [t.later, t.actors[2]],
  );
  const approver = await t.report(2, t.later);
  graph.mockImplementation(readReceipts);
  await expect(t.read(approver, t.later)).resolves.toMatchObject({
    trade: { settlement: "committed" },
  });
  // 記録を一時的に差し替えて確かめ、元に戻す。
  const replacing = async (
    column:
      | "bot_request.result"
      | "play_application.result"
      | "play_application.offer",
    id: string,
    change: (value: Record<string, unknown>) => unknown,
    check: () => Promise<void>,
  ) => {
    const [table, name] = column.split(".");
    const { rows } = await t.db.query(
      `SELECT ${name} AS value FROM ${table} WHERE id=$1`,
      [id],
    );
    expect(rows).toEqual([{ value: expect.any(Object) }]);
    const save = (value: unknown) =>
      t.db.query(`UPDATE ${table} SET ${name}=$2 WHERE id=$1`, [id, value]);
    await save(change(rows[0].value));
    await check();
    await save(rows[0].value);
  };
  // 成立に進んでいない承認だけでは、世界の記録を読めても読めなくても、受領した側と認めない。
  const { rows: approvals } = await t.db.query(
    "SELECT id FROM bot_request WHERE command='receive' AND actor_id=$1 AND strpos(result::text,$2)>0",
    [t.actors[2], t.later],
  );
  expect(approvals).toHaveLength(1);
  await replacing(
    "bot_request.result",
    approvals[0].id,
    () => ({
      application: { state: "waiting", applicationId: t.later },
      decision: { choice: "approve", applicationId: t.later },
    }),
    async () => {
      expect(await t.refusal(t.read(approver, t.later))).toEqual(notFound);
      graph.mockRejectedValueOnce(new Error("ServiceUnavailable"));
      expect(await t.refusal(t.read(approver, t.later))).toEqual(notFound);
    },
  );
  // 担当の設定がある人物では、受領の再送も承認の記録だけで本人と確かめる。
  await t.run({
    operation: "npcs.put",
    worldId: t.world,
    actorId: t.actors[2]!,
    controller: "bot",
    userId: t.people[2]!.id,
    reason: "試験用の担当",
  });
  const resend = () =>
    t.send(2, {
      command: "receive",
      requestId: approvals[0].id,
      applicationId: t.later,
      accept: true,
    });
  await expect(resend()).resolves.toMatchObject({ state: "accepted" });
  graph.mockImplementation(async (...args) =>
    (await readReceipts(...args)).map((receipt) =>
      Object.assign(receipt, { committedAt: undefined }),
    ),
  );
  expect(await t.refusal(t.read(approver, t.later))).toEqual(notFound);
  // 既存の受領の再送は、時刻のない控えでは今までどおり断る。
  await expect(resend()).rejects.toMatchObject({
    code: "TRADE_REQUEST_ALREADY_SETTLED",
  });
  for (const [name, i, id] of [
    ["申請した本人", 1, t.later],
    ["出品した売り手", 1, t.exchange],
    ["通知が残る承認した側", 0, t.agreed],
  ] as const)
    expect(await t.read(await t.report(i, id), id), name).toMatchObject({
      trade: { settlement: "committed", payment: "transferred" },
    });

  // 16。世界の記録を読めなければ、当事者には読取失敗を、ほかには同じ404を返す。
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  graph.mockRejectedValue(new Error("ServiceUnavailable"));
  for (const [i, id] of [
    [0, t.exchange],
    [1, t.exchange],
    [1, t.later],
    [0, t.agreed],
    [2, t.later],
  ] as const)
    expect(await t.read(await t.report(i, id), id)).toMatchObject({
      completeness: "partial",
      trade: { settlement: "unknown" },
      missing: expect.arrayContaining([
        { item: "trade.settlement", reason: "read-failed" },
      ]),
    });
  await refusals();
  graph.mockRestore();
  // 出品と合わない購入や、形の壊れた記録でも、第三者には同じ404を返す。本人の申請は読める。
  const broken = async () => {
    expect(await t.refusal(t.read(stranger, t.exchange))).toEqual(notFound);
    await expect(t.read(mine, t.exchange)).resolves.toHaveProperty("trade");
  };
  await replacing(
    "bot_request.result",
    t.exchange,
    (result) => ({ ...result, offerId: "壊れた記録" }),
    broken,
  );
  for (const change of [
    () => ({}),
    (offer: object) => ({ ...offer, itemLabel: null, paymentLabel: {} }),
  ])
    await replacing("play_application.offer", t.offerId, change, broken);
  const bystander = await t.report(3, t.later);
  for (const items of [[null], {}])
    await replacing(
      "play_application.result",
      t.later,
      (result) => ({ ...result, items }),
      async () =>
        expect(await t.refusal(t.read(bystander, t.later))).toEqual(notFound),
    );
  quiet.mockRestore();

  // 17。世界の書き込みが続いている間は、結果を決めずに変化を示す。
  const writer = await t.db.connect();
  const key = "hashtextextended($1,225)";
  try {
    await writer.query(`SELECT pg_advisory_lock(${key})`, [t.world]);
    expect(await t.read(mine, t.exchange)).toMatchObject({
      completeness: "partial",
      trade: { settlement: "unknown", basis: [] },
      missing: [{ item: "trade", reason: "changing" }],
    });
  } finally {
    await writer.query(`SELECT pg_advisory_unlock(${key})`, [t.world]);
    writer.release();
  }

  // 19・20。18は、ここまでの照会がこの操作だけの許可で読んでいる。逆向きは下で確かめる。
  expect(isReadOnlyOperation(scope)).toBe(true);
  const other = await t.grant(["playRequests.read"]);
  await expect(t.read(mine, t.exchange, { as: other })).rejects.toMatchObject({
    code: "MCP_SCOPE_DENIED",
  });
  await expect(
    t.run(
      { operation: "playRequests.read", worldId: t.world, id: t.exchange },
      t.mcp,
    ),
  ).rejects.toMatchObject({ code: "MCP_SCOPE_DENIED" });
  for (const worldId of [elsewhere, randomUUID()])
    await expect(t.read(mine, t.exchange, { worldId })).rejects.toMatchObject({
      code: "MCP_TARGET_DENIED",
    });

  // 22。応答は保存せず、再送では読み直す。応答にも記録にも、本文と品名を残さない。
  const before = await t.original(t.exchange),
    id = randomUUID();
  const first = await t.read(mine, t.exchange, { id });
  expect(JSON.stringify(first)).not.toMatch(/秘密|菓子|[青赤]石/);
  await t.db.query("DELETE FROM player_report WHERE id=$1", [mine]);
  expect(await t.refusal(t.read(mine, t.exchange, { id }))).toEqual(notFound);
  const { rows: saved } = await t.db.query(
    `SELECT r.result,r.error,array_agg(a.outcome ORDER BY a.id) AS outcomes,
       bool_or(a.details::text ~ 'committed|秘密') AS leaked
     FROM operation_request r JOIN operation_audit a ON a.request_id=r.id WHERE r.id=$1 GROUP BY r.id`,
    [id],
  );
  expect(saved).toEqual([
    {
      result: null,
      error: null,
      outcomes: ["accepted", "denied"],
      leaked: false,
    },
  ]);
  expect(await t.original(t.exchange)).toEqual(before);
}, 180000);

test("運営AIの接続から、実際のMCPの呼び出しで報告に紐づく取引だけを読み、ほかの照会は呼べない（#1757）", async () => {
  const t = await trades();
  const { access, auth } = botPlay;
  const [{ client }, { registerOperations }] = await Promise.all([
    // @ts-expect-error 運営用のNodeスクリプトには型宣言がない。
    import("../../infra/production/openclaw/index.mjs"),
    // @ts-expect-error 運営用のNodeスクリプトには型宣言がない。
    import("../../infra/production/openclaw/operations.mjs"),
  ]);
  const api = "http://127.0.0.1:18983",
    token = randomUUID(),
    exp = Date.now() + 3600_000;
  Object.assign(auth.operations.mcp, { resource: `${api}/mcp` });
  vi.spyOn(auth.operations.mcp, "hydra").mockResolvedValue({
    active: true,
    client_id: t.mcp.clientId,
    sub: t.mcp.userId,
    aud: [`${api}/mcp`],
    scope: t.mcp.scopes.join(" "),
    exp: Math.ceil(exp / 1000),
    ext: { gestaloka_grant: t.mcp.grantId },
  });
  const controlDirectory = await mkdtemp(join(tmpdir(), "report-trade-"));
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  try {
    await mkdir(join(controlDirectory, "keys"));
    await writeFile(
      join(controlDirectory, "keys", "mcp-access.json"),
      JSON.stringify({ token, exp }),
    );
    await app.listen({ host: "127.0.0.1", port: 18983 });
    type Tool = {
      execute: (
        id: string,
        input: object,
      ) => Promise<{ details: Record<string, unknown> }>;
    };
    let factory: { create: (ctx: object) => Tool } | undefined;
    registerOperations(
      {
        on() {},
        registerHttpRoute() {},
        registerTool(tool: typeof factory, { name }: { name: string }) {
          if (name === "gestaloka_operations") factory = tool;
        },
      },
      { operationsAgent: "main", worldIds: [t.world] },
      client({ api, controlDirectory }),
    );
    const tool = factory!.create({
      agentId: "main",
      assertInvocationCurrent() {},
    });
    const call = (operation: string, args: object, more: object = {}) =>
      tool.execute("call", { worldId: t.world, operation, args, ...more });
    const sold = {
      reportId: await t.report(1, t.exchange),
      tradeId: t.exchange,
    };
    expect(
      Object.keys(
        (await call(scope, {}, { schemaOnly: true })).details
          .properties as object,
      ).sort(),
    ).toEqual(["reportId", "requestId", "tradeId", "worldId"]);
    for (const more of [{}, { requestId: randomUUID() }])
      expect((await call(scope, sold, more)).details).toMatchObject({
        ...sold,
        trade: { settlement: "committed", destination: "storage" },
      });
    await expect(
      call(scope, { ...sold, tradeId: randomUUID() }),
    ).rejects.toThrow("REPORT_TRADE_NOT_FOUND");
    for (const operation of [
      "playRequests.read",
      "playActivity.read",
      "playOutcomes.read",
      "reservationPatrol.read",
      "reservationOutcomes.read",
    ])
      await expect(call(operation, { id: t.exchange })).rejects.toThrow(
        "対象外の運営操作",
      );
  } finally {
    await app.close();
    await rm(controlDirectory, { recursive: true, force: true });
  }
}, 180000);
