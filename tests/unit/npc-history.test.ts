import { expect, test, vi } from "vitest";
import {
  classifyNpcHistory,
  compactNpcTurnInput,
  npcPassKey,
  requestedRecheck,
  refusalLookup,
} from "../../packages/server/src/runtime/npc-history.js";
import { decisionSettings } from "../../packages/server/src/llm/config.js";

test("到着待ちの手番は報告当時との差分も比較し、同じ差分だけなら前回の判断を使える", () => {
  const key = (changes: object = {}) =>
    npcPassKey(
      JSON.stringify({
        status: { sessionId: "港", turn: 3 },
        needs: [{ active: false, remaining: 2 }],
        recentWork: [],
        completedWork: {
          priorResult: "visible-result-changed",
          changes: ["岸壁"],
        },
        ...changes,
      }),
    );
  expect(
    key({
      status: { sessionId: "港", turn: 5 },
      needs: [{ active: false, remaining: 1 }],
    }),
  ).toBe(key());
  expect(
    key({
      completedWork: {
        priorResult: "visible-result-changed",
        changes: ["船上"],
      },
    }),
  ).not.toBe(key());
  expect(key({ needs: [{ active: true, remaining: 0 }] })).not.toBe(key());
  expect(key({ recentWork: [{ retryBlocked: true }] })).not.toBe(key());
});

test("同じ報告への発言だけを再利用し、続きがあれば直前と再依頼を全文で照合する", async () => {
  const report = { question: "船の出る時刻", readId: "read", recordId: "1" };
  const statements = ["ありがとう", "今の時刻表を見直して", "待って"].map(
    (text, i) => ({ id: i + 2 + ".0", text }),
  );
  const decide = vi
    .fn()
    .mockResolvedValue(undefined)
    .mockResolvedValueOnce({ recheck0: 0, recheck1: 0.8, recheck2: 0.1 })
    .mockResolvedValueOnce({ recheck1: 0, recheck2: 0, recheck3: 0.9 });
  const model = {
    decision: decisionSettings({ LLM_DECISION_MODEL: "test" }),
    decide,
  };
  const first = {};
  expect(
    await requestedRecheck(report, statements, undefined, first, model),
  ).toBe(statements[1]);
  const same = {};
  expect(await requestedRecheck(report, statements, first, same, model)).toBe(
    statements[1],
  );
  expect(decide).toHaveBeenCalledTimes(1);
  statements.push({ id: "5.0", text: "やっぱり今の出航時刻を港で聞いて" });
  const next = {};
  expect(await requestedRecheck(report, statements, same, next, model)).toBe(
    statements[3],
  );
  expect(decide.mock.calls[1]![2].statements).toEqual(statements);
  expect(Object.keys(decide.mock.calls[1]![3])).toEqual([
    "recheck1",
    "recheck2",
    "recheck3",
  ]);
  const missing = {};
  expect(
    await requestedRecheck(
      { ...report, recordId: "6" },
      statements,
      next,
      missing,
      model,
    ),
  ).toBeUndefined();
  expect(Object.keys(decide.mock.calls[2]![3])).toHaveLength(4);
  expect(missing).toEqual({});
});

test("同じ結果と同じ記録の発言だけ参照に置き換える", () => {
  const viewer = { displayedTo: ["guest"], pendingFor: [] };
  const work = [
    { result: { resultAudience: viewer, dailySp: 2, state: "accepted" } },
    { rejected: "RETRY" },
    { result: { resultAudience: viewer, dailySp: 1, state: "accepted" } },
  ];
  const log = [
    { ref: "10.2", speaker: "guest", text: "門は閉じています" },
    { ref: "11.1", speaker: "guest", text: "別の入口を探します" },
    { ref: "12.1", speaker: "keeper", text: "門は閉じています" },
    { ref: "10.1", speaker: "guest", text: "前の発言の訂正です" },
  ];
  const requests = log.map(({ ref, speaker, text }) => ({
    ref,
    customerId: speaker,
    text,
  }));
  const entry = { actorId: "guest", input: "門は閉じています", result: null };
  const delta = {
    observed: [
      {
        recordId: "11",
        entries: [{ ...entry, input: "別の入口を探します" }],
      },
      { recordId: "12", entries: [entry] },
    ],
    previousTurn: { actions: [] },
  };
  const result = compactNpcTurnInput(
    work,
    log,
    [{ id: "10", payload: { entries: [entry, entry] } }],
    delta,
    requests,
  );
  expect(result.recentWork).toEqual([
    work[0],
    work[1],
    {
      result: {
        resultAudience: { sameAsRecentWork: 1 },
        dailySp: 1,
        state: "accepted",
      },
    },
  ]);
  expect(result.sessionLog).toEqual([
    { ref: "10.2", speaker: "guest" },
    { ref: "11.1", speaker: "guest" },
    log[2],
    log[3],
  ]);
  expect(result.reusedInput).toContain("1始まり");
  expect(result.customerStatements).toEqual([
    { ref: "10.2", customerId: "guest" },
    { ref: "11.1", customerId: "guest" },
    requests[2],
    requests[3],
  ]);
  expect(result.customerStatementReadme).toContain("1始まり");
  expect(work[2]?.result?.resultAudience).toEqual(viewer);
  expect(log[0]?.text).toBe(entry.input);
  expect(requests[0]?.text).toBe(entry.input);
});

