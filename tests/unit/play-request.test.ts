import { describe, expect, test } from "vitest";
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
  escrow = "00000000-0000-4000-8000-0000000000e1";
const reward = derivedId(id + ":reward");
const base: PlayRequestFacts = {
  worldId: "00000000-0000-4000-8000-0000000000d1",
  id,
  request: {
    command: "update",
    actor_id: actor,
    received_at: new Date("2026-12-26T00:00:00Z"),
    state: "accepted",
    recovered: false,
    commit_id: id,
    spent: 1,
    charged: 1,
    success: true,
    selected: 1,
    arrival: false,
    advanced: { counted: true, reservationId: b, requirement: 0, provided: 1 },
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
        itemId: escrow,
        heldBy: owner,
        escrowId: escrow,
      },
    },
  ],
  notices: [],
  receipts: new Set([id, reward]),
  holds: new Map([[escrow, 6]]),
  changing: false,
};
const trace = (
  target: string,
  savedRun: JudgedTrace["savedRun"] = "created",
  payer: string | null = savedRun === "created" ? b : null,
): JudgedTrace => ({
  target: { reservationId: target, requirement: 0 },
  savedRun,
  payer,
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
    const counted = (
      request: Partial<PlayRequestFacts["request"]>,
      change: Partial<PlayRequestFacts> = {},
    ) => compare(change, { ...recovered, ...request }).verdicts.counted;
    expect(counted({ selected: 1 })).toBe("mismatch");
    expect(counted({ selected: null })).toBe("not-applicable");
    expect(counted({ success: false })).toBe("not-applicable");
    expect(counted({ selected: -1 })).toBe("not-recorded");
    expect(
      counted({ selected: -1 }, { trace: trace(a, "unrecorded", null) }),
    ).toBe("mismatch");
    // 支払いの控えがあれば、払ったのに数えていないことを別に示す。
    expect(compare({}, recovered).verdicts.payment).toBe("mismatch");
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
          trace: { creates: true, savedRun: "unrecorded", payer: null },
        },
        { ...recovered, selected: -1 },
      ).verdicts,
    ).toMatchObject({ reservation: "mismatch", counted: "not-applicable" });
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
    // 取り置きを解いた確定があり、予約の行の削除だけが残っている。
    expect(
      compare({
        holds: new Map(),
        receipts: new Set([id, reward, derivedId(b + ":release")]),
      }).verdicts.escrow,
    ).toBe("changing");
  });

  test("結果の保存前・処理中・読み取り失敗を、不一致や控えなしと区別する", () => {
    const pending = compare(
      { receipts: new Set([id]), reservations: [] },
      { state: null, spent: null, advanced: null, recovered: null },
    );
    expect(pending.report.request).toMatchObject({
      state: "unfinished",
      world: "present",
    });
    expect(pending.report.payment.receipt).toBe("pending");
    expect(new Set(Object.values(pending.verdicts))).toEqual(
      new Set(["changing", "not-applicable"]),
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
