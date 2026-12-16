import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { z } from "zod";
import {
  GmItemUse,
  GmOp,
  consumed,
  consumptionByItem,
  consumeOp,
  scopeOps,
  stateOps,
  usableRecords,
  usedStates,
} from "../../packages/server/src/runtime/gm-ops.js";

import { consumedMessage } from "../../packages/server/src/runtime/play-dice-messages.js";

const ids = () => Array.from({ length: 6 }, () => randomUUID());

test("同じ材料を使った案は個数を合計し、最後に指定した残品を残す", () => {
  const item = { id: randomUUID(), label: "水入りの瓶", count: 3 };
  expect(
    consumptionByItem([
      consumeOp(item, 1, "空き瓶"),
      consumeOp(item, 1, "中身が空の瓶"),
      consumeOp(item, 1),
    ]),
  ).toEqual([{ ...item, leaves: "中身が空の瓶" }]);
});

test("失敗した案の消費予定は重ねて引かず、成功分の残数を優先する", () => {
  const item = { id: randomUUID(), label: "布", count: 3 };
  const setting = { sides: 6, successThrough: 10, ops: [consumeOp(item, 3)] };
  const failed = { roll: 15, setting };
  const changes = { nodes: [], edges: [], endEdges: [], revisions: [] };
  expect(consumedMessage({ proposals: [failed, failed] }, changes)).toBe(
    "「布」は消費していません。残りは3個です。",
  );
  const success = {
    roll: 9,
    setting: { ...setting, ops: [consumeOp(item, 1)] },
  };
  expect(
    consumedMessage(
      { proposals: [failed, success] },
      {
        ...changes,
        revisions: [
          { kind: "existence", id: item.id, text: item.label, count: 2 },
        ],
      },
    ),
  ).toBe("成功した案で「布」を1個使いました。残りは2個です。");
});

test("初回消費の判定では使い切りの明示が必要で、保存時はnullを残さない", () => {
  const use = { satisfies: [randomUUID()] };
  expect(GmItemUse.safeParse(use).success).toBe(false);
  expect(GmItemUse.parse({ ...use, leaves: null })).toStrictEqual(use);
});

test("成功時の影響は4種類の操作だけを受け付ける", () => {
  const [a, b] = ids();
  const ops = [
    { op: "end", id: a },
    { op: "describe", target: a, text: "座っている", minutes: 5 },
    { op: "create", holder: a, label: "木札", count: 3 },
    { op: "revise", id: b, text: "新しい本文", count: 2, limitSlots: 4 },
  ];
  expect(z.array(GmOp).parse(ops)).toEqual(ops);
  for (const unknown of [
    { op: "move", id: a },
    { op: "end", id: a, label: "余分な欄" },
    { op: "describe", target: a, text: "座っている", mark: "state" },
    { op: "create", holder: a, label: "木札", count: 0 },
    { states: [{ id: a, text: "旧い形" }] },
  ])
    expect(GmOp.safeParse(unknown).success).toBe(false);
});

test("その判定で触れてよい対象でない操作は捨てる", () => {
  const [state, person, storage, node, other, holder] = ids() as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const ops: GmOp[] = [
    { op: "end", id: state },
    { op: "end", id: other },
    { op: "describe", target: person, text: "座っている" },
    { op: "describe", target: person, text: "息が上がっている" },
    { op: "describe", target: other, text: "対象でない人物" },
    { op: "create", holder, label: "木札", count: 3 },
    { op: "create", holder: other, label: "革袋", count: 1 },
    { op: "revise", id: node, text: "決めた本文", summons: "イワナ" },
    { op: "revise", id: storage, limitSlots: 12, text: "保管先の本文" },
    { op: "revise", id: other, text: "対象でないノード" },
  ];
  expect(
    scopeOps(ops, {
      states: [state],
      subjects: [person],
      holders: [holder],
      texts: [node],
      storages: [storage],
    }),
  ).toEqual([
    { op: "end", id: state },
    { op: "describe", target: person, text: "座っている" },
    { op: "describe", target: person, text: "息が上がっている" },
    { op: "create", holder, label: "木札", count: 3 },
    { op: "revise", id: node, text: "決めた本文" },
    { op: "revise", id: storage, limitSlots: 12 },
  ]);
  // 成功時に変更できる相手の状態も、本人の使い切りの補助にはできない。
  const aids: GmOp[] = [
    { op: "end", id: state, when: "used" },
    { op: "end", id: other, when: "success" },
  ];
  expect(scopeOps(aids, { aids: [state], states: [other] })).toEqual([aids[0]]);
  expect(scopeOps(ops, {})).toEqual([]);
  expect(scopeOps(undefined, { states: [state] })).toEqual([]);
});