test("長い手番差分の発言・結果と順序を保ち、内部属性だけを落とす", () => {
  const observed = Array.from({ length: 38 }, (_, i) => ({
    recordId: String(i + 1),
    actorId: "guest",
    comment: "本人に届いた注記",
    transition: {
      actorId: "guest",
      type: "turn-ended",
      at: i,
      publicActivity: true,
    },
    entries: [
      {
        actorId: "guest",
        input: "本人に届いた発言 " + i,
        applicationId: "request",
        result: {
          state: "accepted",
          outcome: "accepted",
          applicationId: "request",
          commitId: "internal",
          instantNpcs: i === 0 ? ["同行者"] : [],
        },
      },
    ],
  }));
  const { sinceLastTurn, reusedInput } = compactNpcTurnInput([], [], [], {
    observed,
    previousTurn: { actions: observed[0]!.entries },
    membership: { joined: ["guest"], left: [] },
    recordIds: new Set(["1"]),
  });
  const sent = JSON.parse(JSON.stringify(sinceLastTurn));
  expect(sent.recordIds).toBeUndefined();
  expect(sent.membership).toEqual({ joined: ["guest"], left: [] });
  expect(sent.observed).toEqual(
    observed.map(({ recordId, comment, transition, entries }, i) => ({
      recordId,
      comment,
      transition: {
        actorId: transition.actorId,
        type: transition.type,
        at: transition.at,
      },
      entries: [
        {
          actorId: "guest",
          input: entries[0]!.input,
          applicationId: "request",
          result: {
            state: "accepted",
            outcome: "accepted",
            ...(i === 0 && { instantNpcs: ["同行者"] }),
          },
        },
      ],
    })),
  );
  expect(sent.previousTurn.actions).toEqual(sent.observed[0].entries);
  expect(observed[0]?.entries[0]?.result.commitId).toBe("internal");
  expect(reusedInput).toBeUndefined();
});

test("発言の出所と訂正を残し、完全一致には判断を使わず、分類済みの組は再送しない", async () => {
  const rows = [
    "鍵は戻った",
    "鍵は戻った",
    "鍵は返ってきた",
    "訂正する。戻ったのは予備の鍵だ",
  ].map((input, i) => ({
    id: String(i + 1),
    payload: {
      entries: [
        {
          actorId: "keeper",
          input,
          result: { state: "accepted", instantNpcs: [] },
        },
      ],
    },
  }));
  const model = {
    decision: decisionSettings({ LLM_DECISION_MODEL: "fixture" }),
    decide: vi.fn(async () => ({ p0: 0.99, p1: 0.1 })),
  };
  const run = () => classifyNpcHistory(rows, "npc", undefined, model, "trial");
  const result = await run();
  expect(result.rows[1]?.payload.entries[0]).toMatchObject({ repeatOf: "1.0" });
  expect(result.rows[2]?.payload.entries[0]).toMatchObject({ repeatOf: "1.0" });
  expect(result.rows[3]?.payload.entries[0]?.input).toBe(
    rows[3]!.payload.entries[0]!.input,
  );
  await classifyNpcHistory(rows, "npc", result.comparisons, model, "next");
  expect(model.decide).toHaveBeenCalledTimes(1);
});

test("相手の最新の聞き直しは原文で渡し、次の発言が届けば過去の反復として扱う", async () => {
  const speech = (actorId: string, input: string) => ({
    actorId,
    input,
    result: { state: "accepted", instantNpcs: [] },
  });
  const question = speech("player", "台木は何本？");
  const again = speech("player", "聞き取れなかった。台木は何本？");
  const reply = speech("npc", "二本だよ。");
  const rows = [
    { id: "1", payload: { entries: [question, reply] } },
    { id: "2", payload: { entries: [again, reply] } },
  ];
  const model = {
    decision: decisionSettings({ LLM_DECISION_MODEL: "fixture" }),
    decide: vi.fn(async () => ({ p0: 0.81 })),
  };
  const first = await classifyNpcHistory(
    rows,
    "npc",
    undefined,
    model,
    "first",
  );
  expect(first.rows[1]?.payload.entries[0]).toEqual(again);
  expect(first.rows[1]?.payload.entries[1]).toMatchObject({ repeatOf: "1.1" });
  const next = await classifyNpcHistory(
    [
      ...rows,
      { id: "3", payload: { entries: [speech("other", "こんにちは")] } },
    ],
    "npc",
    first.comparisons,
    model,
    "next",
  );
  expect(next.rows[1]?.payload.entries[0]).toMatchObject({ repeatOf: "1.0" });
  expect(model.decide).toHaveBeenCalledTimes(1);
});

