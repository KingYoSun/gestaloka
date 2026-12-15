import type { Scenario } from "./reference.js";

// 世界が承認済みの候補から選んだ景品。申請者が受取人を差し替えることはできない。
const prize = { from: null, to: 0, count: 1 };
export const draw: Scenario = {
  stock: [0],
  reserved: [0],
  steps: [
    { proposed: prize, allowed: prize, needsReceipt: false, accepted: null },
  ],
};