test("申請者の状態案への改訂は、本文・期限・解除の条件を通し、範囲の外の記述には通さない", () => {
  const draft = randomUUID();
  const revise = {
    op: "revise" as const,
    minutes: 60,
    release: "外すと終わる。",
  };
  expect(
    scopeOps(
      [
        GmOp.parse({ ...revise, id: draft }),
        GmOp.parse({ ...revise, id: randomUUID() }),
      ],
      { texts: [draft] },
    ),
  ).toEqual([{ ...revise, id: draft }]);
});

test("個数の改訂は、資料に示した個数との差を消費として残す", () => {
  const [cloth, stone, coins, kept] = ids() as [string, string, string, string];
  const items = [
    { id: cloth, label: "布", count: 4 },
    { id: stone, label: "砥石" },
    { id: coins, label: "銀貨", count: 5 },
    { id: kept, label: "矢", count: 3 },
  ];
  const saved = scopeOps(
    [
      { op: "revise", id: cloth, count: 3 },
      // 同じ現物を二度は減らさない。
      { op: "revise", id: cloth, count: 1 },
      { op: "end", id: stone },
      { op: "end", id: coins },
      // 増える個数、個数のない現物への個数は消費として読まない。
      { op: "revise", id: kept, count: 3 },
      { op: "revise", id: stone, count: 0 },
    ],
    { items },
  );
  expect(saved).toEqual([
    { op: "revise", id: cloth, count: 3, used: 1, label: "布" },
    { op: "end", id: stone, label: "砥石" },
    { op: "end", id: coins, label: "銀貨", used: 5 },
  ]);
  expect(consumed(saved)).toEqual([
    { id: cloth, label: "布", count: 1 },
    { id: stone, label: "砥石" },
    { id: coins, label: "銀貨", count: 5 },
  ]);
  // 保存した操作を同じ対象で読み直しても、消費は変わらない。
  expect(scopeOps(saved, { items })).toEqual(saved);
  // 使い切る個数への改訂は、関係を終える操作になる。
  expect(scopeOps([{ op: "revise", id: cloth, count: 0 }], { items })).toEqual([
    { op: "end", id: cloth, label: "布", used: 4 },
  ]);
});

test("所在の記述は行き先の候補から決め、状態の記述は印のない操作だけを読む", () => {
  const [person, square, yard, twin] = ids() as [
    string,
    string,
    string,
    string,
  ];
  const locate = {
    subjects: [person],
    places: new Map([
      [square, "広場"],
      [yard, "裏庭"],
      [twin, "裏庭"],
    ]),
  };
  const move = (extra: object): GmOp => ({
    op: "describe",
    target: person,
    mark: "location",
    text: "広場",
    ...extra,
  });
  // 候補のIDを指せばその呼称になり、呼称が一つの候補に合えばそのIDを補う。
  for (const op of [move({ about: [square], text: "市場" }), move({})])
    expect(scopeOps([op], { locate })).toEqual([
      move({ about: [square], text: "広場" }),
    ]);
  // 候補にない呼称は、新しい場所として残す。
  expect(scopeOps([move({ text: "崖下" })], { locate })).toEqual([
    move({ text: "崖下" }),
  ]);
  expect(() => scopeOps([move({ text: "裏庭" })], { locate })).toThrow("同名");
  expect(() => scopeOps([move({ about: [person] })], { locate })).toThrow(
    "destinations",
  );
  // 所在を変えてよい対象でなければ捨てる。
  expect(scopeOps([move({})], { subjects: [person] })).toEqual([]);
  const saved = scopeOps(
    [move({}), { op: "describe", target: person, text: "膝を擦りむいた。" }],
    { locate, subjects: [person] },
  );
  expect(stateOps(saved)).toEqual([
    { op: "describe", target: person, text: "膝を擦りむいた。" },
  ]);
});

test("原文の抜き出しに限る記述は、文末か句読点までの連続した箇所だけを通す", () => {
  const [wheel] = ids() as [string];
  const scope = {
    subjects: [wheel],
    excerpt: {
      target: wheel,
      source: "クマが体当たりしたため、羽根が折れて回らない",
    },
  };
  const state = (text: string): GmOp => ({
    op: "describe",
    target: wheel,
    text,
  });
  expect(scopeOps([state("羽根が折れて回らない")], scope)).toEqual([
    state("羽根が折れて回らない"),
  ]);
  for (const text of ["羽根", "羽根が外れた"])
    expect(() => scopeOps([state(text)], scope)).toThrow("原文のまま");
});