test("断られた操作と同じ内容は、ほかの操作が成立するまで出し直しと見なす", () => {
  const offer = { buyerId: "b", itemLabel: "豆", count: 10 };
  const say = { command: "say", mode: "nonverbal", text: "豆" };
  const refused = {
    input: { ...say, requestId: "1" },
    outcome: { code: "INVENTORY_CAPACITY_EXCEEDED", offer, succeeded: false },
  };
  const passed = {
    input: { command: "end-turn" },
    outcome: { succeeded: true },
  };
  const moved = { input: { command: "apply" }, outcome: { succeeded: true } };
  const repeat = refusalLookup([passed, refused]);
  const again = { ...say, requestId: "2" };
  // 新しい順。手番を渡しただけなら、同じ内容は出し直しになる。
  expect(repeat(again, offer)).toBe(refused.outcome);
  // 個数を変えた申し出と、ほかの操作が成立したあとの同じ申し出は受け付ける。
  expect(repeat(again, { ...offer, count: 5 })).toBeUndefined();
  expect(refusalLookup([moved, refused])(again, offer)).toBeUndefined();
  // 手番や世界の変化による拒否は、同じ内容で出し直せる。
  expect(
    refusalLookup([{ ...refused, outcome: { code: "WORLD_CHANGED", offer } }])(
      again,
      offer,
    ),
  ).toBeUndefined();
});

test("判定前に差し戻された物品生成は、作り方の文だけを変えても出し直しと見なす", () => {
  const make = (text: string, materials: object[] = []) => ({
    command: "apply",
    action: {
      type: "generate",
      plans: [
        {
          text,
          materials,
          operation: { type: "create", label: "布", count: 1, basis: text },
        },
      ],
    },
  });
  const returned = {
    input: { ...make("保管の布を手元に用意する"), requestId: "1" },
    outcome: { succeeded: false },
    result: {
      outcome: {
        reason: "ITEM_POLICY_REJECTED",
        message: "現物を確認できません",
        success: false,
      },
    },
  };
  const started = { input: { command: "start" }, outcome: { succeeded: true } };
  const observed = {
    input: { command: "observe" },
    outcome: { succeeded: true },
    result: {},
  };
  const reworded = make("作り置きの布を取り出して用意する");
  // セッションを始め直しただけでは、言い回しを変えた申請は同じ内容になる。理由は差し戻しの文。
  expect(refusalLookup([started, returned])(reworded)).toEqual({
    code: "ITEM_POLICY_REJECTED",
    reason: "現物を確認できません",
  });
  // 材料を変えた申請と、ほかの操作が成立したあとの申請は受け付ける。
  expect(
    refusalLookup([started, returned])(
      make("糸から布を織る", [{ id: "thread", count: 1 }]),
    ),
  ).toBeUndefined();
  expect(refusalLookup([observed, returned])(reworded)).toBeUndefined();
  // 出目で失敗した申請は差し戻しではなく、この検査では止めない。
  expect(
    refusalLookup([
      { ...returned, result: { outcome: { roll: 9, success: false } } },
    ])(reworded),
  ).toBeUndefined();
});

test("対象の記録から断られた消費は、記録が変わらない間だけ、別の操作が成立しても出し直しと見なす", () => {
  const use = (text: string, op: object = {}) => ({
    command: "apply",
    action: {
      type: "direct",
      text,
      operations: [
        { type: "consume", id: "nuts", count: 1, onSelf: true, ...op },
      ],
    },
  });
  const outcome = {
    code: "JUDGMENT_UNAVAILABLE",
    reason: "量が不明",
    basis: "x",
  };
  const refused = { input: { ...use("かじる"), requestId: "1" }, outcome };
  const moved = { input: { command: "apply" }, outcome: { succeeded: true } };
  const repeat = refusalLookup([moved, refused], [refused]);
  expect(repeat(use("噛み割る"))).toBe(outcome);
  expect(
    repeat(use("噛み割る", { use: { satisfies: ["need"] } })),
  ).toBeUndefined();
  expect(refusalLookup([refused])(use("かじる"))).toBeUndefined();
  // 場所の供給を選んだ文はサーバーが作るので、文が違えば別の供給になる。
  const drink = {
    ...refused,
    input: use("飲み水を飲む", { count: undefined }),
  };
  const supply = refusalLookup([], [drink]);
  expect(supply(use("飲み水を飲む", { count: undefined }))).toBe(outcome);
  expect(supply(use("食事をとる", { count: undefined }))).toBeUndefined();
});
