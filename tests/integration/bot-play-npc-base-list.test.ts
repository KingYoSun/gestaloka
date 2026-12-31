import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { beforeAll, expect, test, vi } from "vitest";
import type { Change } from "@gestaloka/contracts";
import { WorldContext } from "@gestaloka/server/world";
import {
  directPlaces,
  locationRecords,
} from "../../packages/server/src/world/locations.js";
import { createApp } from "../../apps/api/src/app.js";
import { playerCli } from "../support/player-cli.js";
import { mark, setupBotPlayFixture } from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
const {
  fixture,
  isolated,
  withOneConnection,
  setNpc,
  writeUnindexedObservations,
  registerStorage,
} = botPlay;
let access: typeof botPlay.access, auth: typeof botPlay.auth;
beforeAll(() => {
  ({ access, auth } = botPlay);
});

test("NPC専用リストは本人の登録だけを保存し、確定所在と拠点の閲覧権を再照合する", async () => {
  const f = await fixture();
  const [reader, npc, other] = f.actors as [string, string, string];
  await setNpc(f, 1, "bot");
  const room = randomUUID(),
    unseen = randomUUID(),
    setup: Change = {
      nodes: [{ id: room, kind: "existence", text: "架空の奥の部屋" }],
      edges: [
        {
          id: randomUUID(),
          kind: "see",
          source: reader,
          target: npc,
          period: { from: 0 },
        },
      ],
      revisions: [],
      endEdges: [],
    };
  const commit = async (changes: Change) => {
    const commitId = randomUUID();
    await f.store.commit(
      await f.store.claim(f.graph, commitId),
      f.store.context(f.graph),
      { commitId, at: Date.now(), changes },
    );
  };
  mark(setup, room, "広場の内側", [{ id: f.place, text: "part-of" }]);
  await commit(setup);
  await registerStorage(f, npc, f.place);
  const viewers = (id: string, text: string, readers: string[]) =>
    commit({
      nodes: [],
      edges: [],
      endEdges: [],
      revisions: [{ id, kind: "existence", text, viewers: readers }],
    });
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  const cli = await playerCli(app);
  const profile = join(cli.directory, "npc-list.json");
  const request = (
    i: number,
    endpoint = "npc-base-list",
    payload?: Record<string, unknown>,
    actorId: string = f.actors[i]!,
  ) =>
    app.inject({
      method: payload ? "POST" : "GET",
      url: `/api/worlds/${f.world}/${endpoint}?actorId=${actorId}`,
      headers: { cookie: f.people[i]!.cookie, "x-gestaloka-request": "1" },
      ...(payload ? { payload: { requestId: randomUUID(), ...payload } } : {}),
    });
  const add = (targetId: string) =>
    request(0, "npc-base-list", { action: "add", targetId });
  const list = async (i: number) => {
    const response = await request(i);
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    return response.json();
  };
  try {
    const unavailable = (await add(unseen)).json();
    expect(unavailable.code).toBe("NPC_BASE_LIST_UNAVAILABLE");
    expect((await add(npc)).json()).toEqual(unavailable);
    expect((await add(other)).json()).toEqual(unavailable);

    await viewers(f.place, "広場", [reader]);
    expect((await add(npc)).json()).toEqual({ targetId: npc, state: "added" });
    expect((await add(npc)).json()).toEqual({ targetId: npc, state: "added" });
    expect(await list(0)).toEqual({
      items: [
        {
          targetId: npc,
          name: "人物1",
          location: {
            place: "広場",
            checkedAt: expect.any(String),
            atBase: true,
          },
        },
      ],
      next: null,
    });
    const entry = await cli.run(
      profile,
      "connect",
      "--server",
      cli.base,
      "--world",
      f.world,
    );
    expect(
      (
        await cli.approve(
          f.people[0]!.cookie,
          entry.userCode,
          `actor:${reader}`,
        )
      ).statusCode,
    ).toBe(302);
    expect(
      await cli.run(profile, "npc-list", "add", "--target", npc, "--full-ids"),
    ).toMatchObject({ result: { targetId: npc, state: "added" } });
    expect(
      await cli.run(profile, "npc-list", "list", "--full-ids"),
    ).toMatchObject({
      state: "npc-list",
      items: [{ targetId: npc, location: { atBase: true } }],
    });
    expect(await list(2)).toEqual({ items: [], next: null });
    expect(
      (await request(2, "npc-base-list", undefined, reader)).statusCode,
    ).toBe(404);
    expect(
      (await request(2, "npc-base-list", { action: "remove", targetId: npc }))
        .statusCode,
    ).toBe(200);
    await isolated.databases.postgres.query(
      "INSERT INTO world_access(subject_id,construction_id,role,actor_id) VALUES($1,$2,'player',$3)",
      [f.people[2]!.id, f.world, reader],
    );
    const assignedList = await request(2, "npc-base-list", undefined, reader);
    expect(assignedList.statusCode).toBe(200);
    expect(assignedList.json()).toEqual({ items: [], next: null });
    expect(
      (
        await request(
          2,
          "npc-base-list",
          { action: "remove", targetId: npc },
          reader,
        )
      ).statusCode,
    ).toBe(200);
    expect((await list(0)).items).toHaveLength(1);

    await f.move(1, room, Date.now());
    expect((await list(0)).items[0].location).toEqual({
      place: "架空の奥の部屋",
      checkedAt: expect.any(String),
    });
    await viewers(f.place, "広場", []);
    expect((await list(0)).items[0].location).toEqual({
      place: "架空の奥の部屋",
      checkedAt: expect.any(String),
    });
    await viewers(room, "架空の奥の部屋", []);
    expect((await list(0)).items[0]).toEqual({
      targetId: npc,
      name: "人物1",
      location: null,
      message: "確認できません",
    });
    const active = await locationRecords(f.store.context(f.graph), npc);
    await commit({
      nodes: [],
      edges: [],
      revisions: [],
      endEdges: active.map(({ id }) => id),
    });
    await viewers(room, "架空の奥の部屋", [reader]);
    expect((await list(0)).items[0]).toMatchObject({
      location: null,
      message: "確認できません",
    });
    await viewers(npc, "人物1", []);
    expect((await list(0)).items[0]).toEqual({
      targetId: npc,
      name: null,
      location: null,
      message: "確認できません",
    });
    expect(
      await cli.run(
        profile,
        "npc-list",
        "remove",
        "--target",
        npc,
        "--full-ids",
      ),
    ).toMatchObject({ result: { targetId: npc, state: "removed" } });
    expect(await list(0)).toEqual({ items: [], next: null });

    const oldFriend = await request(0, "friends", {
      action: "propose",
      targetId: other,
    });
    expect(oldFriend.json()).toEqual({
      offerId: expect.any(String),
      proposerId: reader,
      recipientId: other,
      state: "pending",
    });
    expect(
      (
        await request(0, "friends", { action: "propose", targetId: npc })
      ).json(),
    ).toMatchObject({ code: "FRIEND_TARGET_REQUIRED" });
    expect(f.calls).not.toHaveBeenCalled();
  } finally {
    await cli.close();
    await app.close();
  }
});

