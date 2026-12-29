import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import type { WorldEdge } from "@gestaloka/contracts";
import { choices } from "../../packages/server/src/runtime/choices.js";
import {
  experienceTimeout,
  researchChoices,
  type ExperienceScope,
} from "../../packages/server/src/runtime/evidence.js";
import {
  actionExperience,
  derivedId,
} from "../../packages/server/src/world/model.js";
import type { WorldContext } from "../../packages/server/src/world/store.js";

const actor = randomUUID(),
  world = randomUUID();
const pool = (rows: object[] = []) =>
  ({
    query: async (sql: string) => ({
      rows: sql.includes("player_evidence") ? rows : [],
    }),
  }) as unknown as Parameters<typeof researchChoices>[0];
const empty = { items: [], skills: [], states: [], placeStates: [] };

test("選択した材料・技能・状態・由来・観測だけを、現在の事実と履歴に分けて渡す", async () => {
  const item = randomUUID(),
    place = randomUUID(),
    other = randomUUID();
  const status = (source: string): WorldEdge => ({
    id: randomUUID(),
    kind: "status",
    role: "content",
    source,
    target: randomUUID(),
    period: { from: 5, until: 20 },
  });
  const self = status(actor),
    local = status(place),
    attached = status(item);
  const origin = {
    id: randomUUID(),
    kind: "has",
    source: other,
    target: item,
    period: { from: 1 },
    text: "松の板",
  };
  const seen = {
    id: randomUUID(),
    kind: "see",
    source: actor,
    target: place,
    period: { from: 2 },
    observation: { aspect: "以前は水があった", through: 3, sourceIds: [other] },
  };
  const skill = { id: randomUUID(), label: "木工", detail: "薄い板を削る" };
  const input = {
    template: "craft",
    requestId: randomUUID(),
    picks: {
      method: "process",
      material: item,
      quantity: "1",
      product: "part",
      plan: "now",
    },
    evidence: [skill.id, self.id, local.id, attached.id, origin.id, seen.id],
  };
  const facts = {
    actor,
    template: input.template,
    requestId: input.requestId,
    items: [
      {
        id: item,
        label: "板",
        count: 3,
        reserved: 1,
        detail: "受け渡し時の自称",
      },
    ],
    skills: [skill, { id: other, label: "未選択の技能" }],
    states: [{ id: self.id, label: "疲れ" }],
    places: [
      { id: place, label: "工房", states: [{ id: local.id, label: "大雨" }] },
    ],
    products: [],
    people: [],
    nearby: [],
    needs: [],
    laws: [],
  };
  const ctx = {
    edges: async (ids: string[]) =>
      new Map(
        [attached, origin, seen]
          .filter((e) => ids.includes(e.id))
          .map((e) => [e.id, e]),
      ),
    holding: async () => origin,
    node: async () => ({ kind: "script", text: "板は乾いている" }),
  } as unknown as WorldContext;
  const book = await researchChoices(
    pool([
      {
        record_id: seen.id,
        notes: { tags: ["私用タグ"], category: "私用分類", bookmarked: true },
      },
    ]),
    world,
    ctx,
    10,
    input,
    facts,
    async () => new Map(),
    new Map([[item, origin.text]]),
    false,
    {
      items: [
        {
          id: item,
          since: 4,
          basis: "受け渡し時の自称",
          definition: origin.text,
        },
      ],
      skills: [
        { id: skill.id, since: 2, text: skill.detail },
        { id: other, since: 2, text: "未選択の技能" },
      ],
      states: [{ relation: self, text: "疲れ" }],
      placeStates: [{ relation: local, text: "大雨" }],
    },
    ctx,
    "all",
  );
  const { selected, mandatory, preview } = choices(
    input,
    facts,
    book.experiences,
    book.records,
  );
  expect(mandatory).toEqual([item]);
  const view = book.display(preview.evidence, selected, mandatory);
  expect(view.items.find((e) => e.id === seen.id)?.tags).toEqual(["私用タグ"]);
  const sources = await book.sourcesFor(selected);
  expect(sources.size).toBe(7);
  expect(sources.get(item)).toEqual({
    kind: "item",
    subjectId: item,
    holderId: actor,
    at: 4,
    text: "板 / 所持数 3 / 取り置き 1",
  });
  expect(sources.get(skill.id)).toEqual({
    kind: "skill",
    subjectId: skill.id,
    holderId: actor,
    at: 2,
    text: skill.detail,
  });
  expect(sources.get(self.id)).toEqual({
    kind: "state",
    subjectId: actor,
    at: 5,
    until: 20,
    text: "疲れ",
  });
  expect(sources.get(local.id)).toEqual({
    kind: "placeState",
    subjectId: place,
    at: 5,
    until: 20,
    text: "大雨",
  });
  expect(sources.get(attached.id)).toEqual({
    kind: "itemState",
    subjectId: item,
    holderId: actor,
    at: 5,
    until: 20,
    text: "板は乾いている",
  });
  expect(sources.get(origin.id)).toEqual({
    kind: "origin",
    subjectId: item,
    at: 1,
    text: "松の板",
  });
  expect(sources.get(seen.id)).toEqual({
    kind: "observation",
    subjectId: place,
    observerId: actor,
    at: 2,
    through: 3,
    text: seen.observation.aspect,
  });
  expect(JSON.stringify([...sources])).not.toContain(other);
});

