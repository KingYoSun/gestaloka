import { describe, expect, test } from "vitest";
import { z } from "zod";
import { PlayRequestReport } from "@gestaloka/contracts";
import { derivedId } from "@gestaloka/server/world";
import {
  comparePlayRequest,
  type JudgedTrace,
  type PlayRequestFacts,
} from "../../packages/server/src/runtime/play-request.js";

// 架空の申請。申請者の行動が予約Bを1回進め、1回分の報酬2個を受け取った。
const id = "00000000-0000-4000-8000-000000000001",
  a = "00000000-0000-4000-8000-00000000000a",
  b = "00000000-0000-4000-8000-00000000000b",
  owner = "00000000-0000-4000-8000-0000000000f1",
  actor = "00000000-0000-4000-8000-0000000000f2",
  escrow = "00000000-0000-4000-8000-0000000000e1",
  coin = "00000000-0000-4000-8000-0000000000c1";
const reward = derivedId(id + ":reward");
const base: PlayRequestFacts = {
  worldId: "00000000-0000-4000-8000-0000000000d1",
  id,
  request: {
    id,
    command: "update",
    actor_id: actor,
    received_at: new Date("2026-12-26T00:00:00Z"),
    state: "accepted",
    recovered: false,
    commit_id: id,
    spent: 1,
    charged: 1,
    success: true,
    reviewed: null,
    rolled: true,
    selected: 1,
    arrival: false,
    deposit: null,
    advanced: { counted: true, reservationId: b, requirement: 0, provided: 1 },
    provision: null,
    withdrawn: null,
    say: false,
    appearance: null,
  },
  reservations: [
    {
      id: b,
      actor_id: owner,
      requirements: [{ count: 3, provided: 1 }],
      reward: {
        count: 2,
        remaining: 6,
        label: "銀貨",
        itemId: coin,
        heldBy: owner,
        escrowId: escrow,
      },
    },
  ],
  notices: [],
  receipts: new Set([id, reward]),
  holds: new Map([[escrow, 6]]),
  heldItems: new Map([[escrow, coin]]),
  changing: false,
};
const create = { reservationId: id, reward: 2 };
const noticed = (
  at: string,
  reward: PlayRequestFacts["notices"][number]["reward"] = null,
  returned: number | null = null,
) => ({ id: derivedId(at + ":notice"), reward, returned });
type SavedRun = JudgedTrace["payment"]["savedRun"];
const traced = (
  kind: JudgedTrace["kind"],
  savedRun: SavedRun = "unrecorded",
  from: string | null = null,
): JudgedTrace => ({
  kind,
  candidates: [],
  selection: { by: "none", number: null },
  // 版をまたいだ記録だけは、加算の有無も分からない。
  count: {
    status: kind === "missing" ? "unknown" : "not_counted",
    asSelected: null,
  },
  payment: { savedRun, receipt: "absent", from },
  ...(kind === "create" && { create }),
});
// 候補は2件で、照合で2番を選んだ。
const trace = (
  target: string,
  savedRun: SavedRun = "created",
  from: string | null = savedRun === "created" ? b : null,
): JudgedTrace => ({
  ...traced("candidates", savedRun, from),
  candidates: [escrow, target].map((reservationId, index) => ({
    number: index + 1,
    reservationId,
    requirement: 0,
    fit: "match",
  })),
  selection: { by: "judgment", number: 2 },
});
const compare = (
  change: Partial<PlayRequestFacts> = {},
  request: Partial<PlayRequestFacts["request"]> = {},
) => {
  const report = comparePlayRequest({
    ...base,
    ...change,
    request: { ...base.request, ...request },
  });
  return {
    report,
    verdicts: Object.fromEntries(
      report.checks.map((c) => [c.item, c.reason ?? c.verdict]),
    ),
    basis: Object.fromEntries(report.checks.map((c) => [c.item, c.basis])),
  };
};

