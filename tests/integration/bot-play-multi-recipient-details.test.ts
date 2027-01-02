import { randomUUID } from "node:crypto";
import { readBelongings } from "@gestaloka/server/belongings";
import { derivedId } from "@gestaloka/server/world";
import { expect, test } from "vitest";
import { setupBotPlayFixture } from "../support/bot-play-fixture.js";

const play = setupBotPlayFixture();
const herb = "薬草";

async function stage(
  timing: "同席" | "後から",
  recipientCount = 2,
  bundleCount = 10,
) {
  const f = await play.fixture(recipientCount + 1);
  const [sender, ...recipients] = f.actors as [string, ...string[]];
  const create = async (holder: string, label: string, count?: number) => {
    const { changes } = await f.apply([
      { type: "create", holder, label, count, basis: "試験の持ち物を用意" },
    ]);
    return changes.nodes.find((node) => node.text === label)!.id;
  };
  const bundle = await create(sender, herb, bundleCount);
  if (timing === "同席") {
    for (const i of recipients.keys()) {
      await f.move(i + 1, f.place);
      await f.send(i + 1, { command: "contact", targetId: sender });
    }
    await play.giveTurn(f, 0);
  }
  const requestId = randomUUID();
  const distribute = async (
    counts: readonly (number | undefined)[],
    sourceItems = Array<string>(counts.length).fill(bundle),
    targetIndexes: readonly number[] = counts.map((_, i) => i),
  ) => {
    const result = await f.send(0, {
      command: "update",
      requestId,
      text: "薬草を配る",
      dependencies: [],
      operations: counts.map((count, i) => ({
        type: "move",
        item: sourceItems[i],
        from: sender,
        to: recipients[targetIndexes[i]!],
        ...(count === undefined ? {} : { count }),
        basis: "手渡す",
      })),
    });
    expect(result).toMatchObject({
      applicationId: requestId,
      state: timing === "同席" ? "receiving" : "pending",
    });
    return result;
  };
  const receive = (i: number, accept = true) =>
    f.send(i, { command: "receive", applicationId: requestId, accept });
  const settle = async () => {
    for (let i = 1; i < recipientCount; i++) await receive(i);
    const result = await receive(recipientCount);
    expect(await f.store.receipt(f.graph, requestId)).toMatchObject({
      commitId: requestId,
    });
    return result;
  };
  return {
    ...f,
    sender,
    recipients,
    create,
    bundle,
    requestId,
    distribute,
    receive,
    settle,
  };
}

test.each(
  (["同席", "後から"] as const).flatMap(
    (timing) =>
      [
        {
          timing,
          counts: [1, 1, 1],
          targets: [0, 0, 1],
          bundleCount: 10,
          expected: [
            [0, 2],
            [1, 1],
          ],
        },
        {
          timing,
          counts: [1, 2, 1],
          targets: [0, 0, 1],
          bundleCount: 10,
          expected: [
            [0, 3],
            [1, 1],
          ],
        },
        {
          timing,
          counts: [1, undefined],
          targets: [0, 1],
          bundleCount: 2,
          expected: [
            [0, 1],
            [1, 1],
          ],
        },
        {
          timing,
          counts: [1, 2],
          targets: [0, 0],
          bundleCount: 10,
          expected: [
            [0, 1],
            [0, 2],
          ],
        },
      ] as const,
  ),
)(
  "差戻し対応：$timing、$counts を $targets の順に渡す",
  async ({ timing, counts, targets, bundleCount, expected }) => {
    const f = await stage(timing, new Set(targets).size, bundleCount);
    await f.distribute(counts, undefined, targets);
    const preview = expected.map(
      ([i, count]) => `薬草 × ${count} / 人物0 → 人物${i + 1}`,
    );
    expect
      .soft(await f.send(1, { command: "applications" }), "承認前の明細")
      .toMatchObject({
        applications: [{ id: f.requestId, preview }],
      });

    const result = await f.settle();
    const actual = await Promise.all(
      f.recipients.map(async (toId, i) => {
        const { items } = await readBelongings(f.store.context(f.graph), toId);
        const count = expected.reduce<number>(
          (total, [target, amount]) => (target === i ? total + amount : total),
          0,
        );
        expect(items).toMatchObject([{ label: herb, count }]);
        return items[0]!.id;
      }),
    );
    expect.soft(result.items, "成立の明細").toEqual(
      expected.map(([i, count]) => ({
        itemId: actual[i],
        label: herb,
        count,
        holding: { fromId: f.sender, toId: f.recipients[i] },
      })),
    );
  },
);

