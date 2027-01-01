import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { beforeAll, expect, test } from "vitest";
import type { Change, PlaySelection } from "@gestaloka/contracts";
import { createApp } from "../../apps/api/src/app.js";
import {
  directPlaces,
  linkRoute,
} from "../../packages/server/src/world/locations.js";
import {
  experienceUnread,
  setupBotPlayFixture,
} from "../support/bot-play-fixture.js";
import { playerCli } from "../support/player-cli.js";
import { registration } from "../support/storage-registration-fixture.js";

const botPlay = setupBotPlayFixture();
const { isolated, experienceReads } = botPlay;
let access: typeof botPlay.access, auth: typeof botPlay.auth;
beforeAll(() => {
  ({ access, auth } = botPlay);
});

type Registration = Awaited<ReturnType<typeof registration>>;
// 手持ちの品を増やし、実演を最初のページに残したまま一覧を2ページにする。隣の広間への道も付ける。
async function secondPage({ f, room, hall }: Registration) {
  const change: Change = { nodes: [], edges: [], revisions: [], endEdges: [] };
  const items = Array.from(
    { length: 52 },
    () => "ffffffff-ffff-4fff-8" + randomUUID().slice(20),
  );
  for (const [i, id] of items.entries()) {
    change.nodes.push({
      id,
      kind: "existence",
      text: `燭台の部品${i}`,
      count: 1,
    });
    change.edges.push({
      id: randomUUID(),
      kind: "has",
      source: f.actors[0]!,
      target: id,
      period: { from: 0 },
    });
  }
  // BOOKは、整理した記録が50件を超えるとページを分ける。
  await isolated.databases.postgres.query(
    "INSERT INTO player_evidence(world_id,actor_id,record_id,notes) SELECT $1,$2,id,$4 FROM unnest($3::uuid[]) id",
    [f.world, f.actors[0], items, { tags: ["燭台"] }],
  );
  linkRoute(
    change,
    randomUUID(),
    0,
    [
      { id: room, text: "架空の小部屋" },
      { id: hall, text: "架空の礼拝堂" },
    ],
    "短い廊下",
  );
  await f.store.commit(
    await f.store.claim(f.graph, randomUUID()),
    f.store.context(f.graph),
    { commitId: randomUUID(), at: 0, changes: change },
  );
}