describe("要求IDの照合（#1750）", () => {
  test("判定の対象がAで、加算と支払いがどちらもBなら、B同士が一致しても両方を不一致とする", () => {
    expect(compare({ trace: trace(b) }).verdicts).toMatchObject({
      counted: "match",
      payment: "match",
      payer: "match",
    });
    const { report, verdicts } = compare({ trace: trace(a) });
    expect(verdicts).toMatchObject({
      counted: "mismatch",
      payment: "match",
      payer: "mismatch",
    });
    expect(
      report.reservations.map(({ reservationId, roles }) => [
        reservationId,
        roles,
      ]),
    ).toEqual([
      [a, ["target"]],
      [b, ["counted"]],
    ]);
    // 対象の記録がなければ、加算先と支払い元が同じでも、対象と一致したことにしない。
    expect(compare().verdicts).toMatchObject({
      counted: "not-recorded",
      payer: "not-recorded",
    });
    // 加算先・一致の不明・支払い元の不明を、根拠の文で読み分けられる。加算も不明な申請とは分かれる。
    const known = compare({ trace: traced("missing") });
    expect(known.verdicts.payment).toBe("match");
    expect(known.basis).toMatchObject({
      counted: `予約${b}の要件0に加算しました。この判定に使った候補を確認できず、判定の対象と一致するかは不明です`,
      payment: expect.stringContaining(
        "世界の控えはあり。回数も数えています。どの予約から払ったかは不明です",
      ),
      payer:
        "支払い元は直接の記録がなく、分かりません。判定の対象は確認できません",
      escrow: expect.stringContaining("この予約から払ったかは不明です"),
    });
    const unclear = compare(
      { trace: traced("missing"), reservations: [] },
      { recovered: true, advanced: null },
    );
    expect(unclear.verdicts.payment).toBe("not-recorded");
    expect(unclear.basis.counted).toBe("回数を数えたかの記録がありません");
    // 同じ予約でも、要件の番号が違えば不一致とする。
    expect(
      compare(
        { trace: trace(b) },
        { advanced: { ...base.request.advanced!, requirement: 1 } },
      ).verdicts.counted,
    ).toBe("mismatch");
  });

  test.each([
    // 保存した回, 控え, 支払いの判定, 支払い元の判定
    ["failed", "present", "not-recorded", "not-recorded"],
    ["empty", "present", "not-recorded", "not-recorded"],
    ["none", "present", "not-recorded", "not-recorded"],
    ["reused", "present", "match", "not-recorded"],
    ["failed", "absent", "mismatch", "not-applicable"],
    ["empty", "absent", "not-applicable", "not-applicable"],
    ["none", "absent", "not-applicable", "not-applicable"],
    ["created", "absent", "mismatch", "not-applicable"],
    ["failed", "unavailable", "read-failed", "read-failed"],
  ] as const)(
    "保存した回の支払いが %s、世界の控えが %s なら、両方を残して支払い元を推定しない",
    (savedRun, receipt, payment, payer) => {
      const { report, verdicts, basis } = compare({
        // 候補は1件だけでも、支払い元の根拠にしない。
        trace: trace(a, savedRun, null),
        receipts:
          receipt === "unavailable"
            ? undefined
            : new Set(receipt === "present" ? [id, reward] : [id]),
      });
      expect(report.payment).toEqual({ savedRun, receipt, from: null });
      expect(verdicts).toMatchObject({ payment, payer });
      // 支払い元の候補として、予約のIDを根拠の文に出さない。
      expect(basis.payment).not.toMatch(new RegExp(`${a}|${b}`));
      if (receipt === "present") {
        expect(basis.payer).toContain("分かりません");
        expect(verdicts.counted).toBe("mismatch");
      }
    },
  );

  test("支払いの記録がない版では、予約に残る報酬から未払いを見分け、残っていなければ不明とする", () => {
    const unpaid = { receipts: new Set([id]) };
    const row = base.reservations[0]!;
    const verdict = (change: Partial<typeof row>) =>
      compare({ ...unpaid, reservations: [{ ...row, ...change }] }).verdicts
        .payment;
    expect(verdict({})).toBe("mismatch");
    expect(verdict({ reward: null })).toBe("not-applicable");
    expect(verdict({ actor_id: actor })).toBe("not-applicable");
    expect(verdict({ reward: { ...row.reward!, remaining: 0 } })).toBe(
      "not-recorded",
    );
    expect(compare({ ...unpaid, reservations: [] }).verdicts.payment).toBe(
      "removed",
    );
  });

  test("手番の終了後に回収した申請は、選んだ候補があるときだけ未加算を不一致とする", () => {
    const recovered = { recovered: true, advanced: null };
    const judged = { trace: trace(a, "none") };
    const counted = (request: Partial<PlayRequestFacts["request"]>) =>
      compare(judged, { ...recovered, ...request }).verdicts.counted;
    expect(counted({ selected: 1 })).toBe("mismatch");
    expect(counted({ selected: null })).toBe("not-applicable");
    expect(counted({ success: false })).toBe("not-applicable");
    // 候補の記録があっても、一致した番号・出目・世界の確定記録がそろわなければ、数え漏れとしない。
    expect(counted({ selected: -1 })).toBe("not-recorded");
    expect(counted({ rolled: false })).toBe("not-applicable");
    for (const [receipts, changing, reason] of [
      [new Set<string>(), false, "not-recorded"],
      [new Set<string>(), true, "changing"],
      [undefined, false, "read-failed"],
    ] as const) {
      const { verdicts, basis } = compare(
        { ...judged, receipts, changing },
        recovered,
      );
      expect(verdicts.counted).toBe(reason);
      expect(basis.counted).not.toContain("世界の確定記録もあります");
      expect(basis.counted!.includes("不一致かどうかは判断できません")).toBe(
        changing,
      );
    }
    // 支払いの控えがあれば、払ったのに数えていないことを別に示す。
    expect(compare(judged, recovered).verdicts.payment).toBe("mismatch");
    // 加算の有無も記録にない申請は、番号や控えがあっても、数えていないとは示さない。
    for (const old of [{}, { trace: traced("missing") }])
      for (const receipts of [new Set([id, reward]), new Set([id])]) {
        const { report, verdicts } = compare({ ...old, receipts }, recovered);
        expect(verdicts).toMatchObject({
          counted: "not-recorded",
          progress: "not-recorded",
          payment: "not-recorded",
        });
        expect(report.request).toMatchObject({ trace: "missing", selected: 1 });
        expect(report.payment).toEqual({
          savedRun: "unrecorded",
          receipt: receipts.has(reward) ? "present" : "absent",
          from: null,
        });
      }
    // 応答に加算なしとあれば数えていないと分かるが、候補の有無は不明のまま残す。
    const uncounted = compare(
      { trace: traced("missing", "none"), receipts: new Set([id]) },
      { advanced: { counted: false } },
    );
    expect(uncounted.verdicts).toMatchObject({
      counted: "not-applicable",
      payment: "not-applicable",
    });
    expect(uncounted.report).toMatchObject({
      request: { trace: "missing" },
      payment: { savedRun: "none" },
    });
    // 予約を作る申請だったかは、記録か取り置きの確定がなければ決めつけない。
    const quiet = {
      receipts: new Set([id]),
      reservations: [],
      holds: new Map(),
    };
    expect(compare(quiet, recovered).verdicts.reservation).toBe("not-recorded");
    expect(
      compare(
        {
          ...quiet,
          trace: traced("create"),
        },
        { ...recovered, selected: -1 },
      ).verdicts,
    ).toMatchObject({ reservation: "mismatch", counted: "not-applicable" });
  });

  test("候補や作る判定の記録だけでは、新しい予約を作ったとも、作っていないとも示さない", () => {
    const recovered = { recovered: true, advanced: null, selected: 2 };
    const seen = (
      judged: JudgedTrace | undefined,
      change: Partial<PlayRequestFacts> = {},
      request: Partial<PlayRequestFacts["request"]> = {},
    ) => {
      const { report, verdicts } = compare(
        {
          receipts: new Set([id]),
          reservations: [],
          holds: new Map(),
          trace: judged,
          ...change,
        },
        { ...recovered, ...request },
      );
      return {
        counted: verdicts.counted,
        reservation: verdicts.reservation,
        trace: report.request.trace,
        roles: report.reservations.map((r) => [r.reservationId, ...r.roles]),
      };
    };
    const unknown = { reservation: "not-recorded", roles: [] };
    for (const kind of ["none", "unsearched"] as const)
      expect(seen(traced(kind))).toEqual({
        ...unknown,
        counted: "not-applicable",
        trace: kind,
      });
    expect(seen(trace(a, "none"))).toEqual({
      reservation: "not-recorded",
      counted: "mismatch",
      trace: "candidates",
      roles: [[a, "target"]],
    });
    for (const judged of [undefined, traced("missing")])
      expect(seen(judged)).toEqual({
        ...unknown,
        counted: "not-recorded",
        trace: "missing",
      });
    // 作る判定だけでは、作った予約として示さない。行・終了通知・成立か解除の控えのどれかで示す。
    const planned = traced("create", "none");
    expect(seen(planned)).toMatchObject({ reservation: "mismatch", roles: [] });
    for (const change of [
      { reservations: [{ ...base.reservations[0]!, id }] },
      { notices: [noticed(id)] },
      { receipts: new Set([id, derivedId(id + ":arrival")]) },
      { receipts: new Set([id, derivedId(id + ":release")]) },
    ])
      expect(seen(planned, change)).toMatchObject({
        reservation: "match",
        roles: [[id, "created"]],
      });
    // 世界の控えがなければ、作る判定が世界に確定したとは示さない。
    const none = new Set<string>();
    expect(seen(planned, { receipts: none }).reservation).toBe("not-recorded");
    expect(seen(planned, { receipts: none, changing: true }).reservation).toBe(
      "changing",
    );
    expect(seen(planned, { receipts: undefined }).reservation).toBe(
      "read-failed",
    );
    const waiting = { recovered: false, state: "receiving" };
    expect(seen(planned, {}, waiting)).toMatchObject(unknown);
    // 対応の記録がなければ、予約を作らない申請だったとも示さない。
    for (const [judged, told] of [
      [traced("unsearched"), "予約を作らない申請です"],
      [traced("missing"), "予約を作る申請だったかの記録もありません"],
      [undefined, "予約を作る申請だったかの記録もありません"],
    ] as const)
      expect(compare({ trace: judged }).basis.reservation).toContain(told);
    // 判定に失敗した申請は、予約を作らない。
    expect(seen(planned, {}, { success: false })).toMatchObject({
      reservation: "not-applicable",
      roles: [],
    });
    // 作る申請が別の予約も進めるときは、kind がどちらでも、作る判定と数える対象を別々に見る。
    for (const kind of ["create", "candidates"] as const) {
      const both = { ...trace(a, "none"), kind, create };
      expect(seen(both)).toMatchObject({
        reservation: "mismatch",
        counted: "mismatch",
        roles: [[a, "target"]],
      });
      expect(
        seen(both, { reservations: [{ ...base.reservations[0]!, id }] }),
      ).toMatchObject({
        reservation: "match",
        roles: expect.arrayContaining([
          [a, "target"],
          [id, "created"],
        ]) as unknown,
      });
      // 照合で一致した番号が応答になければ、指定や作る判定だけで数え漏れとしない。
      expect(seen(both, {}, { selected: -1 })).toMatchObject({
        reservation: "mismatch",
        counted: "not-recorded",
        roles: [[a, "target"]],
      });
    }
  });

  test("作った予約と取り置きは、終わり方の記録があるときだけ正常とし、残っていないだけでは異常としない", () => {
    const made = { advanced: null, arrival: true };
    const gone = {
      reservations: [],
      receipts: new Set([id, derivedId(id + ":escrow-commit")]),
      holds: new Map<string, number>(),
    };
    const verdicts = (change: Partial<PlayRequestFacts>) =>
      compare({ ...gone, ...change }, made).verdicts;
    expect(verdicts({})).toMatchObject({
      reservation: "removed",
      escrow: "removed",
    });
    expect(
      verdicts({ holds: new Map([[derivedId(id + ":escrow"), 8]]) }).escrow,
    ).toBe("mismatch");
    // 途中の段で取り下げた。前の段の成立ではなく、最後の段の終わり方を示す。
    const next = derivedId(id + ":next");
    const released = compare(
      {
        ...gone,
        receipts: new Set([
          ...gone.receipts,
          derivedId(id + ":arrival"),
          derivedId(next + ":release"),
        ]),
        notices: [noticed(next, "released", 2)],
      },
      made,
    );
    expect(released.report.reservations).toMatchObject([
      { reservationId: id, roles: ["created"], state: "released" },
    ]);
    expect(released.verdicts).toMatchObject({
      reservation: "match",
      escrow: "match",
    });
    // 取り置きを解いた確定があり、予約の行の削除だけが残っている。処理中の印がなければ、止まった不一致とする。
    const halted = {
      holds: new Map(),
      receipts: new Set([id, reward, derivedId(b + ":release")]),
    };
    expect(compare(halted).verdicts.escrow).toBe("mismatch");
    expect(compare(halted).basis.escrow).toContain("解除が確定済み");
    expect(compare({ ...halted, changing: true }).verdicts.escrow).toBe(
      "changing",
    );
  });

  test("終わった予約の払い残しは、解いた確定と個数の記録がそろうときだけ一致とし、取り置きがないことから返却と決めない", () => {
    const next = derivedId(id + ":next");
    const arrival = derivedId(next + ":arrival"),
      release = derivedId(next + ":release");
    const made = {
      advanced: null,
      arrival: true,
      deposit: { itemId: coin, remaining: 4 },
    };
    const escrow = (
      commits: string[],
      notice?: ReturnType<typeof noticed>,
      change: Partial<PlayRequestFacts> = {},
      request: Partial<PlayRequestFacts["request"]> = made,
    ) => {
      const { report } = compare(
        {
          reservations: [],
          holds: new Map(),
          receipts: new Set([id, derivedId(id + ":escrow-commit"), ...commits]),
          notices: notice ? [notice] : [],
          ...change,
        },
        request,
      );
      const found = report.checks.filter(({ item }) => item === "escrow");
      expect(found).toHaveLength(1);
      return [found[0]!.reason ?? found[0]!.verdict, found[0]!.basis];
    };
    const released = noticed(next, "released", 2);
    expect(escrow([arrival], released)).toEqual([
      "match",
      "予約は終わり、払わなかった報酬の取り置きを、成立と同じ確定で解いています。解いた個数は、通知の記録で2個。予約を作ったときの取り置きは4個",
    ]);
    expect(escrow([release], released)).toEqual([
      "match",
      expect.stringContaining("取りやめと同じ確定で解いています"),
    ]);
    // 払い切った予約を、返したものと同じに示さない。
    for (const [notice, freed] of [
      [noticed(next, "none"), false],
      // 処理の控えがない旧記録でも、成立の確定が取り置きを解いていなければ、残りはなかった。
      [noticed(next), false],
    ] as const)
      expect(escrow([arrival], notice, { freed })).toEqual([
        "match",
        "予約は終わり、払わずに残った報酬はありません",
      ]);
    // 前の処理が確定した成立は、確定記録で解いたと分かるときだけ返却とする。
    const retried = noticed(next, "unknown", 2);
    expect(escrow([arrival], retried, { freed: true })[0]).toBe("match");
    for (const [commits, notice, freed, reason] of [
      [[arrival], retried, "not-recorded", "not-recorded"],
      [[arrival], retried, "read-failed", "read-failed"],
      // 通知の文だけでは、解いたと決めない。
      [[arrival], noticed(next, null, 2), "not-recorded", "not-recorded"],
      // 確定記録が残っていない。
      [[], released, undefined, "removed"],
      // 通知が残っておらず、最後の段だったかも分からない。
      [[arrival], undefined, false, "removed"],
      // 次の段へ引き継いだ後の記録がない。
      [[arrival], noticed(next, "carried"), false, "removed"],
    ] as const)
      expect(escrow([...commits], notice, { freed })).toEqual([
        reason,
        expect.stringContaining("確かめられる記録がありません"),
      ]);
    // 解いたことは分かっても、個数の記録がなければ判定不能とする。
    for (const [notice, reason] of [
      [undefined, "removed"],
      [noticed(next, "unknown"), "not-recorded"],
    ] as const)
      expect(escrow([arrival], notice, { freed: true })).toEqual([
        reason,
        expect.stringContaining("解いた個数は記録がなく、分かりません"),
      ]);
    // 預けた個数より多くは返せない。処理の途中なら不一致にしない。
    const more = noticed(next, "released", 5);
    expect(escrow([arrival], more)[0]).toBe("mismatch");
    expect(escrow([arrival], more, { changing: true })[0]).toBe("changing");
    expect(escrow([], released, { receipts: undefined })[0]).toBe(
      "read-failed",
    );
    // 予約を進めた申請でも同じに示し、判定の対象と数えた予約が同じなら一度だけ出す。
    const helped = (notice: ReturnType<typeof noticed>, payer = trace(b)) =>
      escrow(
        [derivedId(b + ":arrival")],
        notice,
        {
          trace: payer,
          receipts: new Set([id, reward, derivedId(b + ":arrival")]),
        },
        {},
      );
    expect(helped(noticed(b, "released", 2))).toEqual([
      "match",
      expect.not.stringContaining("予約を作ったときの取り置き"),
    ]);
    expect(helped(noticed(b, "none"))[0]).toBe("not-applicable");
    expect(helped(noticed(b, "unknown", 2))[0]).toBe("not-recorded");
    expect(helped(noticed(b))[0]).toBe("not-recorded");
    // 判定の対象の後の段を数えていても、同じ予約の返却は一度だけ出す。
    const later = derivedId(b + ":next");
    const { report } = compare(
      {
        reservations: [],
        holds: new Map(),
        receipts: new Set([id, reward, derivedId(later + ":arrival")]),
        notices: [noticed(later, "released", 2)],
        trace: trace(b),
      },
      { advanced: { ...base.request.advanced!, reservationId: later } },
    );
    expect(report.checks.filter(({ item }) => item === "escrow")).toMatchObject(
      [{ reservationId: b, verdict: "match" }],
    );
    // 作った予約が終わり、進めた別の予約が残る申請は、それぞれの取り置きを示す。
    const both = compare(
      {
        receipts: new Set([
          id,
          reward,
          derivedId(id + ":escrow-commit"),
          arrival,
        ]),
        notices: [released],
        trace: trace(b),
      },
      { arrival: true, deposit: made.deposit },
    );
    expect(
      both.report.checks.filter(({ item }) => item === "escrow"),
    ).toMatchObject([
      { reservationId: b, verdict: "match" },
      { reservationId: id, basis: expect.stringContaining("記録で2個") },
    ]);
    // 報酬のない予約の終わりには、返却の判定を出さない。
    expect(helped(noticed(b), trace(b, "none"))[0]).toBe("not-applicable");
  });

  test("取り置きの個数が合っても、品が違えば不一致、品を確かめられなければ判定不能とする", () => {
    const row = base.reservations[0]!;
    const other = "00000000-0000-4000-8000-0000000000c2";
    // 予約の行に品の記録がない、架空の旧記録。
    const unnamed = {
      reservations: [{ ...row, reward: { ...row.reward!, itemId: undefined } }],
    } as unknown as Partial<PlayRequestFacts>;
    const held = (count: number, item: string | null) => ({
      holds: new Map([[escrow, count]]),
      heldItems: new Map([[escrow, item]]),
    });
    const gone = { holds: new Map(), heldItems: new Map() };
    const paidOut = {
      reservations: [{ ...row, reward: { ...row.reward!, remaining: 0 } }],
    } as unknown as Partial<PlayRequestFacts>;
    const [different, unnamable] = ["品と違います", "同じ品かを確かめられ"];
    for (const [change, verdict, told] of [
      [held(6, coin), "match", undefined],
      [held(6, other), "mismatch", different],
      [{ ...held(6, other), changing: true }, "changing", different],
      [held(5, coin), "mismatch", undefined],
      [held(5, other), "mismatch", different],
      [held(6, null), "not-recorded", unnamable],
      // 個数も違えば、判定不能のまま、個数の差を根拠に残す。
      [held(5, null), "not-recorded", unnamable],
      [unnamed, "not-recorded", unnamable],
      [{ ...unnamed, ...held(5, coin) }, "not-recorded", unnamable],
      // 取り置き自体がなければ、品の不一致とも判定不能とも示さない。
      [gone, "mismatch", undefined],
      [{ ...unnamed, ...gone }, "mismatch", undefined],
      // 全額を払うと、取り置きは残らず、残額も0個になる。
      [{ ...paidOut, ...gone }, "match", undefined],
      [{ holds: undefined, heldItems: new Map() }, "read-failed", undefined],
    ] as const) {
      const { report, verdicts, basis } = compare(change);
      expect(verdicts.escrow).toBe(verdict);
      for (const text of [different, unnamable])
        expect(basis.escrow!.includes(text)).toBe(text === told);
      if (change.holds)
        expect(basis.escrow).toContain(
          `世界の取り置きは${change.holds.get(escrow) ?? 0}個`,
        );
      expect(report.missing).toEqual(
        ["match", "mismatch"].includes(verdict)
          ? expect.not.arrayContaining([
              expect.objectContaining({ item: `escrow:${b}` }),
            ])
          : expect.arrayContaining([{ item: `escrow:${b}`, reason: verdict }]),
      );
      for (const hidden of [coin, other, escrow, "銀貨"])
        expect(JSON.stringify(report)).not.toContain(hidden);
    }
  });

  test("結果の保存前・処理中・読み取り失敗を、不一致や控えなしと区別する", () => {
    const unsaved = (changing: boolean) =>
      compare(
        { receipts: new Set([id]), reservations: [], changing },
        { state: null, spent: null, advanced: null, recovered: null },
      );
    const pending = unsaved(true);
    expect(pending.report.request).toMatchObject({
      state: "unfinished",
      world: "present",
    });
    expect(pending.report.payment.receipt).toBe("pending");
    expect(new Set(Object.values(pending.verdicts))).toEqual(
      new Set(["changing", "not-applicable"]),
    );
    // 処理中の印がなければ、処理の途中とは示さない。
    const stopped = unsaved(false);
    expect(stopped.report.request).toMatchObject({
      state: "unfinished",
      world: "present",
    });
    expect(stopped.report.payment.receipt).toBe("absent");
    expect(new Set(Object.values(stopped.verdicts))).toEqual(
      new Set(["not-recorded", "not-applicable"]),
    );
    expect(stopped.basis.result).toBe(
      "世界の確定記録があります。申請結果は未保存です。同じ要求ID・同じ内容での再送や、手番終了後の精算で保存される場合があります。今回が対象かどうかは、この照会では分かりません",
    );
    expect(pending.basis.result).toContain(stopped.basis.result);
    // システムが作った申請は、再送する人も精算の対象になる計画もない。
    const system = compare(
      { receipts: new Set([id]), reservations: [] },
      { command: null, state: null, spent: null, advanced: null },
    );
    expect(system.report.request).toMatchObject({
      command: null,
      state: "unfinished",
      world: "present",
    });
    expect(system.verdicts.result).toBe("not-recorded");
    expect(system.basis.result).toBe(
      "世界の確定記録があります。コマンドの記録がなく、未保存の申請結果が今後保存されるかは分かりません",
    );
    const mismatch = { receipts: new Set<string>(), holds: new Map() };
    expect(compare(mismatch).verdicts).toMatchObject({
      result: "mismatch",
      escrow: "mismatch",
    });
    const changing = compare({ ...mismatch, changing: true });
    expect(changing.verdicts).toMatchObject({
      result: "changing",
      escrow: "changing",
      payment: "changing",
    });
    expect(changing.report.missing).toContainEqual({
      item: `escrow:${b}`,
      reason: "changing",
    });
    const unread = compare({ receipts: undefined, holds: undefined });
    expect(unread.report).toMatchObject({
      completeness: "partial",
      request: { world: "unavailable" },
      payment: { receipt: "unavailable" },
    });
    expect(unread.report.reservations[0]!.reward).toEqual({
      each: 2,
      remaining: 6,
      held: null,
    });
    expect(unread.verdicts).toMatchObject({
      result: "read-failed",
      sp: "match",
      progress: "match",
      escrow: "read-failed",
    });
  });

  test("承認待ちと取り消しは、世界の確定記録と分けて示す", () => {
    const receiving = { state: "receiving", advanced: null, commit_id: null };
    expect(
      compare({ receipts: new Set(), reservations: [] }, receiving).verdicts,
    ).toMatchObject({
      result: "not-applicable",
      reservation: "not-applicable",
    });
    // 承認されると要求IDの予約ができるが、申請の結果は承認待ちのまま残る。
    const approved = compare(
      {
        receipts: new Set([id]),
        reservations: [{ ...base.reservations[0]!, id }],
      },
      receiving,
    );
    expect(approved.verdicts).toMatchObject({
      result: "not-applicable",
      reservation: "match",
      escrow: "match",
    });
    // 予約の記録があれば、世界を読めなくても、操作名によらず作った予約として示す。
    const own = { ...base.reservations[0]!, id };
    const seen: Partial<PlayRequestFacts>[] = [
      { reservations: [own] },
      { reservations: [], notices: [noticed(id)] },
    ];
    for (const command of ["update", "companion-request", null])
      for (const state of ["receiving", "pending"]) {
        const status = { ...receiving, state, command };
        for (const change of [
          ...seen.flatMap((facts) => [
            { ...facts, receipts: new Set([id]) },
            { ...facts, receipts: undefined, holds: undefined },
          ]),
          ...[":arrival", ":release"].map((step) => ({
            reservations: [],
            receipts: new Set([id, derivedId(id + step)]),
          })),
        ]) {
          const { report, verdicts } = compare(change, status);
          expect(verdicts.reservation).toBe("match");
          expect(verdicts.result).toBe(
            change.receipts ? "not-applicable" : "read-failed",
          );
          expect(report.reservations).toMatchObject([
            { reservationId: id, roles: ["created"] },
          ]);
        }
        // 予約の記録がなければ、世界の確定だけで作ったとは示さない。
        const none = (change: Partial<PlayRequestFacts>) => {
          const { report, verdicts } = compare(
            { reservations: [], ...change },
            status,
          );
          expect(report.reservations).toEqual([]);
          return verdicts.reservation;
        };
        const other = command === "companion-request";
        const receipts = new Set([id]);
        expect(none({ receipts })).toBe(
          other ? "not-applicable" : "not-recorded",
        );
        expect(none({ receipts, changing: true })).toBe(
          other ? "not-applicable" : "changing",
        );
        expect(none({ receipts: new Set() })).toBe("not-applicable");
        expect(none({ receipts: undefined, holds: undefined })).toBe(
          "read-failed",
        );
      }
    const cancelled = { state: "cancelled", advanced: null, commit_id: null };
    expect(
      compare({ receipts: new Set(), reservations: [] }, cancelled).verdicts
        .result,
    ).toBe("match");
    expect(compare({}, cancelled).verdicts.result).toBe("mismatch");
    // SPを戻していない取り消し。
    expect(
      compare({ receipts: new Set() }, { ...cancelled, spent: 0 }).verdicts.sp,
    ).toBe("mismatch");
  });
});