async function fillFirstRecipient(f: Awaited<ReturnType<typeof stage>>) {
  await f.apply(
    Array.from({ length: 30 }, (_, i) => ({
      type: "create",
      holder: f.recipients[0],
      label: `小石${i}`,
      basis: "枠を使う",
    })),
  );
}

test("修正前の再現・例7：同じ束から同数を渡すとき、注文主2人の受領を記録する", async () => {
  const f = await stage("同席");
  const db = play.isolated.databases.postgres;
  await play.setNpc(f, 0, "bot");
  for (const customer of f.recipients) {
    await db.query(
      `INSERT INTO npc_task(id,world_id,actor_id,kind,state,purpose,completion,counterpart_id,proof,order_record)
       VALUES($1,$2,$3,'work','ready','薬草を用意する','注文主が受領する',$4,$5,$6)`,
      [
        randomUUID(),
        f.world,
        f.sender,
        customer,
        { kind: "item", label: herb, toId: customer, count: 1 },
        {
          acceptedAt: "2027-01-01T00:00:00.000Z",
          request: {
            ref: "1.1",
            customerId: customer,
            text: "薬草を1つください",
          },
        },
      ],
    );
  }

  await f.distribute([1, 1]);
  await f.settle();
  const received = await Promise.all(
    f.recipients.map(async (customer) => {
      const { items } = await readBelongings(
        f.store.context(f.graph),
        customer,
      );
      expect(items).toMatchObject([{ label: herb, count: 1 }]);
      return {
        counterpart_id: customer,
        state: "completed",
        receipt: expect.objectContaining({
          requestId: f.requestId,
          outcome: "accepted",
          itemId: items[0]!.id,
        }),
      };
    }),
  );
  const { rows } = await db.query(
    `SELECT counterpart_id, state, order_record->'receipt' AS receipt
     FROM npc_task WHERE world_id=$1 AND actor_id=$2`,
    [f.world, f.sender],
  );
  expect(rows, "注文主ごとの受領記録").toEqual(
    expect.arrayContaining(received),
  );
});

test("修正前の再現・経験：同じ束から同数を渡した経験が受領者2人に残る", async () => {
  const f = await stage("同席");
  await f.distribute([1, 1]);
  await f.settle();

  const context = f.store.context(f.graph);
  const event = derivedId(`${f.requestId}:items:experience`);
  const facts = await context.edges(
    f.recipients.flatMap((id) => [
      derivedId(`${event}:happen:${id}`),
      derivedId(`${event}:see:${id}`),
    ]),
  );
  const recorded = await context.node(event);
  expect(recorded).toMatchObject({ kind: "event" });
  expect
    .soft(recorded?.text, "受領者ごとの経験の本文")
    .toBe(
      "人物0が人物1に「薬草×1」を渡した。人物0が人物2に「薬草×1」を渡した。",
    );
  expect
    .soft([...facts.values()], "受領者ごとの経験との関係")
    .toEqual(
      expect.arrayContaining(
        f.recipients.flatMap((source) =>
          ["see", "happen"].map((kind) =>
            expect.objectContaining({ source, kind, target: event }),
          ),
        ),
      ),
    );
});

test.each([
  { timing: "同席", counts: [1, 1] },
  { timing: "後から", counts: [1, 1] },
  { timing: "同席", counts: [2, 2, 2] },
] as const)(
  "例1・2：$timing、$counts の受領者ごとの明細",
  async ({ timing, counts }) => {
    const f = await stage(timing, counts.length);
    await f.distribute(counts);
    const listing = await f.send(1, { command: "applications" });
    expect(listing).toMatchObject({
      applications: [
        {
          id: f.requestId,
          preview: counts.map(
            (count, i) => `薬草 × ${count} / 人物0 → 人物${i + 1}`,
          ),
        },
      ],
    });
  },
);