test("探索の操作は新しい場所にだけ付き、道は既知の隣の場所へ一つずつ張る", () => {
  const [place, from, yard, far, route] = ids() as [
    string,
    string,
    string,
    string,
    string,
  ];
  const scope = {
    texts: [route],
    explore: { place, from, neighbors: [yard], remaining: 1 },
  };
  const link = (to: string, text: string): GmOp => ({
    op: "describe",
    target: place,
    mark: "route",
    about: [to],
    text,
  });
  expect(
    scopeOps(
      [
        { op: "revise", id: route, text: "小道を抜ける" },
        // 接続元の一部の印が付いた説明は、接続元を指す。
        { op: "describe", target: place, mark: "part-of", text: "祠がある" },
        { op: "describe", target: place, mark: "place-series", text: "水車村" },
        link(yard, "戸を抜ける"),
        link(yard, "裏から回る"),
        link(far, "遠くへ続く"),
        { op: "describe", target: from, text: "接続元は変えない" },
      ],
      scope,
    ),
  ).toEqual([
    { op: "revise", id: route, text: "小道を抜ける" },
    {
      op: "describe",
      target: place,
      mark: "part-of",
      text: "祠がある",
      about: [from],
    },
    { op: "describe", target: place, mark: "place-series", text: "水車村" },
    link(yard, "戸を抜ける"),
  ]);
});

test("手持ちの品への呼称つきの改訂は、使って残る品の呼称として読む", () => {
  const [flask, bottles, kept] = ids() as [string, string, string];
  const items = [
    { id: flask, label: "水の入った革袋" },
    { id: bottles, label: "水の入った瓶", count: 3 },
    { id: kept, label: "油の入った壺", count: 2 },
  ];
  const ops = scopeOps(
    [
      { op: "revise", id: flask, text: "空の革袋" },
      { op: "revise", id: bottles, count: 2, text: "空の瓶" },
      // 個数のある品は、残る個数がなければ読まない。
      { op: "revise", id: kept, text: "空の壺" },
    ],
    { items },
  );
  expect(ops).toEqual([
    { op: "end", id: flask, label: "水の入った革袋", leaves: "空の革袋" },
    {
      op: "revise",
      id: bottles,
      count: 2,
      used: 1,
      label: "水の入った瓶",
      leaves: "空の瓶",
    },
  ]);
  expect(consumed(ops)).toEqual([
    { id: flask, label: "水の入った革袋", leaves: "空の革袋" },
    { id: bottles, label: "水の入った瓶", count: 1, leaves: "空の瓶" },
  ]);
});

test("使って変わる記録は、当事者とその持ち物に属する資料から決める", () => {
  const [actor, target, bystander, charm, cloak, ward] = ids() as string[];
  const [light, dust] = ids() as string[];
  const materials = [
    {
      node: { id: actor },
      states: [{ relationId: ward }, {}],
      belongings: { items: [{ id: cloak, label: "外套" }] },
    },
    {
      node: { id: target },
      states: [],
      belongings: { items: [{ id: charm }] },
    },
    // 資料に入った品に今付いている状態。
    { node: { id: charm }, states: [{ relationId: light }] },
    {
      node: { id: bystander },
      states: [{ relationId: dust }],
      belongings: { items: [{ id: randomUUID() }] },
    },
    { experiencedBy: actor },
  ];
  expect(usableRecords(materials, [actor!, target!]).sort()).toEqual(
    [cloak, charm, ward, light].sort(),
  );
  expect(usableRecords(materials, [])).toEqual([]);
});

test("使った品には使った後の状態を1件だけ足し、当事者の外の品への操作は捨てる", () => {
  const [charm, cloak, other, person] = ids() as string[];
  const ops: GmOp[] = [
    { op: "describe", target: charm!, text: "光は消えている", when: "used" },
    { op: "describe", target: charm!, text: "二つ目", when: "used" },
    { op: "describe", target: cloak!, text: "裂けている", about: [other!] },
    { op: "describe", target: other!, text: "外の品", when: "used" },
    { op: "describe", target: person!, text: "座っている" },
  ];
  const scoped = scopeOps(ops, { aids: [charm!, cloak!], subjects: [person!] });
  // 条件のない記述は、状態を付けてよい対象にだけ残す。
  expect(scoped).toEqual([ops[0], ops[4]]);
  // 行為が外れても残すのは、使うと変わるものだけ。
  expect(usedStates(scoped)).toEqual([ops[0]]);
});