test("実演を読めない間は、対応版には印を付けてほかの候補を返し、印のない要求には取得エラーを返す（ADR-246）", async () => {
  const r = await registration(botPlay);
  const reads = experienceReads(r.f);
  const person = r.f.people[0]!;
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  try {
    const call = async (
      route: "book" | "session/choices",
      query: Record<string, string> = {},
      payload?: object,
    ) => {
      const response = await app.inject({
        method: payload ? "POST" : "GET",
        url: `/api/worlds/${r.f.world}/${route}`,
        query,
        headers: { cookie: person.cookie, "x-gestaloka-request": "1" },
        ...(payload && { payload }),
      });
      return { status: response.statusCode, body: response.json() };
    };
    const [demo] = r.demos as [string];
    const picked = r.request([demo, r.placeState]);
    const ids = (page: { items: { id: string }[] }) =>
      page.items.map(({ id }) => id);
    const partial = { experiences: "partial" };

    // 読める間は、合図の有無で一覧は変わらず、印も付かない。
    const whole = await call("book");
    expect(whole).toEqual(await call("book", partial));
    expect(whole.body).not.toHaveProperty("experienceState");
    expect(ids(whole.body)).toEqual(expect.arrayContaining(r.demos));
    const quote = await call("session/choices", {}, picked);
    expect(quote).toEqual(await call("session/choices", partial, picked));
    expect(quote.body).toMatchObject({ ready: true });
    expect(quote.body).not.toHaveProperty("experienceState");

    reads.stop();
    for (const old of [
      await call("book"),
      await call("book", { query: "燭台" }),
      await call("session/choices", {}, r.request([])),
      await call("session/choices", {}, picked),
    ])
      expect(old).toMatchObject({
        status: 503,
        body: { code: "EXPERIENCE_UNAVAILABLE" },
      });
    const part = await call("book", partial);
    expect(part.body.experienceState).toBe("unavailable");
    expect(ids(part.body)).toEqual(
      ids(whole.body).filter((id) => !r.demos.includes(id)),
    );
    // 選んだ実演を黙って外さず、読めるまで申請へ進ませない。ほかの根拠は使える。
    const waiting = await call("session/choices", partial, picked);
    expect(waiting).toMatchObject({
      status: 200,
      body: { ready: false, experienceState: "unavailable" },
    });
    expect(waiting.body.summary).toContain("選択はそのまま");
    expect(waiting.body).not.toHaveProperty("revision");
    expect(JSON.stringify(waiting.body)).not.toContain(demo);
    const others = r.request([r.placeState]);
    expect(await call("session/choices", partial, others)).toMatchObject({
      status: 200,
      body: { ready: true, experienceState: "unavailable" },
    });
    // 実演を起点にした検索は、起点がないとは言わない。
    expect(await call("book", { ...partial, relatedTo: demo })).toMatchObject({
      status: 503,
      body: { code: "EXPERIENCE_UNAVAILABLE" },
    });

    // 直近の実演を照合できた後に、関連する実演の検索だけが失敗したら、照合できた分は残す。
    reads.stop("relevantExperiences");
    const found = await call("book", { ...partial, query: "燭台" });
    expect(found.body.experienceState).toBe("unavailable");
    expect(ids(found.body)).toEqual(expect.arrayContaining(r.demos));

    // 直近の申請の履歴だけを読めないか遅れても、技能・品を待たせない。
    for (const read of ["history", "slow"] as const) {
      reads.stop(read);
      const started = Date.now();
      expect(await call("book", partial)).toEqual(part);
      expect(Date.now() - started).toBeLessThan(4500);
      expect(await call("book")).toMatchObject({
        status: 503,
        body: { code: "EXPERIENCE_UNAVAILABLE" },
      });
      expect(await call("session/choices", partial, picked)).toMatchObject({
        body: { ready: false, experienceState: "unavailable" },
      });
    }
    // skip と、実演を選ばない申請は、履歴を読みに行かない。
    const read = reads.histories();
    const skip = await call("book", { experiences: "skip" });
    expect(skip).toEqual(part);
    const plain = await call(
      "session/choices",
      { experiences: "skip" },
      others,
    );
    expect(plain.body).toMatchObject({ ready: true });
    r.dice.mockClear();
    expect(
      await access.botCommand(r.user, r.f.world, {
        ...others,
        command: "choose",
        revision: plain.body.revision,
      }),
    ).toMatchObject({ spentSp: 1, outcome: { success: true } });
    expect(reads.histories()).toBe(read);

    // 読めるようになっても、skip は印を付ける。
    reads.restore();
    expect((await call("book", { experiences: "skip" })).body).toHaveProperty(
      "experienceState",
    );
    const again = await call("book", partial);
    expect(again.body).not.toHaveProperty("experienceState");
    expect(ids(again.body)).toEqual(expect.arrayContaining(r.demos));
  } finally {
    await app.close();
  }
}, 60000);

test("印のない要求には、一覧の途中のページと移動の見積もりでも取得エラーを返す（ADR-246）", async () => {
  const r = await registration(botPlay);
  await secondPage(r);
  const reads = experienceReads(r.f);
  const book = (
    query: Parameters<typeof access.book>[2],
    scope?: "partial" | "skip",
  ) => access.book(r.user, r.f.world, { ...query, experiences: scope });
  const first = await book({});
  expect(first.items.map(({ id }) => id)).toEqual(
    expect.arrayContaining(r.demos),
  );
  const next = { after: first.next! };
  const rest = await book(next);
  expect(rest.items.length).toBeGreaterThan(0);
  expect(rest).not.toHaveProperty("next");
  const search = { ...r.request([]), research: { query: "燭台" } };
  const choices = (input: PlaySelection, scope?: "partial") =>
    access.botChoices(r.user, r.f.world, input, undefined, {
      experiences: scope,
    });
  const { nextEvidence } = await choices(search);
  const more = {
    ...search,
    research: { ...search.research, after: nextEvidence },
  };
  const travel = {
    requestId: randomUUID(),
    template: "travel" as const,
    picks: { destination: r.hall },
    evidence: [],
  };

  reads.stop();
  for (const old of [
    () => book(next),
    () => choices(more),
    () => choices(travel),
  ])
    await expect(old()).rejects.toMatchObject(experienceUnread);
  // 対応版は、同じページと移動先を使える。
  const mark = { experienceState: "unavailable" };
  for (const scope of ["partial", "skip"] as const)
    expect(await book(next, scope)).toEqual({ ...rest, ...mark });
  expect(await choices(more, "partial")).toMatchObject(mark);
  const { revision, ...quote } = await choices(travel, "partial");
  expect(quote).toMatchObject({ ready: true, ...mark });
  expect(
    await access.botCommand(r.user, r.f.world, {
      ...travel,
      command: "choose",
      revision: revision!,
    }),
  ).toMatchObject({ state: "accepted" });
  expect(
    await directPlaces(r.f.store.context(r.f.graph), r.f.actors[0]!),
  ).toEqual([r.hall]);
}, 60000);

