import type { Scenario, Trial } from "./reference.js";

// 世界が承認済みの候補から選んだ景品。申請者が受取人を差し替えることはできない。
const prize = { from: null, to: 0, count: 1 };
export const draw: Scenario = {
  stock: [0],
  reserved: [0],
  steps: [
    { proposed: prize, allowed: prize, needsReceipt: false, accepted: null },
  ],
};

// 受領時には手持ちが減っていてもよい。許可した相手と個数は変えられない。
export function handoff(count: number, proposed = count): Trial {
  const allowed = { from: 0, to: 1, count };
  return {
    proposed: { ...allowed, count: proposed },
    allowed,
    needsReceipt: true,
    accepted: allowed,
  };
}
export const deferred: Scenario = {
  stock: [700, 150],
  reserved: [0, 0],
  steps: [handoff(200)],
};
export const altered: Scenario = {
  stock: [1000, 150],
  reserved: [0, 0],
  steps: [handoff(10, 12)],
};
export const refused: Scenario = {
  ...altered,
  steps: [{ ...handoff(10), accepted: null }],
};