test("NPC専用リストは古い観測の参照をまとめて読み、設置棚を場所の拠点に含めない", async () => {
  const f = await fixture(4);
  const [reader, first, second, stranger] = f.actors as [
    string,
    string,
    string,
    string,
  ];
  await setNpc(f, 1, "bot");
  await setNpc(f, 2, "bot");
  await f.move(1, f.far, Date.now());
  const shelf = randomUUID();
  const observed = randomUUID();
  const observe = async (
    changes: Change,
    storageEffect?: Parameters<typeof f.store.commit>[2]["storageEffect"],
  ) => {
    const commitId = randomUUID();
    return f.store.commit(
      await f.store.claim(f.graph, commitId),
      f.store.context(f.graph),
      {
        commitId,
        at: Date.now(),
        changes,
        ...(storageEffect && {
          storageEffect,
          management: {
            editorId: f.admin.id,
            reason: "架空の設置・移設",
            requestHash: "0".repeat(64),
          },
        }),
      },
    );
  };
  await observe(
    {
      nodes: [
        {
          id: shelf,
          kind: "existence",
          text: "架空の受け渡し棚",
          viewers: "all",
        },
      ],
      revisions: [],
      endEdges: [],
      edges: [
        {
          id: randomUUID(),
          kind: "see",
          source: reader,
          target: f.place,
          period: { from: 0 },
        },
      ],
    },
    {
      type: "install",
      storageId: shelf,
      placeId: f.far,
      managerId: first,
      policy: { relocatable: true },
    },
  );
  // 棚が直接滞在先として参照されたことがあっても、設置物として扱う。
  await f.apply([
    { type: "locate", subjectId: shelf, text: "離れた場所", aboutIds: [f.far] },
    { type: "locate", subjectId: stranger, text: "棚の上", aboutIds: [shelf] },
  ]);
  await f.move(3, f.place, Date.now());
  await registerStorage(f, first, shelf);

  const db = isolated.databases.graph;
  const context = f.store.context(f.graph);
  expect(
    await context.observedReferences(reader, [f.place, first, second]),
  ).toEqual(new Set([f.place]));
  const ended = { from: 0, until: 1 };
  const oldObservations: Change["edges"] = [
    {
      id: randomUUID(),
      kind: "see",
      source: reader,
      target: first,
      period: ended,
    },
    {
      id: observed,
      kind: "see",
      source: reader,
      target: f.place,
      period: ended,
      observation: {
        aspect: "架空の観測本文 ".repeat(12000),
        through: 0,
        sourceIds: [f.place, second],
        pathIds: [],
      },
    },
    {
      id: randomUUID(),
      kind: "see",
      source: stranger,
      target: second,
      period: ended,
    },
  ];
  await writeUnindexedObservations(f.graph, oldObservations);
  // 新版による確定を挟んでから照合する。新しい観測だけでは旧APIとの差は解消しない。
  await observe({
    nodes: [],
    revisions: [],
    endEdges: [],
    edges: [
      {
        id: randomUUID(),
        kind: "see",
        source: reader,
        target: shelf,
        period: { from: 0 },
      },
    ],
  });
  const version = async () => {
    const { records } = await db.executeQuery(
      `MATCH (g:WorldGuard {worldId:$world,key:$key})
       RETURN g.version AS version,g.observationReferenceVersion AS indexed`,
      { world: f.graph, key: `relations:${reader}:see:out` },
    );
    const [row] = records;
    return {
      current: Number(row!.get("version")),
      indexed: Number(row!.get("indexed")),
    };
  };
  const behind = await version();
  expect(behind.current).toBeGreaterThan(behind.indexed);
  expect(await context.edge(observed)).toMatchObject({
    observation: { sourceIds: expect.arrayContaining([second]) },
  });
  expect(
    await f.store
      .context(f.graph)
      .observedReferences(stranger, [first, second]),
  ).toEqual(new Set([second]));

  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  const url = `/api/worlds/${f.world}/npc-base-list?actorId=${reader}`;
  const headers = { cookie: f.people[0]!.cookie, "x-gestaloka-request": "1" };
  const add = (targetId: string) =>
    app.inject({
      method: "POST",
      url,
      headers,
      payload: { requestId: randomUUID(), action: "add", targetId },
    });
  const list = async () => (await app.inject({ url, headers })).json();
  const location = (
    items: { targetId: string; location: unknown }[],
    target: string,
  ) => items.find(({ targetId }) => targetId === target)?.location;
  try {
    expect(
      (
        await f.send(0, {
          command: "search",
          query: { kind: "subject", targetId: second },
        })
      ).material,
    ).toMatchObject({ node: { id: second } });
    expect(await version()).toEqual(behind);

    const missing = await add(randomUUID());
    const shelfOnly = await add(first);
    expect(shelfOnly.statusCode).toBe(409);
    expect(shelfOnly.statusCode).toBe(missing.statusCode);
    expect(shelfOnly.json()).toEqual(missing.json());
    await registerStorage(f, first, f.far);
    const shelfAndPrivatePlace = await add(first);
    expect(shelfAndPrivatePlace.statusCode).toBe(missing.statusCode);
    expect(shelfAndPrivatePlace.json()).toEqual(missing.json());

    await registerStorage(f, second, f.far);
    await f.view(1, f.far, [reader]);
    expect((await add(first)).json()).toEqual({
      targetId: first,
      state: "added",
    });
    expect((await add(second)).json()).toEqual({
      targetId: second,
      state: "added",
    });

    expect(await version()).toEqual(behind);
    expect(
      await f.store
        .context(f.graph)
        .observedReferences(reader, [first, second, shelf, stranger]),
    ).toEqual(new Set([first, second, shelf]));

    const lookup = vi.spyOn(WorldContext.prototype, "observedReferences");
    const noFullHistory = vi.spyOn(WorldContext.prototype, "history");
    const initial = (await list()).items;
    expect(location(initial, first)).toMatchObject({
      place: "離れた場所",
      atBase: true,
    });
    expect(location(initial, second)).toMatchObject({
      place: "離れた場所",
      atBase: true,
    });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls[0]?.[1]).toEqual(
      expect.arrayContaining([first, second]),
    );
    expect(
      noFullHistory.mock.calls.some(
        ([id, kind]) => id === reader && kind === "see",
      ),
    ).toBe(false);

    expect(
      await f.send(1, {
        command: "storage-relocate",
        storageId: shelf,
        placeId: f.place,
      }),
    ).toMatchObject({ storageId: shelf, placeId: f.place });
    expect(await directPlaces(f.store.context(f.graph), shelf)).toEqual([
      f.place,
    ]);
    expect((await add(first)).json()).toEqual({
      targetId: first,
      state: "added",
    });
    expect(location((await list()).items, first)).toMatchObject({
      place: "離れた場所",
      atBase: true,
    });
    expect(await version()).toEqual(behind);
    for (let i = 0; i < 2; i++) await f.store.backfillObservationReferences();
    expect(await version()).toEqual({
      current: behind.current,
      indexed: behind.current,
    });
    expect((await add(first)).json()).toEqual({
      targetId: first,
      state: "added",
    });
    expect(location((await list()).items, second)).toMatchObject({
      place: "離れた場所",
      atBase: true,
    });
    await f.move(1, f.place, Date.now());
    expect(location((await list()).items, first)).toEqual({
      place: "広場",
      checkedAt: expect.any(String),
    });
    const locationGrant = (
      await f.store
        .context(f.graph)
        .relations(first, "has", "out", Number.MAX_SAFE_INTEGER)
    ).find((edge) => edge.role === "use" && edge.target === f.far)!;
    await observe({
      nodes: [],
      edges: [],
      revisions: [],
      endEdges: [locationGrant.id],
    });
    const shelfOnlyAfterMove = await add(first);
    expect(shelfOnlyAfterMove.statusCode).toBe(missing.statusCode);
    expect(shelfOnlyAfterMove.json()).toEqual(missing.json());
    expect(f.calls).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test("NPC専用リストの一覧・追加は公開範囲の確定を待ち、依存の途中変更も旧値で返さない", async () => {
  const f = await fixture(2);
  const [reader, npc] = f.actors as [string, string];
  await setNpc(f, 1, "bot");
  await registerStorage(f, npc, f.place);
  await withOneConnection(() => f.view(1, f.place, [reader]));
  const user = f.people[0]!.id;
  const add = () =>
    access.updateNpcBaseList(
      user,
      f.world,
      {
        requestId: randomUUID(),
        action: "add",
        targetId: npc,
      },
      reader,
    );
  const list = () => access.npcBaseList(user, f.world, undefined, reader);
  const unavailable = { status: 409, code: "NPC_BASE_LIST_UNAVAILABLE" };
  await expect(withOneConnection(add)).resolves.toMatchObject({
    state: "added",
  });
  await expect(withOneConnection(list)).resolves.toMatchObject({
    items: [{ location: { atBase: true } }],
  });

  const storeCommit = f.store.commit;
  let entered!: () => void;
  let continueWrite!: () => void;
  const writing = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<void>((resolve) => {
    continueWrite = resolve;
  });
  vi.spyOn(f.store, "commit").mockImplementationOnce(async function (
    this: typeof f.store,
    ...args
  ) {
    entered();
    await held;
    return storeCommit.apply(this, args);
  });
  const hide = f.view(1, f.place, []);
  await Promise.race([writing, hide]);
  const read = list();
  const added = add().catch((error: unknown) => error);
  try {
    await vi.waitFor(
      async () => {
        const { rows } = await isolated.databases.postgres.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname=current_database() AND wait_event='advisory'
           AND query LIKE 'SELECT pg_advisory_xact_lock_shared%'`,
        );
        expect(rows[0]!.n).toBe(2);
      },
      { timeout: 3000 },
    );
  } finally {
    continueWrite();
    await Promise.allSettled([hide, read, added]);
  }
  await hide;
  expect(await added).toMatchObject(unavailable);
  expect((await read).items[0]).toMatchObject({
    location: null,
    message: "確認できません",
  });

  const { at } = await access.botPlay.world(f.world);
  const hideDuringValidation = () => {
    const validate = WorldContext.prototype.validate;
    vi.spyOn(WorldContext.prototype, "validate").mockImplementationOnce(
      async function (this: WorldContext) {
        const commitId = randomUUID();
        await f.store.commit(
          await f.store.claim(f.graph, commitId),
          f.store.context(f.graph),
          {
            commitId,
            at,
            changes: {
              nodes: [],
              edges: [],
              endEdges: [],
              revisions: [
                { id: f.place, kind: "existence", text: "広場", viewers: [] },
              ],
            },
          },
        );
        return validate.call(this);
      },
    );
  };
  await f.view(1, f.place, [reader]);
  hideDuringValidation();
  expect((await list()).items).toEqual([
    { targetId: npc, name: null, location: null, message: "確認できません" },
  ]);
  await access.updateNpcBaseList(
    user,
    f.world,
    {
      requestId: randomUUID(),
      action: "remove",
      targetId: npc,
    },
    reader,
  );
  await f.view(1, f.place, [reader]);
  hideDuringValidation();
  await expect(add()).rejects.toMatchObject(unavailable);
  expect(await list()).toEqual({ items: [], next: null });
  expect(f.calls).not.toHaveBeenCalled();
});
