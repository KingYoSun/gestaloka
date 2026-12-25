import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { derivedId } from "../../packages/server/src/world/model.js";
import {
  readReservationTraces,
  type ReservationTrace,
} from "../../packages/server/src/runtime/reservation-trace.js";

const id = randomUUID();
const [a, b] = [randomUUID(), randomUUID()];
const counted = {
  candidates: [
    { id: a, index: 0 },
    { id: b, index: 1 },
  ],
  chosen: 1,
  fits: [true, null],
  end: "counted",
} satisfies ReservationTrace;
async function read(
  trace: ReservationTrace | null,
  receipts: "paid" | "unpaid" | "unavailable",
  row: object = {},
) {
  const records = await readReservationTraces(
    {
      query: async () => ({
        rows: [
          {
            id,
            command: "update",
            trace,
            state: "accepted",
            ended: null,
            success: true,
            advanced: {
              counted: true,
              reservationId: b,
              requirement: 1,
              provided: 1,
            },
            graph: randomUUID(),
            ...row,
          },
        ],
      }),
    } as never,
    {
      receipts: async () => {
        if (receipts === "unavailable") throw new Error("読めない");
        return [
          { commitId: id },
          ...(receipts === "paid"
            ? [{ commitId: derivedId(id + ":reward") }]
            : []),
        ] as never;
      },
    },
    randomUUID(),
    [id],
  );
  return records.get(id)!;
}

test.each([
  ["now", "paid", { savedRun: "created", receipt: "present", from: b }],
  [
    "now",
    "unavailable",
    {
      savedRun: "created",
      receipt: "unavailable",
      from: null,
      unknown: "unavailable",
    },
  ],
  [
    "earlier",
    "paid",
    { savedRun: "reused", receipt: "present", from: null, unknown: "reused" },
  ],
  [
    "failed",
    "paid",
    { savedRun: "failed", receipt: "present", from: null, unknown: "failed" },
  ],
  ["failed", "unpaid", { savedRun: "failed", receipt: "absent", from: null }],
  [
    "failed",
    "unavailable",
    {
      savedRun: "failed",
      receipt: "unavailable",
      from: null,
      unknown: "unavailable",
    },
  ],
  [
    "empty",
    "paid",
    { savedRun: "empty", receipt: "present", from: null, unknown: "empty" },
  ],
  ["empty", "unpaid", { savedRun: "empty", receipt: "absent", from: null }],
  [
    undefined,
    "paid",
    { savedRun: "none", receipt: "present", from: null, unknown: "none" },
  ],
  [undefined, "unpaid", { savedRun: "none", receipt: "absent", from: null }],
] as const)(
  "結果を保存した回の支払い処理（%s）と世界の控え（%s）を別々に示す（ADR-243）",
  async (paid, receipts, payment) => {
    const record = await read({ ...counted, ...(paid && { paid }) }, receipts);
    expect(record.payment).toEqual(payment);
    // 支払い元が分からなくても、判定の対象と加算先の違いは示す。
    expect(record).toMatchObject({
      candidates: [
        { number: 1, reservationId: a, requirement: 0, fit: "match" },
        { number: 2, reservationId: b, requirement: 1, fit: "undecided" },
      ],
      selection: { by: "judgment", number: 1 },
      count: { status: "counted", asSelected: false, reservationId: b },
    });
  },
);

test("記録がない申請と途中の申請を、支払いや加算がないとしない（ADR-243）", async () => {
  expect(await read(null, "paid")).toMatchObject({
    kind: "missing",
    count: { status: "counted", asSelected: null },
    payment: { savedRun: "unrecorded", from: null, unknown: "unrecorded" },
  });
  expect(
    await read({ candidates: counted.candidates }, "unpaid", {
      state: null,
      ended: true,
      success: null,
      advanced: null,
    }),
  ).toMatchObject({
    state: "ending",
    judgment: "unknown",
    world: { request: "present", escrow: "pending" },
    count: { status: "unknown" },
    payment: {
      savedRun: "unrecorded",
      receipt: "pending",
      from: null,
      unknown: "pending",
    },
  });
});
