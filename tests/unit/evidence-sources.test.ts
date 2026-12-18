import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import type { WorldEdge } from "@gestaloka/contracts";
import { choices } from "../../packages/server/src/runtime/choices.js";
import { researchChoices } from "../../packages/server/src/runtime/evidence.js";
import {
  actionExperience,
  derivedId,
} from "../../packages/server/src/world/model.js";
import type { WorldContext } from "../../packages/server/src/world/store.js";

const actor = randomUUID(),
  world = randomUUID();
const pool = (rows: object[] = []) =>
  ({ query: async () => ({ rows }) }) as unknown as Parameters<
    typeof researchChoices
  >[0];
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
    edge: async (id: string) =>
      [attached, origin, seen].find((e) => e.id === id),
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
    new Map(),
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

test("直近の実演は選択した公開範囲内の確定イベントで裏付け、入力文を使わない", async () => {
  const own = randomUUID(),
    observed = randomUUID(),
    hidden = randomUUID(),
    absent = randomUUID(),
    stranger = randomUUID(),
    unused = randomUUID();
  const evidence: string[] = [own, observed, hidden, absent, stranger];
  const recent = new Map(
    [...evidence, unused].map((id) => [
      id,
      { id, label: "本人の実演", detail: "申請時の主張" },
    ]),
  );
  const node = vi.fn(async (id: string) =>
    id === absent
      ? undefined
      : {
          kind: "event",
          id,
          text: "橋を渡った",
          period: { from: 2 },
          ...(id === hidden && { viewers: [randomUUID()] }),
        },
  );
  const ctx = {
    node,
    relations: async (id: string) => [
      {
        id: derivedId(id + ":happen" + (id === observed ? ":" + actor : "")),
        text: actionExperience,
        source: id === stranger ? randomUUID() : actor,
      },
    ],
  } as unknown as WorldContext;
  const book = await researchChoices(
    pool(),
    world,
    ctx,
    10,
    { picks: {}, evidence },
    { actor, skills: [], items: [], states: [], places: [] },
    recent,
    new Map(),
    false,
    empty,
  );
  expect(node).not.toHaveBeenCalled();
  const sources = await book.sourcesFor(
    book.experiences.filter((e) => evidence.includes(e.id)),
  );
  expect(node).not.toHaveBeenCalledWith(unused);
  expect(sources.size).toBe(2);
  expect(sources.get(own)).toEqual({
    kind: "experience",
    subjectId: own,
    holderId: actor,
    at: 2,
    text: "橋を渡った",
  });
  expect(sources.get(observed)).toEqual({
    kind: "observation",
    subjectId: observed,
    observerId: actor,
    at: 2,
    text: "橋を渡った",
  });
  expect(book.experiences[0]?.detail).toBe("申請時の主張");
});
