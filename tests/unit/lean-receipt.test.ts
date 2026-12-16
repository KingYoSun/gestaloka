import { expect, test } from "vitest";
import {
  directChangeScope,
  receiptDecision,
} from "../../packages/server/src/runtime/play-change-scope.js";
import { changeScope } from "../../packages/server/src/world/change-scope.js";

const changes = { nodes: [], revisions: [], edges: [], endEdges: [] };
const pending = { recipients: ["a", "b"], decided: ["a"], changes };
const approve = { actor: "b", accept: true };
const decline = { actor: "b", accept: false };

test("全員の受領は既回答者を二重に数えず、個別受領では辞退者を除く", async () => {
  expect(
    await receiptDecision(pending, { actor: "a", accept: true }),
  ).toMatchObject({
    state: "waiting",
    decided: ["a"],
    unanswered: ["b"],
  });
  expect((await receiptDecision(pending, decline)).state).toBe("rejected");
  const each = { ...pending, perRecipient: true };
  expect(await receiptDecision(each, decline)).toMatchObject({
    state: "ready",
    decided: ["a", "b"],
    declined: ["b"],
  });
  expect(
    (await receiptDecision({ ...each, declined: ["a"] }, decline)).state,
  ).toBe("rejected");
  expect(
    (await receiptDecision(each, { ...decline, instant: true })).state,
  ).toBe("rejected");
});

test("移動の期限に未回答者を除き、同行承認も単独出発の指定もなければ失効する", async () => {
  const move = {
    ...pending,
    locates: ["leader", "a", "b"].map((subjectId) => ({ subjectId })),
    parallel: { departAloneOnTimeout: false },
  };
  expect(await receiptDecision(move, undefined)).toMatchObject({
    state: "ready",
    unanswered: ["b"],
  });
  const alone = { ...move, declined: ["a"] };
  expect((await receiptDecision(alone, undefined)).state).toBe("expired");
  expect(
    (
      await receiptDecision(
        { ...alone, parallel: { departAloneOnTimeout: true } },
        undefined,
      )
    ).state,
  ).toBe("ready");
});

test("旧記録の差分を使え、保存した差分または受け渡しの数量だけが変わっても差し戻す", async () => {
  expect((await receiptDecision(pending, approve)).state).toBe("ready");
  const issued = { ...pending, directScope: directChangeScope(changes) };
  const actual = { ...changes, endEdges: ["ended"] };
  expect(
    (await receiptDecision({ ...issued, changes: actual }, approve)).state,
  ).toBe("changed");
  const scope = changeScope({ count: 2 });
  expect(
    (await receiptDecision(issued, approve, [scope, { count: 3 }])).state,
  ).toBe("changed");
  expect(
    (await receiptDecision(issued, approve, [scope, { count: 2 }])).state,
  ).toBe("ready");
});
