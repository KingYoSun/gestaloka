import { directPlacesOf } from "../world/locations.js";
import type { WorldContext } from "../world/store.js";

const latest = Number.MAX_SAFE_INTEGER;
// 同じ場所の別セッションの人物は20人ずつ示し、1回に読む所在は5ページ分までにする。
export const placePeopleLimit = 20;
const placePeopleScans = 5;

// 同じ場所にいる別のセッションの人物を、視点の人物から見える範囲で示す。所在を id 順に区切って読み、
// 21人目が見つかるか読む上限に達したところで次の起点を返す。
export async function readPlacePeople(
  context: WorldContext,
  place: string | undefined,
  after: string | undefined,
  read: {
    otherSessions(ids: string[]): Promise<{ actor_id: string }[]>;
    unseen(ids: Set<string>): Promise<Set<string>>;
    profiles(ids: string[]): Promise<{
      people: { actorId: string; profile: string[]; states: string[] }[];
    }>;
  },
) {
  const found: string[] = [];
  let cursor: string | null | undefined = after;
  for (
    let scan = 0;
    place &&
    cursor !== null &&
    found.length <= placePeopleLimit &&
    scan < placePeopleScans;
    scan++
  ) {
    const ids = await context.locationSubjects(place, latest, {
      after: cursor,
      limit: placePeopleLimit,
    });
    cursor = ids.length < placePeopleLimit ? null : ids.at(-1);
    const apart = new Set(
      (await read.otherSessions(ids)).map((row) => row.actor_id),
    );
    const hidden = await read.unseen(apart);
    for (const [id, places] of await directPlacesOf(
      context,
      ids.filter((id) => apart.has(id) && !hidden.has(id)),
    ))
      if (places.includes(place)) found.push(id);
  }
  const shown = found.slice(0, placePeopleLimit);
  const { people } = await read.profiles(shown);
  const names = await Promise.all(
    shown.map(async (id) => (await context.node(id))?.text ?? "参加者"),
  );
  await context.validate();
  return {
    people: people.map(({ actorId, profile, states }, i) => ({
      actorId,
      name: names[i]!,
      profile,
      states,
    })),
    next: found.length > placePeopleLimit ? shown.at(-1)! : (cursor ?? null),
  };
}
