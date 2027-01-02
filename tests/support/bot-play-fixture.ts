import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  vi,
  type MockInstance,
} from "vitest";
import {
  PlayerPlayCommand,
  PlayCommand,
  type Change,
  type FriendCommand,
  type PlaySelection,
  type WorldEdge,
} from "@gestaloka/contracts";
import { WorldAccess } from "@gestaloka/server/access";
import { changeBelongings } from "@gestaloka/server/belongings";
import type { LlmClient } from "@gestaloka/server/llm";
import { derivedId, type WorldStore } from "@gestaloka/server/world";
import type { PoolClient } from "pg";
import type { z } from "zod";
import * as diceRuntime from "../../packages/server/dist/runtime/dice.js";
import { decisionSettings } from "../../packages/server/src/llm/config.js";
import { linkRoute } from "../../packages/server/src/world/locations.js";
import { ReadSlots } from "../../packages/server/src/runtime/observation.js";
import { readReservationOutcomes } from "../../packages/server/src/runtime/reservation-outcomes.js";
import { fixtureAuth } from "./auth.js";
import { isolatedDatabases } from "./isolated-db.js";
import { fixtureRuntime } from "./provider.js";

export const hour = 3600000;

export const explored = {
  route: "広場の裏手から細い小道を抜けると、新しい場所に着く。",
  description: "木立に囲まれた静かな場所。",
};

export const spokes = (from: string, n: number) =>
  Array.from({ length: n }, (_, i): [string, string] => [from, from + i]);

export const craftScores = {
  feasible: 1,
  recorded: 0,
  fabled: 0,
  boundless: 0,
  precious: 0,
  impossible: 0,
  short: 0,
  registered: 0,
  appearanceConflict: 0,
  storageConflict: 0,
  reservationConflict: 0,
  advance0: 0,
  advance1: 0,
  advance2: 0,
  productConflict: 0,
  pickup0: 0,
  routeConflict: 0,
  meansConflict: 0,
  claimConflict: 0,
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => ["same" + i, 0])),
  revisionConflict: 0,
  supplyLimit: 1,
  oppositionConflict: 0,
  priorRemainsRequired: 0,
  stateConflict: 0,
  forbidden: 0,
  materialConflict: 0,
  overclaim: 0,
  risk: 0,
  fumbleFits: 1,
  skillConflict: 0,
  aidConflict: 0,
  darkness: 0,
  excess: 0,
  personEffect: 0,
};

export const mealScores = {
  tiny: 1,
  sip: 1,
  serving: 1,
  large: 0,
  max: 0,
  extra: 0,
  lasts: 0,
  absent: 0,
  limited: 0,
  short: 0,
};

// 3d6の出目は試験では9に固定されるので、上限0は発生せず、上限18は必ず発生する。
export const hunger = (id: string, overrides: object = {}) => ({
  id,
  label: "空腹",
  text: "空腹で力が入らない。",
  turns: 2,
  through: 0,
  throughAtZero: 18,
  instantThrough: 0,
  ...overrides,
});

type FixtureRuntime = Awaited<ReturnType<typeof fixtureRuntime>>["runtime"];
type FixtureAuth = Awaited<ReturnType<typeof fixtureAuth>>;
type CompletionCalls = MockInstance<LlmClient["complete"]>;
type DecisionCalls = MockInstance<LlmClient["decide"]>;

type ExperienceRead = "nodes" | "relevantExperiences" | "history" | "slow";
export const experienceUnread = { status: 503, code: "EXPERIENCE_UNAVAILABLE" };

export const broken = () => {
  throw new Error("ここで切断");
};

