import { beforeAll, expect, test } from "vitest";
import { createApp } from "../../apps/api/src/app.js";
import { locationRecords } from "../../packages/server/src/world/locations.js";
import { setupBotPlayFixture } from "../support/bot-play-fixture.js";

const botPlay = setupBotPlayFixture();
const { fixture, isolated } = botPlay;
let access: typeof botPlay.access, auth: typeof botPlay.auth;
beforeAll(() => {
  ({ access, auth } = botPlay);
});

test("同じ場所の別セッションの人物を、プレイ画面と観戦画面で20人ずつ読む", async () => {
  // 広場には本人のほかに23人がいる。人物2は離れた場所にいる。
  const f = await fixture(25);
  const [viewer, host, , hidden, joinedHost, , guest] = f.actors;
  const app = await createApp(
    access,
    auth.identity,
    undefined,
    auth.operations,
  );
  const read = async (query: string) => {
    const response = await app.inject({
      method: "GET",
      url: `/api/worlds/${f.world}/place/people?${query}`,
      headers: { cookie: f.people[0]!.cookie },
    });
    return {
      status: response.statusCode,
      page: response.json() as {
        people: { actorId: string; name: string; profile: string[] }[];
        next: string | null;
      },
    };
  };
  try {
    const [location] = await locationRecords(f.store.context(f.graph), hidden!);
    await isolated.databases.postgres.query(
      "INSERT INTO bot_stealth(world_id,actor_id,id,place_id,discovered) VALUES($1,$2,$3,$4,$5)",
      [f.world, hidden, location!.id, f.place, []],
    );
    await f.send(4, { command: "contact", targetId: host });
    await f.send(0, { command: "contact", targetId: guest });
    // 本人・同席者・離れた場所の人物・隠れた人物を除く21人が、2ページに分かれて届く。
    const first = await read("");
    expect(first.status).toBe(200);
    expect(first.page.people).toHaveLength(20);
    expect(first.page.next).toBe(first.page.people.at(-1)!.actorId);
    const second = await read(`after=${first.page.next}`);
    expect(second.page).toMatchObject({ next: null });
    const shown = [...first.page.people, ...second.page.people];
    expect(shown.map((p) => p.actorId).sort()).toEqual(
      f.actors.filter((_, i) => ![0, 2, 3, 6].includes(i)).sort(),
    );
    expect(shown).toContainEqual(
      expect.objectContaining({ actorId: joinedHost, name: "人物4" }),
    );
    // 観戦では観戦対象の視点で読み、観戦対象と同じセッションの人物を除く。
    expect((await read(`view=spectate&actorId=${host}`)).status).toBe(404);
    await auth.operations.spectating(f.people[1]!.id, true);
    const watched = [];
    for (let after = ""; ;) {
      const { status, page } = await read(
        `view=spectate&actorId=${host}${after}`,
      );
      expect(status).toBe(200);
      watched.push(...page.people.map((p) => p.actorId));
      if (!page.next) break;
      after = `&after=${page.next}`;
    }
    expect(watched).toEqual(expect.arrayContaining([viewer, guest]));
    expect(watched).not.toContain(host);
    expect(watched).not.toContain(joinedHost);
    expect(watched).not.toContain(hidden);
  } finally {
    await app.close();
  }
}, 120000);
