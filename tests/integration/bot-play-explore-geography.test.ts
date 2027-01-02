import { expect, test } from "vitest";
import { setupBotPlayFixture, spokes } from "../support/bot-play-fixture.js";

const { explorationMap } = setupBotPlayFixture();

test("探索の12か所は相手ごとに数え、満杯の場所は同一地点の比較だけに残す", async () => {
  const { f, context, ids, link, explore, decide } = await explorationMap();
  await link(...spokes("広場", 11), ["広場", "広場0"], ...spokes("広場0", 11));
  const full = ids.get("広場0")!;
  const refuse = async (to?: string, links?: string[]) => {
    const before = await f.status(0);
    const asked = decide.mock.calls.length;
    await expect(f.send(0, explore("脇道", to, links))).rejects.toMatchObject({
      code: "EXPLORE_ROUTE_LIMIT",
      message: expect.stringContaining(ids.get("広場1")!),
    });
    expect(decide).toHaveBeenCalledTimes(asked);
    expect(await f.status(0)).toMatchObject({
      callsUsed: before.callsUsed,
      dailySp: before.dailySp,
    });
  };
  await refuse("広場0");
  await refuse(undefined, ["広場0", "広場1"]);
  const place = (await f.send(0, explore("新しい庭", undefined, ["広場1"])))
    .placeId as string;
  expect(decide.mock.calls[0]![2]).toMatchObject({
    neighbors: expect.arrayContaining([
      { id: full, label: "広場0", noExtraRoute: true },
    ]),
  });
  expect(await context().routesBetween(place, full)).toHaveLength(0);
  expect(await context().routesBetween(place, ids.get("広場1")!)).toHaveLength(
    1,
  );
  await refuse();
});

test("探索の指定先と戻り道を含めて新地点の道は12か所まで", async () => {
  const { f, context, link, explore } = await explorationMap();
  await link(...spokes("広場", 11), ["街道", "港"]);
  const links = spokes("広場", 11).map(([, name]) => name);
  await expect(
    f.send(0, explore("分かれ道", "街道", links)),
  ).rejects.toMatchObject({ code: "EXPLORE_ROUTE_LIMIT" });
  const place = (await f.send(0, explore("分かれ道", "街道", links.slice(1))))
    .placeId as string;
  expect(await context().routeNeighbors(place, undefined, 13)).toHaveLength(12);
});