describe("品の提供", () => {
  type Provision = NonNullable<PlayRequestFacts["request"]["provision"]>;
  const stage = derivedId(`blueprint:${b}:craft`);
  const provide = (
    provision: Partial<Provision> = {},
    change: Partial<PlayRequestFacts> = {},
    request: Partial<PlayRequestFacts["request"]> = {},
  ) =>
    compare(
      { receipts: new Set([id]), ...change },
      {
        command: "provide",
        state: "saved",
        commit_id: null,
        success: null,
        selected: -1,
        advanced: null,
        provision: {
          reservationId: b,
          commit: null,
          conflict: false,
          paid: true,
          requirements: [{ count: 3, provided: 1 }],
          mode: null,
          added: null,
          ...provision,
        },
        ...request,
      },
    );

  test("提供と同じ確定で払った報酬は、控えがなくても支払い済みで、支払い元を示す", () => {
    const { report, verdicts } = provide();
    expect(verdicts).toEqual({
      result: "match",
      sp: "match",
      counted: "not-applicable",
      progress: "match",
      payment: "match",
      payer: "not-applicable",
      reservation: "not-applicable",
      escrow: "match",
      provision: "match",
    });
    expect(report).toMatchObject({
      request: { judgment: "none", world: "present" },
      payment: { savedRun: "same-commit", receipt: "not-separate", from: b },
      reservations: [{ reservationId: b, roles: ["specified"] }],
    });
    // 予約が終わった後も、支払いは提供の処理記録で分かる。
    expect(
      provide({ requirements: null }, { reservations: [] }).verdicts,
    ).toMatchObject({ payment: "match", progress: "removed" });
    expect(provide({}, { receipts: new Set() }).verdicts).toMatchObject({
      result: "mismatch",
      payment: "mismatch",
    });
    expect(provide({}, { receipts: undefined }).verdicts).toMatchObject({
      result: "read-failed",
      payment: "read-failed",
    });
  });

  test("支払いの記録がない提供は、控えがないことではなく、提供先の予約から理由を分ける", () => {
    const row = base.reservations[0]!;
    const unpaid = (reservations: PlayRequestFacts["reservations"]) =>
      provide({ paid: false }, { reservations });
    expect(unpaid([{ ...row, reward: null }]).verdicts.payment).toBe(
      "not-applicable",
    );
    expect(unpaid([{ ...row, actor_id: actor }]).verdicts.payment).toBe(
      "not-applicable",
    );
    expect(
      unpaid([{ ...row, reward: { ...row.reward!, remaining: 0 } }]).verdicts
        .payment,
    ).toBe("not-recorded");
    expect(unpaid([row]).verdicts.payment).toBe("mismatch");
    const gone = unpaid([]);
    expect(gone.verdicts.payment).toBe("removed");
    expect(gone.report.payment).toEqual({
      savedRun: "unrecorded",
      receipt: "not-separate",
      from: null,
    });
  });

  test("段階の確定は、完成させた提供にだけ結び付ける", () => {
    const quest = { mode: "craft", paid: false };
    const done = { reservations: [], receipts: new Set([id, stage]) };
    const middle = provide(quest, done);
    expect(middle.report.request.world).toBe("present");
    expect(middle.basis.result).not.toContain("段階");
    expect(middle.report.reservations).toMatchObject([{ state: "unknown" }]);
    // 途中の提供の確定がなければ、段階の確定があっても一致としない。
    expect(
      provide(quest, { ...done, receipts: new Set([stage]) }).verdicts.result,
    ).toBe("mismatch");

    const last = { ...quest, requirements: null };
    const completed = provide(last, { ...done, receipts: new Set([stage]) });
    expect(completed.verdicts.result).toBe("match");
    expect(completed.basis.result).toContain("段階");
    expect(completed.report.reservations).toMatchObject([
      { state: "fulfilled" },
    ]);
    expect(
      provide(last, { ...done, receipts: new Set([id]) }).verdicts.result,
    ).toBe("mismatch");
    // 建築の完成で、同じ予約が次の段階の要件へ替わる。
    expect(
      provide(
        {
          mode: "build-and-open",
          paid: false,
          requirements: [{ count: 2, provided: 0 }],
        },
        { receipts: new Set([derivedId(`blueprint:${b}:build`)]) },
      ).verdicts.result,
    ).toBe("match");
  });

  test("提供分の取り置き、競合、処理の途中を分ける", () => {
    const added = { requirement: 0, count: 1 };
    const plain = { paid: false, added };
    const held = (count?: number) => ({
      holds: new Map([[escrow, 6], ...(count ? [[id, count] as const] : [])]),
    });
    expect(provide(plain, held(1)).verdicts).toMatchObject({
      progress: "match",
      provision: "match",
    });
    expect(provide(plain, held()).verdicts.provision).toBe("mismatch");
    expect(provide({ ...plain, added: null }, held(1)).verdicts).toMatchObject({
      provision: "mismatch",
    });
    expect(
      provide({ added: { requirement: 0, count: 2 } }, held(2)).verdicts
        .progress,
    ).toBe("mismatch");

    const conflict = provide(
      { conflict: true, paid: false, requirements: null, mode: "craft" },
      { receipts: new Set() },
      { state: "conflict" },
    );
    expect(conflict.report.request.state).toBe("conflict");
    expect(conflict.verdicts).toMatchObject({
      result: "match",
      progress: "not-applicable",
      payment: "not-applicable",
      provision: "match",
    });

    const halfway = provide(
      { commit: stage, paid: false, requirements: null, mode: null },
      { receipts: new Set([stage]), changing: true },
      { state: null, spent: null },
    );
    expect(halfway.report.request).toMatchObject({
      state: "unfinished",
      world: "present",
    });
    expect(halfway.basis.result).toContain("同じ内容での再送で保存される場合");
    expect(halfway.verdicts).toMatchObject({
      result: "changing",
      payment: "changing",
      provision: "changing",
    });
  });
});