// 実演の候補を並べる世界。読める記録、読めない記録、記録のないもの、他人のものを混ぜる。
function performed() {
  const own = randomUUID(),
    observed = randomUUID(),
    hidden = randomUUID(),
    absent = randomUUID(),
    stranger = randomUUID();
  const recent = vi.fn(
    async () =>
      new Map(
        [own, observed, hidden, absent, stranger].map((id) => [
          id,
          { id, label: "本人の実演", detail: "申請時の主張" },
        ]),
      ),
  );
  const nodes = vi.fn(
    async (ids: string[]) =>
      new Map(
        ids
          .filter((id) => id !== absent)
          .map((id) => [
            id,
            {
              kind: "event",
              id,
              text: "橋を渡った",
              period: { from: 2 },
              ...(id === hidden && { viewers: [randomUUID()] }),
            },
          ]),
      ),
  );
  const relevantExperiences = vi.fn(async () => []);
  const outgoingRelations = vi.fn(
    async (ids: string[]) =>
      new Map(
        ids.map((id) => [
          id,
          [
            {
              id: derivedId(
                id + ":happen" + (id === observed ? ":" + actor : ""),
              ),
              text: actionExperience,
              source: id === stranger ? randomUUID() : actor,
            },
          ],
        ]),
      ),
  );
  const ctx = {
    edges: async () => new Map(),
    nodes,
    outgoingRelations,
    relevantExperiences,
    sceneObservations: async () => ({ items: [] }),
    historyPage: async () => [],
  } as unknown as WorldContext;
  const skill = { id: randomUUID(), label: "木工", detail: "薄い板を削る" };
  const load = (
    scope: ExperienceScope,
    input: Partial<Parameters<typeof researchChoices>[4]> = {},
    browse = false,
  ) =>
    researchChoices(
      pool(),
      world,
      ctx,
      10,
      { picks: {}, evidence: [], ...input },
      { actor, skills: [skill], items: [], states: [], places: [] },
      recent,
      new Map(),
      browse,
      empty,
      ctx,
      scope,
    );
  return {
    ...{ own, observed, hidden, absent, stranger, skill },
    ...{ recent, nodes, relevantExperiences, load },
  };
}