test.each([
  { timing: "同席", counts: [1, 1], merge: false },
  { timing: "後から", counts: [1, 1], merge: false },
  { timing: "同席", counts: [1, 2], merge: false },
  { timing: "同席", counts: [1, 1], merge: true },
] as const)(
  "例3〜5：$timing、$counts の成立結果（合流=$merge）",
  async ({ timing, counts, merge }) => {
    const f = await stage(timing);
    let existing: string | undefined;
    if (merge) {
      await f.apply([
        {
          type: "move",
          item: f.bundle,
          from: f.sender,
          to: f.recipients[0],
          count: 1,
          basis: "手渡す",
        },
      ]);
      const { items } = await readBelongings(
        f.store.context(f.graph),
        f.recipients[0]!,
      );
      existing = items[0]!.id;
    }
    await f.distribute(counts);
    const result = await f.settle();
    const expected = await Promise.all(
      f.recipients.map(async (toId, i) => {
        const { items } = await readBelongings(f.store.context(f.graph), toId);
        const count = counts[i]!;
        expect(items).toMatchObject([
          { label: herb, count: count + Number(merge && i === 0) },
        ]);
        return {
          itemId: items[0]!.id,
          count,
          label: herb,
          holding: { fromId: f.sender, toId },
        };
      }),
    );
    expect(expected[0]!.itemId).not.toBe(expected[1]!.itemId);
    if (merge) expect(expected[0]!.itemId).toBe(existing);
    expect
      .soft(result.items, "受領者と実際に受け取った品の対応")
      .toEqual(expected);
    if (timing === "同席") {
      const { entries } = await f.status(0);
      expect(
        entries.filter(
          ({ payload }) => payload.receiptResult?.applicationId === f.requestId,
        ),
        "申請者が読む場面の成立結果",
      ).toEqual([
        expect.objectContaining({
          payload: expect.objectContaining({
            receiptResult: expect.objectContaining({
              outcome: "accepted",
              message: expect.stringMatching(
                /人物1が持っています。.*人物2が持っています。/s,
              ),
            }),
          }),
        }),
      ]);
    } else {
      const { notices } = await play.access.notices(
        f.people[0]!.id,
        f.world,
        f.sender,
      );
      expect(notices, "申請者に届く成立の知らせ").toContainEqual(
        expect.objectContaining({
          text: expect.stringMatching(
            /人物1が持っています。.*人物2が持っています。/s,
          ),
        }),
      );
    }
  },
);

test.each(["同席", "後から"] as const)(
  "例6：%sの受領者2人に本人の空き枠が出る",
  async (timing) => {
    const f = await stage(timing);
    await f.store.configureInventory(f.graph, true);
    await f.distribute([1, 1]);
    await fillFirstRecipient(f);
    for (const [i, actorId] of f.recipients.entries())
      await expect
        .soft(
          play.access.receivingSlots(f.people[i + 1]!.id, f.world, {
            actorId,
            applicationId: f.requestId,
          }),
        )
        .resolves.toEqual({
          slots: [{ free: i === 0 ? 0 : 30, needed: null }],
        });
  },
);

test.each([1, 2])(
  "例8：%s人へ別々の品を渡す時の明細と成立結果",
  async (size) => {
    const f = await stage("後から", size);
    const names = [herb, "薬瓶"].slice(0, size);
    const source =
      size === 1
        ? [f.bundle]
        : [f.bundle, await f.create(f.sender, names[1]!, 2)];
    await f.distribute(
      names.map(() => 1),
      source,
    );
    expect(await f.send(1, { command: "applications" })).toMatchObject({
      applications: [
        {
          id: f.requestId,
          preview: names.map((name, i) => `${name} × 1 / 人物0 → 人物${i + 1}`),
        },
      ],
    });
    const result = await f.settle();
    expect(result.items).toEqual(
      await Promise.all(
        f.recipients.map(async (toId, i) => {
          const { items } = await readBelongings(
            f.store.context(f.graph),
            toId,
          );
          expect(items).toMatchObject([{ label: names[i], count: 1 }]);
          return {
            itemId: items[0]!.id,
            label: names[i],
            count: 1,
            holding: { fromId: f.sender, toId },
          };
        }),
      ),
    );
  },
);

test.each([false, true])(
  "例9：却下・容量不足で成立しない（容量不足=%s）",
  async (full) => {
    const f = await stage("後から");
    await f.store.configureInventory(f.graph, true);
    await f.distribute([1, 1]);
    if (full) await fillFirstRecipient(f);
    await f.receive(2);
    if (full) {
      await expect(f.receive(1)).rejects.toMatchObject({
        code: "INVENTORY_CAPACITY_EXCEEDED",
        message: "薬草はあと0個まで持てます。",
      });
    } else {
      expect(await f.receive(1, false)).toMatchObject({
        state: "rejected",
        message: "受領者が申請を却下しました",
      });
    }
    expect(await f.store.receipt(f.graph, f.requestId)).toBeUndefined();
    expect(await f.store.context(f.graph).node(f.bundle)).toMatchObject({
      count: 10,
    });
  },
);