test("あとで受け取る申し出は承認待ちで終わり、確定IDのない申請も世界の控えがあれば示す", () => {
  const receipts = new Set([id]);
  const late = compare({ receipts }, { state: "pending", commit_id: null });
  expect(late.report.request).toMatchObject({
    state: "receiving",
    world: "present",
  });
  expect(late.basis.result).toContain("相手が承認し");
  const unnamed = { state: "saved", commit_id: null };
  expect(compare({ receipts }, unnamed).verdicts.result).toBe("match");
  expect(compare({ receipts: new Set() }, unnamed).verdicts.result).toBe(
    "not-applicable",
  );
});

test("予約の取り下げは、応答にある予約と、世界の解除の確定を比べる", () => {
  const release = derivedId(b + ":release");
  const withdraw = (change: Partial<PlayRequestFacts>) =>
    compare(change, {
      command: "withdraw",
      state: "withdrawn",
      commit_id: null,
      success: null,
      selected: -1,
      advanced: null,
      withdrawn: b,
    });
  const gone = { reservations: [], holds: new Map() };
  const released = withdraw({ ...gone, receipts: new Set([release]) });
  expect(released.verdicts.result).toBe("match");
  expect(released.report).toMatchObject({
    request: { state: "completed", judgment: "none" },
    reservations: [
      { reservationId: b, roles: ["specified"], state: "released" },
    ],
  });
  // 世界で成立が確定していれば、解除の確定や予約の行の有無によらず、取り下げ済みの応答と矛盾する。
  const arrival = derivedId(b + ":arrival");
  for (const change of [
    { ...gone, receipts: new Set([arrival]) },
    { ...gone, receipts: new Set([arrival, release]) },
    {
      ...gone,
      receipts: new Set([arrival]),
      notices: [noticed(b)],
    },
    { receipts: new Set([arrival]) },
  ]) {
    const { verdicts, basis } = withdraw(change);
    expect(verdicts.result).toBe("mismatch");
    expect(basis.result).toContain("成立が確定済み");
  }
  // 解く取り置きがない取り下げは、世界に確定しない。
  const ended = { ...gone, receipts: new Set<string>() };
  expect(withdraw({ ...ended, notices: [noticed(b)] }).verdicts.result).toBe(
    "not-applicable",
  );
  expect(withdraw(ended).verdicts.result).toBe("removed");
  // 予約が残るのは、掲示板の依頼を辞退したときだけ。
  const receipts = new Set<string>();
  expect(withdraw({ receipts }).verdicts.result).toBe("mismatch");
  expect(
    withdraw({
      receipts,
      reservations: [
        {
          ...base.reservations[0]!,
          reward: { minted: true, count: 2, remaining: 6, label: "銀貨" },
        },
      ],
    }).verdicts.result,
  ).toBe("not-applicable");
});

