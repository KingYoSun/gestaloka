import { expect, test, vi } from "vitest";
import { setupBotPlayFixture } from "../support/bot-play-fixture.js";
import { registration } from "../support/storage-registration-fixture.js";

const botPlay = setupBotPlayFixture();
const { chosen } = botPlay;

test("選択式の保管先の登録では、選んだ根拠を対象と場所の分かる形で登録の設問だけに渡し、確定した失敗は根拠を替えても振り直さない", async () => {
  const r = await registration(botPlay);
  const { demos, placeState, sent, scores, dice } = r;
  const before = await r.remaining();
  const grants = () =>
    sent.filter((p) => p.questions.includes("storageConflict"));
  // 中間の回答は、根拠を替えても抽選に進めない。
  scores.storageConflict = 0.5;
  const unavailable = async (evidence: string[]) => {
    expect((await r.send(evidence)).outcome).toMatchObject({
      success: false,
      reason: "JUDGMENT_UNAVAILABLE",
    });
  };
  await unavailable([]);
  const [main, bare] = sent;
  expect(main!.questions).toEqual(
    expect.arrayContaining(["forbidden", "adverse", "risk", "preparation"]),
  );
  expect(bare!.questions).toEqual(["storageConflict"]);
  expect(bare!.state).toEqual(main!.state);
  expect(sent).toHaveLength(2);
  await unavailable([]);
  expect(sent).toHaveLength(2);

  // 根拠を加えると、登録の設問と根拠ごとの加点だけを尋ねる。
  await unavailable([demos[0]!, placeState]);
  expect(sent.slice(2).filter((p) => p.questions.includes("risk"))).toEqual([]);
  const { evidence, evidenceNote, ...rest } = grants()[1]!.state;
  expect(evidenceNote).toContain("利用権や他者の同意を示さない");
  expect(rest.grants[0]).toMatchObject({ limitSlots: 5 });
  const demo = evidence!.find((e) => e.type === "本人の過去の実演")!;
  const here = evidence!.find((e) => e.type === "現在地の今の状態");
  expect(evidence).toHaveLength(2);
  expect(demo).toEqual({
    type: "本人の過去の実演",
    text: expect.stringContaining("燭台を棚へ片付けた（1回目）"),
    at: expect.any(Number),
    holder: rest.grants[0]!.person,
    place: { id: expect.any(String), text: "架空の礼拝堂" },
  });
  expect(here).toMatchObject({
    text: expect.stringContaining("空の棚が並ぶ部屋"),
    target: { id: rest.grants[0]!.storage, text: "架空の小部屋" },
  });
  expect(demo.place!.id).not.toBe(rest.grants[0]!.storage);

  // 順序だけの違いでは尋ね直さず、別の根拠では登録の設問を尋ね直す。
  const asked = sent.length;
  await unavailable([placeState, demos[0]!]);
  expect(sent).toHaveLength(asked);
  await unavailable([demos[1]!]);
  expect(grants()).toHaveLength(3);
  expect(sent.filter((p) => p.questions.includes("risk"))).toHaveLength(1);
  expect(dice).not.toHaveBeenCalled();
  expect(await r.remaining()).toBe(before);

  // 確定した失敗は、根拠を替えても同じ出目を返し、追加の照会・抽選・SPはない。
  scores.storageConflict = 0;
  dice.mockReturnValue(20);
  const lost = await r.send([demos[0]!]);
  expect(lost).toMatchObject({
    spentSp: 1,
    outcome: { success: false, roll: 20 },
  });
  const settled = sent.length;
  dice.mockReturnValue(3);
  for (const evidence of [[], [demos[1]!], [placeState, demos[0]!]])
    expect(await r.send(evidence)).toMatchObject({
      spentSp: 0,
      outcome: { success: false, roll: 20, repeated: true },
    });
  expect(sent).toHaveLength(settled);
  expect(dice).toHaveBeenCalledOnce();
  expect(await r.remaining()).toBe(before - 1);
  expect(await r.registered()).toBeUndefined();
});

test.each([
  ["根拠の記録", "record", "EVIDENCE_UNAVAILABLE"],
  ["実演した場所の名前", "past", "CHOICE_CHANGED"],
] as const)(
  "登録の%sが見積もり・照合・抽選の後に読めなくなったら、使い回した回答があっても登録しない",
  async (_name, target, code) => {
    const r = await registration(botPlay);
    const { show, hide } = r[target];
    const { demos, placeState, dice, sent, hooks } = r;
    const before = await r.remaining();
    dice.mockReturnValue(3);
    const prepare = () => chosen(r.f, 0, r.request([demos[0]!, placeState]));
    const submit = (command: Awaited<ReturnType<typeof prepare>>) =>
      botPlay.access.botCommand(r.user, r.f.world, command);
    const untouched = async () => {
      expect(await r.registered()).toBeUndefined();
      expect(await r.remaining()).toBe(before);
    };
    const quoted = await prepare();
    await hide();
    await expect(submit(quoted)).rejects.toMatchObject({ code });
    expect(sent).toHaveLength(0);

    hooks.asked = hide;
    for (const fresh of [true, false]) {
      await show();
      const asked = sent.length;
      await expect(submit(await prepare())).rejects.toMatchObject({
        code: "CHOICE_CHANGED",
      });
      expect(sent.length > asked).toBe(fresh);
      expect(dice).not.toHaveBeenCalled();
      await untouched();
    }

    hooks.asked = undefined;
    await show();
    const commit = r.f.store.commit.bind(r.f.store);
    vi.spyOn(r.f.store, "commit").mockImplementationOnce(async (...args) => {
      await hide();
      return commit(...args);
    });
    const late = await prepare();
    await expect(submit(late)).rejects.toMatchObject({ code: "WORLD_CHANGED" });
    expect(dice).toHaveBeenCalledOnce();
    await untouched();
    await expect(submit(late)).rejects.toMatchObject({ code });
    await show();
    expect(await submit(late)).toMatchObject({
      spentSp: 1,
      outcome: { success: true },
    });
    expect(await r.registered()).toMatchObject({ capacity: { limitSlots: 5 } });
    expect(await r.remaining()).toBe(before - 1);
  },
);