test("実演は、本人が読める確定した出来事だけを候補に出し、外した理由を区別しない", async () => {
  const f = performed();
  const book = await f.load("all");
  expect(book.experiences.map((e) => e.id)).toEqual([f.own, f.observed]);
  expect(book.experiences[0]?.detail).toBe("申請時の主張");
  expect(book.display()).not.toHaveProperty("experienceState");
  // 1回にまとめて読む。
  expect(f.nodes).toHaveBeenCalledTimes(1);
  const sources = await book.sourcesFor(book.experiences);
  expect([...sources]).toEqual([
    [
      f.own,
      {
        kind: "experience",
        subjectId: f.own,
        holderId: actor,
        at: 2,
        text: "橋を渡った",
      },
    ],
    [
      f.observed,
      {
        kind: "observation",
        subjectId: f.observed,
        observerId: actor,
        at: 2,
        text: "橋を渡った",
      },
    ],
  ]);
  const errors = await Promise.all(
    [f.hidden, f.absent, f.stranger].map(async (id) => {
      const picked = await f.load("selected", { evidence: [id] });
      const facts = {
        ...{ actor, template: "learn", requestId: randomUUID() },
        ...{ skills: [f.skill], items: [], states: [], places: [] },
        ...{ products: [], people: [], nearby: [], needs: [], laws: [] },
      };
      try {
        choices(
          {
            template: "learn",
            requestId: facts.requestId,
            picks: {},
            evidence: [id],
          },
          facts,
          picked.experiences,
          picked.records,
          picked.pending,
        );
      } catch (error) {
        const { code, message } = error as { code: string; message: string };
        return [code, message.replace(id, "")];
      }
    }),
  );
  expect(errors[0]?.[0]).toBe("EVIDENCE_UNAVAILABLE");
  expect(new Set(errors.map(String)).size).toBe(1);
});

test("申請では選んだ実演だけを照合する", async () => {
  const f = performed();
  const book = await f.load("selected", { evidence: [f.own] });
  expect(f.nodes).toHaveBeenCalledExactlyOnceWith([f.own]);
  expect(book.experiences.map((e) => e.id)).toEqual([f.own]);
  // 実演を選ばない申請は、直近の履歴も確定記録も待たない。
  f.recent.mockClear();
  await f.load("selected");
  await f.load("selected", { evidence: [f.skill.id] });
  expect(f.recent).not.toHaveBeenCalled();
  expect(f.nodes).toHaveBeenCalledTimes(1);
});

test.each([
  ["直近の履歴", "recent"],
  ["確定記録", "nodes"],
] as const)(
  "実演の%sを読めないときは、対応版だけに印の付いた一覧を返し、ほかは取得エラーにする",
  async (_name, read) => {
    const f = performed();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    f[read].mockRejectedValue(new Error("読み取りの失敗"));
    const unread = { status: 503, code: "EXPERIENCE_UNAVAILABLE" };
    for (const browse of [false, true]) {
      const page = (await f.load("partial", {}, browse)).display();
      expect(page.experienceState).toBe("unavailable");
      expect(page.items.map((e) => e.id)).toEqual([f.skill.id]);
      expect(JSON.stringify(page)).not.toContain(f.own);
      await expect(f.load("all", {}, browse)).rejects.toMatchObject(unread);
    }
    // 選んだ実演、関連の起点、続きの起点を読めないときは、無効や一覧の変化と取り違えない。
    await expect(
      f.load("selected", { evidence: [f.own] }),
    ).rejects.toMatchObject(unread);
    for (const id of [f.own, randomUUID()])
      await expect(
        f.load("partial", { research: { relatedTo: id } }),
      ).rejects.toMatchObject(unread);
    const next = await f.load("partial", { research: { after: f.own } });
    expect(() => next.display()).toThrow(
      expect.objectContaining({ code: "EXPERIENCE_UNAVAILABLE" }),
    );
    // 選んだ分は候補から黙って外さず、見積もりを完了させない。
    const picked = await f.load("partial", { evidence: [f.own] });
    expect([...picked.pending]).toContain(f.own);
    // 読めるようになれば、同じ選択がそのまま通る。
    f.recent.mockReset();
    f.nodes.mockReset();
    expect((await f.load("skip")).display().experienceState).toBe(
      "unavailable",
    );
    expect(f.recent).not.toHaveBeenCalled();
    expect(f.nodes).not.toHaveBeenCalled();
  },
);