export function setupBotPlayFixture() {
  const isolated = isolatedDatabases();
  let runtime: FixtureRuntime,
    access: WorldAccess,
    auth: FixtureAuth,
    fixtureResponse: Parameters<typeof fixtureRuntime>[1];
  const graphs: string[] = [];
  // 世界の処理を検証する試験では各ダイスの出目を中央に固定する。
  beforeEach(() => {
    const roll = diceRuntime.rollDice;
    vi.spyOn(diceRuntime, "rollDice").mockImplementation((setting) =>
      roll(setting, (_min, max) => Math.floor(max / 2)),
    );
  });

  afterEach(async () => {
    fixtureResponse = undefined;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await isolated.databases.postgres.query("DELETE FROM bot_npc");
    await isolated.databases.postgres.query(
      "UPDATE player_report_policy SET daily_limit=10,turns_per_report=3,max_characters=1200",
    );
  });
  beforeAll(async () => {
    await isolated.setup();
    ({ runtime } = await fixtureRuntime(
      `bot-play-${randomUUID()}`,
      (...args) => fixtureResponse?.(...args),
      isolated.databases,
    ));
    auth = await fixtureAuth(isolated.databases.postgres);
    access = new WorldAccess(runtime);
    await access.setup();
  }, 60000);
  afterAll(async () => {
    await isolated.databases.queue.stop();
    for (const world of graphs)
      await isolated.databases.graph.executeQuery(
        "MATCH(n {worldId:$world}) DETACH DELETE n",
        { world },
      );
    await isolated.close();
  }, 120000);

  async function fixture(playerCount = 3, combatMode: "pve" | "pvp" = "pvp") {
    const admin = await auth.person(),
      world = (
        await access.create(admin.id, {
          requestId: randomUUID(),
          budgetUsd: 10,
          prompt: "独立したbotの検証世界",
        })
      ).id;
    await isolated.databases.postgres.query(
      "UPDATE world_construction SET combat_mode=$2 WHERE id=$1",
      [world, combatMode],
    );
    await runtime.tick(world);
    const graph = (await runtime.get(world)).world_id!;
    graphs.push(graph);
    const people = await Promise.all(
      Array.from({ length: playerCount }, () => auth.person("user")),
    );
    const actors = people.map(() => randomUUID()),
      place = randomUUID(),
      far = randomUUID();
    const store: WorldStore = runtime.agent.store;
    await store.commit(
      await store.claim(graph, randomUUID()),
      store.context(graph),
      {
        commitId: randomUUID(),
        at: 0,
        changes: {
          nodes: [
            ...actors.map((id, i) => ({
              id,
              kind: "existence" as const,
              text: `人物${i}`,
            })),
            { id: place, kind: "existence", text: "広場" },
            { id: far, kind: "existence", text: "離れた場所" },
          ],
          edges: [],
          revisions: [],
          endEdges: [],
        },
      },
    );
    for (const [i, p] of people.entries()) {
      await isolated.databases.postgres.query(
        "INSERT INTO world_subject(id,user_id) VALUES($1,$1)",
        [p.id],
      );
      await isolated.databases.postgres.query(
        "INSERT INTO world_access(subject_id,construction_id,role,actor_id) VALUES($1,$2,'player',$3)",
        [p.id, world, actors[i]],
      );
      await isolated.databases.postgres.query(
        "INSERT INTO world_controlled_actor(world_id,actor_id) VALUES($1,$2)",
        [graph, actors[i]],
      );
    }
    const apply = async (ops: unknown): ReturnType<typeof changeBelongings> =>
      changeBelongings(store, await store.claim(graph, randomUUID()), {
        commitId: randomUUID(),
        at: 0,
        ops,
      });
    const move = async (i: number, location: string, at = 0) => {
      await changeBelongings(store, await store.claim(graph, randomUUID()), {
        commitId: randomUUID(),
        at,
        ops: [
          {
            type: "locate",
            subjectId: actors[i],
            text: location === place ? "広場" : "離れた場所",
            aboutIds: [location],
          },
        ],
      });
    };
    for (const i of people.keys()) await move(i, i === 2 ? far : place);
    const send = (
      i: number,
      input: Record<string, unknown>,
    ): ReturnType<WorldAccess["botCommand"]> =>
      access.botCommand(
        people[i]!.id,
        world,
        (input.command === "apply" || input.command === "observe"
          ? PlayerPlayCommand
          : PlayCommand
        ).parse({
          requestId: randomUUID(),
          ...input,
        }),
        actors[i],
      );
    const status = (i: number): ReturnType<WorldAccess["botStatus"]> =>
      access.botStatus(people[i]!.id, world, actors[i]);
    for (const i of people.keys()) await send(i, { command: "start" });
    const calls: CompletionCalls = vi.spyOn(runtime.agent.model, "complete");
    return {
      world,
      admin,
      graph,
      people,
      actors,
      place,
      far,
      store,
      send,
      status,
      move,
      calls,
      apply,
      friend: (
        i: number,
        input: z.infer<typeof FriendCommand>,
      ): ReturnType<WorldAccess["friend"]> =>
        access.friend(people[i]!.id, world, input, actors[i]),
      view: (
        i: number,
        targetId: string,
        viewers: "all" | string[],
      ): ReturnType<WorldAccess["setViewers"]> =>
        access.setViewers(
          people[i]!.id,
          world,
          { requestId: randomUUID(), targetId, viewers },
          actors[i],
        ),
    };
  }

  async function chosen(
    f: Pick<Awaited<ReturnType<typeof fixture>>, "actors" | "people" | "world">,
    member: number,
    selection: PlaySelection,
  ) {
    const { revision } = await access.botChoices(
      f.people[member]!.id,
      f.world,
      selection,
      f.actors[member],
    );
    expect(revision).toBeTruthy();
    return { ...selection, command: "choose" as const, revision: revision! };
  }

  async function needFixture(overrides: object = {}, players = 1) {
    const f = await fixture(players);
    const actor = f.actors[0]!;
    const needId = randomUUID();
    const admin = await auth.person();
    const configured = await auth.operations.execute(
      admin.id,
      randomUUID(),
      {
        operation: "worlds.configure",
        worldId: f.world,
        title: "欲求の試験",
        description: "",
        reason: "隔離した世界で欲求を定義する",
        published: false,
        accepting: false,
        needs: [hunger(needId, overrides)],
      },
      { players: access.players },
    );
    expect(configured).toMatchObject({ needs: [hunger(needId, overrides)] });
    const self = async () =>
      (await f.send(0, { command: "search", query: { kind: "self" } }))
        .material as {
        needs?: { id: string; remaining: number; active: boolean }[];
        states: {
          relation: {
            id: string;
            text?: string;
            turns?: number;
            release?: string;
          };
          node: { text: string };
        }[];
        belongings: { items: { id: string; count?: number; use?: unknown }[] };
      };
    const item = async (
      label: string,
      count: number,
      use?: object,
      holder: string = actor,
    ) => {
      const { changes } = await f.apply([
        { type: "create", label, count, holder, basis: "用意した" },
      ]);
      const node = changes.nodes.find((n) => n.text === label)!;
      if (use)
        await f.store.commit(
          await f.store.claim(f.graph, randomUUID()),
          f.store.context(f.graph),
          {
            commitId: randomUUID(),
            at: 0,
            changes: {
              nodes: [],
              edges: [],
              endEdges: [],
              revisions: [{ ...node, use }],
            },
          },
        );
      return node.id;
    };
    const consume = (id: string, requestId = randomUUID(), use?: object) =>
      f.send(0, {
        requestId,
        command: "update",
        text: "食べる",
        operations: [{ type: "consume", id, count: 1, onSelf: true, use }],
        dependencies: [],
      });
    const endTurn = () => f.send(0, { command: "end-turn" });
    return { f, actor, needId, self, item, consume, endTurn };
  }

  async function explorationMap() {
    const f = await fixture(1);
    const context = () => f.store.context(f.graph);
    const ids = new Map([["広場", f.place]]);
    // 3つ目を書くと、2つ目の場所へ入る道の条件になる。
    const link = async (...pairs: [string, string, string?][]) => {
      const route: Change = {
        nodes: [],
        revisions: [],
        edges: [],
        endEdges: [],
      };
      for (const [from, to, requires] of pairs) {
        const [start, end, condition] = [from, to, requires ?? ""].map(
          (text) => {
            if (text && !ids.has(text)) {
              ids.set(text, randomUUID());
              route.nodes.push({ id: ids.get(text)!, kind: "existence", text });
            }
            return { id: ids.get(text)!, text };
          },
        );
        linkRoute(
          route,
          randomUUID(),
          0,
          [start!, end!],
          "土の道",
          requires && { place: end!.id, requires: condition!.id },
        );
      }
      await f.store.commit(
        await f.store.claim(f.graph, randomUUID()),
        context(),
        { commitId: randomUUID(), at: 0, changes: route },
      );
    };
    const decide = mockCraft();
    const beyond = "裏庭の垣根の切れ目を抜けると、街道に出る。";
    const explore = (label: string, to?: string, links: string[] = []) => ({
      requestId: randomUUID(),
      command: "explore",
      text: `${label}へ続く道がある`,
      label,
      fromId: f.place,
      ...(to ? { toId: ids.get(to) ?? f.far } : {}),
      geography: {
        ...explored,
        ...(to && { exit: beyond }),
        ...(links.length && {
          links: links.map((name) => ({
            targetId: ids.get(name)!,
            text: name + "へ路地を通る",
          })),
        }),
      },
      dependencies: [],
    });
    return { f, context, ids, link, explore, decide, beyond };
  }

  function mockCraft(
    scores: Record<string, number> = {},
    lighting: LlmClient["decide"] = async () => ({
      darkness: scores.darkness ?? 0,
    }),
  ): DecisionCalls {
    vi.spyOn(runtime.agent.model, "decision", "get").mockReturnValue(
      decisionSettings({ LLM_DECISION_MODEL: "fixture/decision" }),
    );
    const main = vi
      .fn<LlmClient["decide"]>()
      .mockResolvedValue({ ...craftScores, ...scores });
    // 主照会の回答順や回数を検査する試験に、独立した暗さの照会を混ぜない。
    const spy = vi
      .spyOn(runtime.agent.model, "decide")
      .mockImplementation((...args) =>
        args[3].darkness ? lighting(...args) : main(...args),
      );
    const restore = main.mockRestore.bind(main);
    main.mockRestore = () => {
      spy.mockRestore();
      restore();
    };
    return main;
  }

  // 接続を借りた処理が、指定した文で始まるSQLを送る直前に、before を挟む。
  async function beforeQuery<T>(
    sql: string | string[],
    before: (sql: string) => unknown,
    work: () => Promise<T>,
  ) {
    const db = isolated.databases.postgres;
    const connect = db.connect.bind(db);
    type Done = Parameters<typeof db.connect>[0];
    const spy = vi.spyOn(db, "connect").mockImplementation((async (
      done?: Done,
    ) => {
      if (done) return connect(done);
      const client = await connect();
      return new Proxy(client, {
        get(target, key) {
          const value = Reflect.get(target, key) as unknown;
          if (typeof value !== "function") return value;
          if (key !== "query") return value.bind(target);
          return async (...args: unknown[]) => {
            const found = [sql]
              .flat()
              .find((head) => String(args[0]).startsWith(head));
            if (found) await before(found);
            return value.apply(target, args);
          };
        },
      });
    }) as never);
    try {
      return await work();
    } finally {
      spy.mockRestore();
    }
  }

  // 予約を作る申請を、保存の途中の1か所で切る。世界の確定（commit）は、直前で切る（#1748）。
  const reservationCuts = {
    世界の確定の前: ["commit", ""],
    報酬の取り置きの前: ["commit", ":escrow-commit"],
    予約の保存の前: ["sql", "INSERT INTO bot_reservation"],
    結果の保存の前: ["sql", "UPDATE bot_request SET result=$2"],
  } as const;
  const cutReservation = async (
    f: Awaited<ReturnType<typeof fixture>>,
    at: keyof typeof reservationCuts,
    id: string,
    work: () => Promise<unknown>,
  ) => {
    const [kind, point] = reservationCuts[at];
    if (kind === "sql") {
      await expect(beforeQuery(point, broken, work)).rejects.toThrow(
        "ここで切断",
      );
      return;
    }
    const { store } = access.botPlay;
    const commit = store.commit.bind(store);
    const target = point ? derivedId(id + point) : id;
    const spy = vi
      .spyOn(store, "commit")
      .mockImplementation(async (...args) => {
        if (args[2].commitId === target) return broken();
        return commit(...args);
      });
    try {
      await expect(work()).rejects.toThrow("ここで切断");
    } finally {
      spy.mockRestore();
    }
    expect(await f.store.receiptIds(f.graph, [id])).toEqual(point ? [id] : []);
  };
  const endTurn = async (f: Awaited<ReturnType<typeof fixture>>) => {
    await f.send(0, { command: "end-turn" });
    await access.botPlay.expire(f.world);
  };

  async function outcomes(
    f: Pick<Awaited<ReturnType<typeof fixture>>, "world" | "graph" | "store">,
    scope: "open" | "received" | "started" = "received",
    later = 2 * hour,
  ): Promise<{
    report: Awaited<ReturnType<typeof readReservationOutcomes>>;
    effects: unknown;
  }> {
    const now = Date.now();
    const report = await new ReadSlots().run((within) =>
      readReservationOutcomes(
        isolated.databases.postgres,
        f.store,
        {
          observedAt: new Date(now + later).toISOString(),
          graph: f.graph,
          within,
        },
        scope === "open"
          ? { scope, worldId: f.world }
          : {
              scope,
              worldId: f.world,
              from: new Date(now - hour).toISOString(),
              to: new Date(now + hour).toISOString(),
            },
      ),
    );
    // 0件の項目を除き、数えた項目だけを比べる。
    const counted = (value: unknown): unknown =>
      value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value).flatMap(([key, v]) => {
              const kept = key === "oldestAt" ? 0 : counted(v);
              return kept === 0 ||
                (typeof kept === "object" && !Object.keys(kept!).length)
                ? []
                : [[key, kept]];
            }),
          )
        : value;
    return { report, effects: counted(report.effects) };
  }

  // 実演の読み取りだけを止める。ほかの記録の読み取りには触れない。
  function experienceReads(
    f: Pick<Awaited<ReturnType<typeof fixture>>, "store">,
  ) {
    const context = f.store.context.bind(f.store);
    let down: ExperienceRead | undefined;
    let histories = 0;
    // 直近の申請の履歴は、専用の接続で読む。
    const pool = isolated.databases.postgres;
    const connect = pool.connect.bind(pool) as (
      ...args: unknown[]
    ) => Promise<PoolClient>;
    vi.spyOn(pool, "connect").mockImplementation((async (
      ...args: unknown[]
    ) => {
      const client = await connect(...args);
      if (args.length) return client;
      const query = client.query.bind(client) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      return new Proxy(client, {
        get(target, key) {
          if (key === "query")
            return async (...sent: unknown[]) => {
              if (String(sent[0]).startsWith("WITH scenes AS")) {
                histories++;
                if (down === "history") throw new Error("履歴を読めません");
                if (down === "slow") await delay(5000);
              }
              return query(...sent);
            };
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    }) as never);
    vi.spyOn(f.store, "context").mockImplementation((...args) => {
      const found = context(...args);
      if (
        (down === "nodes" || down === "relevantExperiences") &&
        args[2] !== undefined
      )
        vi.spyOn(found, down).mockRejectedValue(new Error("接続できません"));
      return found;
    });
    return {
      stop: (read: ExperienceRead = "nodes") => (down = read),
      histories: () => histories,
      restore: () => (down = undefined),
    };
  }

  async function selfStateFixture() {
    const f = await fixture(2);
    const [actor, peer] = f.actors as [string, string];
    const user = f.people[0]!.id;
    const ctx = () => f.store.context(f.graph);
    const commit = async (changes: Change) => {
      const commitId = randomUUID();
      await f.store.commit(await f.store.claim(f.graph, commitId), ctx(), {
        commitId,
        at: Date.now(),
        changes,
      });
    };
    const changes: Change = {
      nodes: [],
      revisions: [],
      edges: [],
      endEdges: [],
    };
    const add = (source: string, actorId: string, text: string) => {
      mark(changes, source, text);
      const edge = changes.edges.at(-1)!;
      delete edge.text;
      edge.stateOrigin = { requestId: randomUUID(), actorId };
      return edge;
    };
    return { f, actor, peer, user, ctx, commit, changes, add };
  }

  async function giveTurn(
    f: Awaited<ReturnType<typeof fixture>>,
    target: number,
  ) {
    for (let i = 0; i < f.actors.length + 4; i++) {
      const status = await f.status(target);
      if (status.actorId === f.actors[target]) return;
      const holder = f.actors.findIndex((id) => id === status.actorId);
      if (holder >= 0) await f.send(holder, { command: "end-turn" });
      else {
        // 対抗を受けて手番が回った出現個体は、何もせずに手番を終える。
        f.calls.mockImplementationOnce(async (id) =>
          answer(id, { command: "end-turn" }),
        );
        await access.botPlay.tickNpcs(f.world);
      }
    }
    throw new Error("手番を渡せませんでした");
  }

  // プールの残りを1本にして実行する。世界のロックを持つ取引が別の接続を取ると、完了しない（ADR-096）。
  async function withOneConnection<T>(work: () => Promise<T>) {
    const pool = isolated.databases.postgres;
    const held = await Promise.all(
      Array.from({ length: pool.options.max - 1 }, () => pool.connect()),
    );
    try {
      return await work();
    } finally {
      for (const client of held) client.release();
    }
  }

  async function setNpc(
    f: Awaited<ReturnType<typeof fixture>>,
    i: number,
    controller: "bot" | "server",
  ) {
    await isolated.databases.postgres.query(
      "INSERT INTO bot_npc(world_id,actor_id,controller,user_id,assignment_id) VALUES($1,$2,$3,$4,$5)",
      [f.world, f.actors[i], controller, f.people[i]!.id, randomUUID()],
    );
  }

  // 旧APIは元の関係とその版を確定し、参照索引には触れない。
  async function writeUnindexedObservations(world: string, edges: WorldEdge[]) {
    await isolated.databases.graph.executeQuery(
      `UNWIND $observations AS e
     MATCH (s:WorldNode {worldId:$world,id:e.source}), (t:WorldNode {worldId:$world,id:e.target})
     CREATE (s)-[:see {worldId:$world,id:e.id,data:e.data,validFrom:e.from,validTo:e.until}]->(t)
     WITH collect(DISTINCT 'relations:'+e.source+':see:out') +
          collect(DISTINCT 'relations:'+e.target+':see:in') AS keys
     UNWIND keys AS key MERGE (g:WorldGuard {worldId:$world,key:key})
     SET g.version=coalesce(g.version,0)+1`,
      {
        world,
        observations: edges.map((edge) => ({
          id: edge.id,
          source: edge.source,
          target: edge.target,
          data: JSON.stringify(edge),
          from: edge.period.from,
          until: edge.period.until ?? null,
        })),
      },
    );
  }

  // 人物が保管先として登録した場所（has/use）を作る。
  const registerStorage = async (
    f: Awaited<ReturnType<typeof fixture>>,
    holder: string,
    place: string,
  ) => {
    const commitId = randomUUID();
    await f.store.commit(
      await f.store.claim(f.graph, commitId),
      f.store.context(f.graph),
      {
        commitId,
        at: Date.now(),
        changes: {
          nodes: [],
          revisions: [],
          endEdges: [],
          edges: [
            {
              id: randomUUID(),
              kind: "has",
              role: "use",
              source: holder,
              target: place,
              period: { from: Date.now() },
            },
          ],
        },
      },
    );
  };

  return {
    isolated,
    withOneConnection,
    setNpc,
    writeUnindexedObservations,
    registerStorage,
    get runtime(): FixtureRuntime {
      return runtime;
    },
    get access(): WorldAccess {
      return access;
    },
    get auth(): FixtureAuth {
      return auth;
    },
    fixture,
    chosen,
    needFixture,
    selfStateFixture,
    giveTurn,
    mockCraft,
    explorationMap,
    beforeQuery,
    cutReservation,
    endTurn,
    outcomes,
    experienceReads,
    setFixtureResponse(response: typeof fixtureResponse) {
      fixtureResponse = response;
    },
  };
}

export function mark(
  change: Change,
  source: string,
  marker: string,
  about: { id: string; text?: string }[] = [],
) {
  const script = randomUUID();
  change.nodes.push({ id: script, kind: "script", text: marker });
  change.edges.push(
    {
      id: randomUUID(),
      kind: "status",
      role: "content",
      source,
      target: script,
      text: marker,
      period: { from: 0 },
    },
    ...about.map(({ id, text }) => ({
      id: randomUUID(),
      kind: "status" as const,
      role: "about" as const,
      source: script,
      target: id,
      ...(text ? { text } : {}),
      period: { from: 0 },
    })),
  );
}

export const answer = (id: string, content: unknown) => ({
  id,
  model: "fixture",
  content: JSON.stringify(content),
  finishReason: "stop",
  usage: {
    prompt_tokens: 1,
    completion_tokens: 1,
    prompt_cache_hit_tokens: 0,
    prompt_cache_miss_tokens: 1,
  },
});