test("CLIは、前のページで取得できなかった実演を、絞り込みと選択を変えず先頭から読み直せる（ADR-246）", async () => {
  const r = await registration(botPlay);
  await secondPage(r);
  const reads = experienceReads(r.f);
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  const cli = await playerCli(app);
  const run = (...args: string[]) =>
    cli.run(join(cli.directory, "demo.json"), ...args, "--full-ids");
  try {
    const { userCode } = await run(
      "connect",
      "--server",
      cli.base,
      "--world",
      r.f.world,
    );
    await cli.approve(
      r.f.people[0]!.cookie,
      userCode,
      `actor:${r.f.actors[0]}`,
    );
    const [demo, other] = r.demos as [string, string];
    const picks = [
      ...["play", "--template", "craft"],
      ...["product=grant", "slots=5"].flatMap((pick) => ["--pick", pick]),
    ];
    const search = [...picks, "--evidence", demo, "--query", "燭台"];
    const ids = (shown: { evidence: { id: string }[] }) =>
      shown.evidence.map((e) => e.id);
    const again = "--after を付けずに先頭から読み直してください";
    const guide = "--after を外して先頭から読み直してください";

    // 先頭で取得できず、続きを読むときには回復している。
    reads.stop();
    const first = await run(...search);
    expect(first).toMatchObject({
      experienceState: "unavailable",
      experienceMessage: expect.stringContaining(again),
      nextEvidence: expect.any(String),
      selectedEvidence: [demo],
      ready: false,
    });
    expect(first.guide).not.toContain(guide);
    reads.restore();
    const page = await run(...search, "--after", first.nextEvidence);
    // 続きだけでは前のページの状態は分からないので、取得できなかったとは断定しない。
    expect(page).not.toHaveProperty("experienceState");
    expect(page).not.toHaveProperty("experienceMessage");
    expect(page.guide).toContain(guide);
    expect(page).toMatchObject({ ready: true, selectedEvidence: [demo] });
    expect(ids(page)).toContain(demo);
    expect(ids(page)).not.toContain(other);
    const whole = await run(...search);
    expect(ids(whole)).toEqual(expect.arrayContaining(r.demos));
    expect(whole).toMatchObject({ ready: true, selectedEvidence: [demo] });
    expect(whole).not.toHaveProperty("experienceMessage");
    expect(whole.guide).not.toContain(guide);

    // 実演以外に絞った一覧は欠けたと示さず、選んだ実演だけを読み直せる。
    reads.stop();
    const items = [...picks, "--kind", "item", "--query", "燭台"];
    const complete = "--kind で絞った一覧に欠けはありません";
    const lost = "選んだ実演を確かめられませんでした";
    const plain = await run(...items);
    expect(plain.experienceMessage).toContain(complete);
    expect(plain.experienceMessage).not.toContain(lost);
    expect(plain.ready).toBe(true);
    const waiting = await run(...items, "--evidence", demo);
    expect(waiting.experienceMessage).toContain(complete);
    expect(waiting.experienceMessage).toContain(lost);
    expect(waiting).toMatchObject({ ready: false, selectedEvidence: [demo] });
    expect(ids(waiting)).toEqual(ids(plain));
    reads.restore();
    const ready = await run(...items, "--evidence", demo);
    expect(ready).toMatchObject({ ready: true, selectedEvidence: [demo] });
    expect(ids(ready).toSorted()).toEqual([...ids(plain), demo].toSorted());
  } finally {
    await cli.close();
    await app.close();
  }
}, 90000);