test("照合の後に関連する実演の検索だけが失敗したら、照合できた分を残して印を付ける", async () => {
  const f = performed();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  f.relevantExperiences.mockRejectedValue(new Error("読み取りの失敗"));
  const book = await f.load("partial", { research: { query: "主張" } }, true);
  const page = book.display();
  expect(page.experienceState).toBe("unavailable");
  expect(page.items.map((e) => e.id).toSorted()).toEqual(
    [f.own, f.observed].toSorted(),
  );
  expect(book.pending.size).toBe(0);
});

test.each([
  ["直近の履歴", "recent"],
  ["確定記録", "nodes"],
] as const)(
  "実演の%sの読み取りが終わらなくても、決めた時間でほかの候補を返す",
  async (_name, read) => {
    vi.useFakeTimers();
    try {
      const f = performed();
      f[read].mockImplementation(() => new Promise<never>(() => undefined));
      const loading = f.load("partial");
      await vi.advanceTimersByTimeAsync(experienceTimeout);
      const page = (await loading).display();
      expect(page.experienceState).toBe("unavailable");
      expect(page.items.map((e) => e.id)).toEqual([f.skill.id]);
    } finally {
      vi.useRealTimers();
    }
  },
);

test("BOOKで以前の製作物を品名から見つけ、検索を外しても選んだ品だけを目標にできる", async () => {
  const label = "手縫いの帳面";
  const history = [1, 2].map((day) => ({
    id: randomUUID(),
    label,
    received_at: new Date(Date.UTC(2026, 0, day)),
    request_id: randomUUID(),
  }));
  const paper = { id: randomUUID(), label: "紙の束", count: 3 };
  const facts = {
    actor,
    template: "craft",
    requestId: randomUUID(),
    items: [paper],
    skills: [],
    states: [],
    places: [],
    people: [],
    nearby: [],
    needs: [],
    laws: [],
  };
  const ctx = {
    edges: async () => new Map(),
    nodes: async () => new Map(),
    outgoingRelations: async () => new Map(),
    relevantExperiences: async () => [],
    sceneObservations: async () => ({ items: [] }),
    historyPage: async () => [],
  } as unknown as WorldContext;
  const query = vi.fn(async (sql: string, args: unknown[]) => {
    if (sql.includes("player_evidence") || sql.includes("LIMIT 32"))
      return { rows: [] };
    expect(args.slice(0, 2)).toEqual([world, actor]);
    const [probe] = JSON.parse(String(args[2]));
    expect(probe).toMatchObject({ created: true, holding: { toId: actor } });
    return {
      rows: history.filter(
        (h) => h.label === probe.label || h.id === probe.itemId,
      ),
    };
  });
  const load = (input: Parameters<typeof researchChoices>[4], browse = false) =>
    researchChoices(
      { query } as unknown as Parameters<typeof researchChoices>[0],
      world,
      ctx,
      Date.now(),
      input,
      facts,
      async () => new Map(),
      new Map(),
      browse,
      empty,
      ctx,
      "all",
    );
  const book = await load(
    { picks: {}, evidence: [], research: { kind: "record", query: label } },
    true,
  );
  const found = book.display().items;
  expect(found).toHaveLength(2);
  expect(found[0]).toMatchObject({ kind: "record", label });
  expect(found[0]!.detail).not.toBe(found[1]!.detail);
  const product = found[0]!.id;
  const input = {
    template: "craft",
    requestId: facts.requestId,
    picks: {
      product,
      method: "process",
      material: paper.id,
      quantity: "1",
      plan: "now",
    },
    evidence: [],
  };
  const replay = await load(input);
  expect(replay.products).toEqual([
    expect.objectContaining({ id: product, label }),
  ]);
  const { command, selected } = choices(
    input,
    { ...facts, products: replay.products },
    replay.experiences,
    replay.records,
  );
  expect(command).toBeDefined();
  expect(selected.map((e) => e.id)).toEqual([paper.id]);
  expect((await replay.sourcesFor(replay.products)).size).toBe(0);
});