describe("発言での登場の照合（#1775）", () => {
  type Kept = NonNullable<PlayRequestFacts["request"]["appearance"]>;
  const lost = { success: false, reason: null, rolled: true, repeated: false };
  const won = { ...lost, success: true };
  const stopped = { ...lost, rolled: false, reason: "ITEM_POLICY_REJECTED" };
  const reused = { ...lost, repeated: true };
  const say = (
    kept: Partial<Kept> | null,
    request: Partial<PlayRequestFacts["request"]> = {},
    change: Partial<PlayRequestFacts> = {},
  ) => {
    const { report, verdicts, basis } = compare(
      {
        reservations: [],
        holds: new Map(),
        receipts: new Set([id]),
        entered: 0,
        appearance: true,
        ...change,
      },
      {
        command: "say",
        say: true,
        advanced: null,
        selected: -1,
        spent: 0,
        charged: 0,
        appearance: kept && {
          designated: true,
          stop: null,
          named: 0,
          roll: null,
          ...kept,
        },
        ...request,
      },
    );
    const { draw, stop, speech, entry, sp } = report.appearance!;
    return {
      facts: [draw, stop, speech, entry],
      sp,
      check: verdicts.appearance,
      spCheck: verdicts.sp,
      basis: basis.appearance,
      missing: Object.fromEntries(
        report.missing.flatMap(({ item, reason }) =>
          item.startsWith("appearance.") ? [[item.slice(11), reason]] : [],
        ),
      ),
    };
  };
  // 結果が空のまま残った申請。
  const unsaved = {
    state: null,
    recovered: null,
    commit_id: null,
    spent: null,
    success: null,
  };
  const recovered = { state: "accepted", recovered: true };
  const none = { receipts: new Set<string>(), entered: undefined };

  test.each([
    // 抽選, 応答の数, 世界の数, 計上, 区分, 理由, 登場
    [stopped, 0, 0, 0, "stopped", "ITEM_POLICY_REJECTED", "absent"],
    [won, 1, 1, 1, "won", null, "present"],
    [lost, 0, 0, 1, "lost", null, "absent"],
    [reused, 0, 0, 0, "reused", null, "absent"],
  ] as const)(
    "停止・当たり・外れ・再利用を、SPや出目の有無だけで決めずに分ける（%o）",
    (roll, named, entered, sp, draw, stop, entry) => {
      expect(
        say({ named, roll }, { spent: sp, charged: sp }, { entered }),
      ).toMatchObject({
        facts: [draw, stop, "present", entry],
        sp: { reported: sp, charged: sp },
        check: "match",
        spCheck: "match",
        missing: {},
      });
    },
  );

  test("登場の照合を指定しない照会は、発言の申請でも、足す前の契約どおりの応答を返す", () => {
    // 足す前の版（9b6e5c63）の契約。checks の項目は列挙、最上位は余分な項目を拒む。
    const checks = PlayRequestReport.shape.checks.element;
    const before = PlayRequestReport.omit({ appearance: true })
      .extend({
        checks: z.array(
          checks.extend({ item: checks.shape.item.exclude(["appearance"]) }),
        ),
      })
      .strict();
    const read = (appearance?: true) => ({
      observedAt: "2026-01-10T00:00:00.000Z",
      ...comparePlayRequest({
        ...base,
        request: {
          ...base.request,
          command: "say",
          say: true,
          appearance: { designated: true, stop: null, named: null, roll: null },
        },
        appearance,
      }),
    });
    const usual = read();
    expect(before.parse(usual)).toEqual(usual);
    expect(JSON.stringify(usual)).not.toContain("appearance");
    // 指定した照会は、ほかの項目を変えずに足すだけにする。
    const more = PlayRequestReport.parse(read(true));
    expect(before.safeParse(more).success).toBe(false);
    const { appearance, ...rest } = more;
    expect(appearance).toBeDefined();
    const other = ({ item }: { item: string }) =>
      item.split(".")[0] !== "appearance";
    expect({
      ...rest,
      missing: rest.missing.filter(other),
      checks: rest.checks.filter(other),
    }).toEqual(usual);
  });

  test("登場を指定していない申請は対象外とし、指定したか分からない申請と分ける", () => {
    const outside = [
      "not-applicable",
      null,
      "not-applicable",
      "not-applicable",
    ];
    expect(say({ designated: false })).toMatchObject({
      facts: outside,
      check: "not-applicable",
      missing: {},
    });
    // 発言でない申請には、項目を増やさない。
    const other = say(null, { command: "update", say: false });
    expect(other).toMatchObject({ facts: outside, missing: {} });
    expect(other.check).toBeUndefined();
    // 結果のない発言と、操作名の記録がない旧記録は、対象外とも登場の申請とも決めない。
    expect(
      say({ designated: false, named: null }, unsaved, none),
    ).toMatchObject({
      facts: ["unknown", null, "absent", "absent"],
      check: "not-recorded",
      basis: expect.stringContaining("指定した申請だったかの記録がありません"),
      missing: { draw: "not-recorded", stop: "not-recorded" },
    });
    expect(say(null, { command: null, say: null })).toMatchObject({
      facts: ["unknown", null, "unknown", "unknown"],
      check: "not-recorded",
    });
  });

  test("発言ごと断られた申請は、残っている理由だけを示し、抽選なしや0 SPとしない", () => {
    const direct = say({ named: null }, unsaved, none);
    expect(direct).toMatchObject({
      facts: ["unknown", null, "absent", "absent"],
      sp: { reported: null, charged: 0 },
      check: "not-recorded",
      spCheck: "not-recorded",
      missing: { draw: "not-recorded", stop: "not-recorded" },
    });
    expect(direct.basis).toContain("抽選まで進んだかは分かりません");
    const chosen = { named: null, stop: "PERSON_REFERENCE_REQUIRED" };
    expect(say(chosen, unsaved, none)).toMatchObject({
      facts: ["unknown", "PERSON_REFERENCE_REQUIRED", "absent", "absent"],
      missing: { draw: "not-recorded" },
    });
    // 処理中は、記録がないとも断られたとも示さない。
    const running = say({ named: null }, unsaved, { ...none, changing: true });
    expect(running).toMatchObject({
      facts: ["unknown", null, "pending", "pending"],
      check: "changing",
      missing: {
        draw: "changing",
        stop: "changing",
        speech: "changing",
        entry: "changing",
      },
    });
    expect(running.basis).not.toContain("断られた");
  });

  test("確定した後に止まった申請は、結果の未保存・回収・取り消しを分けて、登場の確定を示す", () => {
    const charged = { charged: 1 };
    const kept = { named: null, roll: won };
    expect(say(kept, { ...unsaved, ...charged }, { entered: 1 })).toMatchObject(
      {
        facts: ["won", null, "present", "present"],
        sp: { reported: null, charged: 1 },
        check: "not-recorded",
        missing: {},
      },
    );
    // 回収した応答には登場が載らない。外れた申請の回収は、食い違いにしない。
    const settled = { ...recovered, spent: 1, ...charged };
    const late = say(kept, settled, { entered: 1 });
    expect(late).toMatchObject({
      facts: ["won", null, "present", "present"],
      check: "mismatch",
      spCheck: "match",
    });
    expect(late.basis).toContain("その場に加えていません");
    expect(say({ named: null, roll: lost }, settled)).toMatchObject({
      facts: ["lost", null, "present", "absent"],
      check: "match",
    });
    // 抽選で当たっても、確定の前に手番が終わって取り消した申請は、登場しないのが正しい。
    expect(say(kept, { state: "cancelled" }, none)).toMatchObject({
      facts: ["won", null, "absent", "absent"],
      check: "match",
    });
  });

  test("世界の記録を読めないときと、旧記録で根拠が足りないときは、不成立としない", () => {
    const unread = say(
      { named: 1, roll: won },
      { spent: 1, charged: 1 },
      { receipts: undefined, entered: undefined },
    );
    // 申請の行から分かる区分とSPは残す。
    expect(unread).toMatchObject({
      facts: ["won", null, "unavailable", "unavailable"],
      sp: { reported: 1, charged: 1 },
      check: "read-failed",
      spCheck: "match",
      missing: { speech: "read-failed", entry: "read-failed" },
    });
    // 発言は確定していても、出来事を確かめられなければ、登場なしとしない。
    expect(
      say({ named: 1, roll: won }, {}, { entered: undefined }),
    ).toMatchObject({
      facts: ["won", null, "present", "unknown"],
      check: "not-recorded",
      missing: { entry: "not-recorded" },
    });
    // 判定を始める前の版の登場。応答と世界が一致しても、抽選の区分は推定しない。
    const old = { designated: false, named: 1 };
    expect(say(old, { spent: null }, { entered: 1 })).toMatchObject({
      facts: ["unknown", null, "present", "present"],
      sp: { reported: null, charged: 0 },
      check: "not-recorded",
      spCheck: "not-recorded",
      missing: { draw: "not-recorded" },
    });
    // 理由のない失敗は停止と決めず、コードでない理由は文を返さない。
    const bare = { ...stopped, reason: null };
    expect(say({ roll: bare }).facts[0]).toBe("unknown");
    const prose = say({ roll: { ...stopped, reason: "架空の理由の文" } });
    expect(prose).toMatchObject({
      facts: ["stopped", null, "present", "absent"],
      missing: { stop: "not-recorded" },
    });
    expect(prose.basis).not.toContain("架空の理由");
  });

  test("判定・応答・世界の登場が食い違えば、不一致とする", () => {
    for (const [roll, named, entered] of [
      [won, 1, 0],
      [won, 0, 1],
      [won, 2, 1],
      [lost, 1, 1],
      [stopped, 0, 1],
    ] as const)
      expect(say({ named, roll }, {}, { entered }).check).toBe("mismatch");
    // 応答と計上のSPの食い違いは、登場の照合と別に示す。
    expect(say({ roll: lost }, { spent: 1, charged: 0 })).toMatchObject({
      sp: { reported: 1, charged: 0 },
      check: "match",
      spCheck: "mismatch",
    });
  });
});
