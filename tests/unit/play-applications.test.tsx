// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { PlayApplications } from "../../apps/web/src/PlayApplications.js";
import { realTime } from "../../apps/web/src/play-panels.js";

// 空き枠の照会（#1863）は bot-session の試験で確かめる。
vi.mock("../../apps/web/src/ReceivingSlots.js", () => ({
  ReceivingSlots: () => null,
}));

const now = Date.parse("2027-01-02T00:00:00.000Z"),
  second = 1000,
  minute = 60 * second,
  hour = 60 * minute,
  day = 24 * hour;
const fetched = vi.fn(),
  send = vi.fn();
beforeEach(() => {
  vi.useFakeTimers({ now });
  vi.stubGlobal("fetch", fetched);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// 1件の申請を、受け取る本人・申請者・ほかの受領者の判断を待つ人のどれかとして開く。
function show(left: number, awaitingYou = true, actorId = "viewer") {
  const deadline = new Date(now + left).toISOString();
  render(
    <PlayApplications
      world="world"
      actorId={actorId}
      screen={
        {
          applications: [
            {
              id: "application",
              senderId: "sender",
              senderName: "渡し守",
              text: "渡し場の鍵を渡す",
              deadline,
              awaitingYou,
              preview: [],
            },
          ],
          ownOffers: [],
          exchangeOffers: [],
        } as unknown as Parameters<typeof PlayApplications>[0]["screen"]
      }
      canAct={false}
      busy={false}
      send={send}
    />,
  );
  return realTime(deadline);
}
const line = () => screen.getByText(/^受領期限/).textContent;
const buttons = () =>
  screen
    .getAllByRole<HTMLButtonElement>("button")
    .map(({ textContent, disabled }) => [textContent, disabled]);

test.each([
  [2 * day + 3 * hour + 59 * minute, "残り2日3時間"],
  [day, "残り1日0時間"],
  [day - second, "残り23時間59分"],
  [hour, "残り1時間0分"],
  [hour - second, "残り59分"],
  [59 * second, "残り1分未満"],
  [0, "期限を過ぎました"],
  [-day, "期限を過ぎました"],
])("受領期限まで%dミリ秒の申請に、日時と「%s」を併記する", (left, text) => {
  const at = show(left);
  expect(line()).toBe(`受領期限 ${at}（${text}）`);
});

test.each([
  ["受け取る本人", true, "viewer", "承認する"],
  ["申請者", false, "sender", "取り下げる"],
  ["ほかの受領者の判断を待つ人", false, "viewer", "ほかの受領者の判断待ち"],
])("%sにも同じ残り時間を示す", (_, awaitingYou, actorId, own) => {
  const at = show(2 * day + 3 * hour + 59 * minute, awaitingYou, actorId);
  screen.getByText(own);
  expect(line()).toBe(`受領期限 ${at}（残り2日3時間）`);
});

test.each([
  [hour - second, "残り59分", "残り58分"],
  [59 * second, "残り1分未満", "期限を過ぎました"],
])(
  "開いたまま1分たつと、通信せずに残り時間だけを改める（%dミリ秒）",
  (left, before, after) => {
    const at = show(left);
    expect(line()).toBe(`受領期限 ${at}（${before}）`);
    const shown = buttons();
    act(() => vi.advanceTimersByTime(minute));
    expect(line()).toBe(`受領期限 ${at}（${after}）`);
    expect(buttons()).toEqual(shown);
    expect(shown).toEqual([
      ["承認する", false],
      ["却下する", false],
    ]);
    expect(fetched).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  },
);
