import type pg from "pg";
import type { z } from "zod";
import { STORY_IMAGE_MAX_BYTES } from "@gestaloka/contracts";
import { storeStoryImage, images, imagePath } from "../runtime/images.js";
import { staticWebp } from "../runtime/player-icons.js";
import { AccessError } from "./access-error.js";
import type {
  StoryList,
  StoryEdit,
  StoryDelete,
  StoryListQuery,
  StoryPost,
  StoryRead,
  StoryReadQuery,
  StoryDates,
  StoryCharacterQuery,
} from "@gestaloka/contracts";
import { defineSchema } from "../schema.js";

const fingerprint = (json: string) =>
  `encode(sha256(convert_to((${json})::text,'UTF8')),'hex')`;

export async function setupStories(pool: pg.Pool) {
  await defineSchema(
    pool,
    `SELECT pg_advisory_xact_lock(hashtext('player_story_setup'));
  CREATE TABLE IF NOT EXISTS player_story (
    id uuid PRIMARY KEY, world_id uuid NOT NULL, world_title text NOT NULL,
    author_id uuid NOT NULL, author text NOT NULL, title text NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  ALTER TABLE player_story ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
    ADD COLUMN IF NOT EXISTS suspended boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS last_hold_at timestamptz,
    ADD COLUMN IF NOT EXISTS public boolean NOT NULL DEFAULT false;
  CREATE INDEX IF NOT EXISTS player_story_owner ON player_story(author_id,id);
  CREATE INDEX IF NOT EXISTS player_story_active_latest ON player_story(published_at,id) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_active_world ON player_story(world_id,published_at,id) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_active_author ON player_story(md5(author),published_at,id) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_active_world_author ON player_story(world_id,md5(author),published_at,id) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_active_player ON player_story(md5('stories:' || author_id::text),published_at,id) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_active_title ON player_story(md5(title),published_at,id) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_active_author_order ON player_story(lower(left(author,128)),id) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_active_title_order ON player_story(lower(left(title,128)),id) WHERE deleted_at IS NULL;
  DROP INDEX IF EXISTS player_story_latest,player_story_world,player_story_author,player_story_world_author,
    player_story_player,player_story_title,player_story_author_order,player_story_title_order;
  CREATE TABLE IF NOT EXISTS player_story_episode (
    story_id uuid NOT NULL REFERENCES player_story(id) ON DELETE CASCADE,
    number integer NOT NULL, request_id uuid NOT NULL UNIQUE, body text NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(story_id,number)
  );
  ALTER TABLE player_story_episode ADD COLUMN IF NOT EXISTS image text,
    ADD COLUMN IF NOT EXISTS suspended boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS deleted_at timestamptz, ADD COLUMN IF NOT EXISTS title text,
    ADD COLUMN IF NOT EXISTS image_key text, ADD COLUMN IF NOT EXISTS thumbnail_key text;
  CREATE INDEX IF NOT EXISTS player_story_episode_active_number ON player_story_episode(story_id,number) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_episode_active_date ON player_story_episode(story_id,published_at,number) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_episode_active_image_key ON player_story_episode(story_id,number) WHERE deleted_at IS NULL AND image_key IS NOT NULL;
  CREATE INDEX IF NOT EXISTS player_story_episode_image_key ON player_story_episode(image_key) WHERE image_key IS NOT NULL;
  CREATE INDEX IF NOT EXISTS player_story_episode_thumbnail_key ON player_story_episode(thumbnail_key) WHERE thumbnail_key IS NOT NULL;
  DROP INDEX IF EXISTS player_story_episode_date,player_story_episode_active_image;
  DO $$ BEGIN
    IF NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='player_story'::regclass AND attname='updated_at' AND NOT attisdropped) THEN
      ALTER TABLE player_story ADD COLUMN updated_at timestamptz;
      UPDATE player_story s SET updated_at=GREATEST(s.published_at,(
        SELECT max(published_at) FROM player_story_episode WHERE story_id=s.id
      ));
      ALTER TABLE player_story ALTER COLUMN updated_at SET DEFAULT now(), ALTER COLUMN updated_at SET NOT NULL;
    END IF;
    IF to_regclass('player_story_request') IS NULL THEN
      CREATE TABLE player_story_request (
        id uuid PRIMARY KEY, story_id uuid NOT NULL REFERENCES player_story(id) ON DELETE CASCADE,
        episode integer NOT NULL, fingerprint text NOT NULL, deleted text
      );
      INSERT INTO player_story_request(id,story_id,episode,fingerprint)
      SELECT e.request_id,e.story_id,e.number,
        ${fingerprint(`jsonb_build_array('post',
          CASE WHEN e.request_id=s.id THEN s.title END,
          CASE WHEN e.request_id=s.id THEN s.author END,
          e.body,e.image)`)}
      FROM player_story_episode e JOIN player_story s ON s.id=e.story_id;
    END IF;
  END $$;
  CREATE INDEX IF NOT EXISTS player_story_active_updated ON player_story(updated_at,id) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_public_updated ON player_story(updated_at,id) WHERE deleted_at IS NULL AND public;
  CREATE INDEX IF NOT EXISTS player_story_active_world_updated ON player_story(world_id,updated_at,id) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_active_author_updated ON player_story(md5(author),updated_at,id) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_active_world_author_updated ON player_story(world_id,md5(author),updated_at,id) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_active_player_updated ON player_story(md5('stories:' || author_id::text),updated_at,id) WHERE deleted_at IS NULL;
  CREATE INDEX IF NOT EXISTS player_story_active_title_updated ON player_story(md5(title),updated_at,id) WHERE deleted_at IS NULL;
  CREATE TABLE IF NOT EXISTS player_story_bookmark (
    user_id uuid NOT NULL, story_id uuid NOT NULL REFERENCES player_story(id) ON DELETE CASCADE,
    PRIMARY KEY(user_id,story_id)
  );
  CREATE TABLE IF NOT EXISTS player_story_character (
    story_id uuid NOT NULL REFERENCES player_story(id) ON DELETE CASCADE,
    actor_id uuid NOT NULL,
    PRIMARY KEY(story_id,actor_id)
  );
  CREATE INDEX IF NOT EXISTS player_story_character_actor ON player_story_character(actor_id,story_id);`,
  );
}

const playerKey = "md5('stories:' || author_id::text)";
const ownedCharacters = (
  user: string,
) => `SELECT a.construction_id AS world_id,a.actor_id
  FROM world_access a JOIN world_subject s ON s.id=a.subject_id
  WHERE s.user_id=${user} AND s.active AND a.role='player' AND a.actor_id IS NOT NULL`;
const playerWorlds = (user: string) =>
  `SELECT world_id FROM (${ownedCharacters(user)}) own`;
const availableCharacters = (
  user: string,
  matches: (column: string) => string,
  limit?: number,
) => {
  const friends = (
    from: string,
    to: string,
  ) => `(SELECT ${to} FROM player_friend
    WHERE world_id=own.world_id AND ${from}=own.actor_id AND accepted AND ${matches(to)}
    ${limit ? `ORDER BY ${to} LIMIT ${limit}` : ""})`;
  return `SELECT own.world_id,c.actor_id
    FROM (${ownedCharacters(user)}) own CROSS JOIN LATERAL (
      SELECT own.actor_id WHERE ${matches("own.actor_id")}
      UNION ALL ${friends("proposer", "recipient")}
      UNION ALL ${friends("recipient", "proposer")}
    ) c`;
};
/** 一般公開の作品は誰でも読める。ログインしていない閲覧者（null）には一般公開の作品だけを索引から読む。 */
const visible = (user: string | null) =>
  user ? `(public OR world_id IN (${playerWorlds("$1")}))` : "public";
const activeEpisode = "deleted_at IS NULL AND NOT suspended";
const readableStory = (user: string | null) =>
  `deleted_at IS NULL AND ${visible(user)} AND
    (${user ? "author_id=$1 OR" : ""} (NOT suspended AND EXISTS (
      SELECT 1 FROM player_story_episode WHERE story_id=player_story.id AND ${activeEpisode})))`;
const bookmarked = `EXISTS (SELECT 1 FROM player_story_bookmark
  WHERE user_id=$1 AND story_id=player_story.id)`;
const columns = `id,world_id AS "worldId",world_title AS "worldTitle",title,author,
  ${playerKey} AS player,published_at,coalesce(author_id=$1,false) AS mine,public,${bookmarked} AS bookmarked`;
type StoryRow = Omit<z.infer<typeof StoryRead>["story"], "publishedAt"> & {
  published_at: Date;
};
/** 一覧の右端に出す、画像のある最新の話の添付画像。 */
const coverImage = (
  column: string,
) => `(SELECT ${column} FROM player_story_episode
  WHERE story_id=player_story.id AND ${activeEpisode} AND NOT player_story.suspended AND image_key IS NOT NULL ORDER BY number DESC LIMIT 1)`;
/** 一覧の左端に出す、投稿者がその世界で使う人物のアイコン。 */
const authorIcon = (column: string) => `(SELECT ${column} FROM world_access a
  JOIN world_subject s ON s.id=a.subject_id JOIN world_player_icon i ON i.player_id=a.id
  WHERE s.user_id=player_story.author_id AND s.active AND a.construction_id=player_story.world_id
  AND a.role='player' ORDER BY a.id LIMIT 1)`;
export type StoryCard = {
  title: string;
  author: string;
  worldTitle: string;
  number: number;
  episodeTitle: string | null;
  body: string;
  image: string | null;
  icon: string | null;
};
const storyView = ({ published_at, ...story }: StoryRow) => ({
  ...story,
  publishedAt: published_at.toISOString(),
});
const pageSize = 50;
const missing = () =>
  new AccessError(
    404,
    "STORY_NOT_FOUND",
    "作品または指定した話が見つかりません",
  );
const storyOrder = {
  updated: ["updated_at", "id"],
  newest: ["published_at", "id"],
  oldest: ["published_at", "id"],
  player: [playerKey, "published_at", "id"],
  author: ["lower(left(author,128))", "lower(author)", "id"],
  title: ["lower(left(title,128))", "lower(title)", "id"],
};
function dateWhere(
  values: (string | number | null)[],
  { since, until }: { since?: string | undefined; until?: string | undefined },
) {
  const predicates: string[] = [];
  if (since)
    predicates.push(
      `published_at >= ($${values.push(since)}::date::timestamp AT TIME ZONE 'Asia/Tokyo')`,
    );
  if (until)
    predicates.push(
      `published_at < (($${values.push(until)}::date + 1)::timestamp AT TIME ZONE 'Asia/Tokyo')`,
    );
  return predicates;
}

export class Stories {
  constructor(private readonly pool: pg.Pool) {}

  /** 検索エンジン向けに、一般公開の作品を更新の新しい順に、サイトマップ1ファイルの上限の5万件まで返す。 */
  async sitemap() {
    const { rows } = await this.pool.query<{ id: string; updated_at: Date }>(
      `SELECT id,updated_at FROM player_story WHERE ${readableStory(null)}
       ORDER BY updated_at DESC,id DESC LIMIT 50000`,
    );
    return rows;
  }

  /** ADR-174: SNSのカードに出す話。ログインしないクローラーに見せるので、一般公開の作品だけを読む。 */
  async card(id: string, episode: number | undefined) {
    const {
      rows: [card],
    } = await this.pool.query<StoryCard>(
      `SELECT player_story.title,author,world_title AS "worldTitle",e.number,e.episode AS "episodeTitle",
       e.body,e.image_key AS image,${authorIcon("i.image_key")} AS icon
       FROM player_story CROSS JOIN LATERAL (SELECT number,title AS episode,left(body,400) AS body,image_key
         FROM player_story_episode WHERE story_id=player_story.id AND ${activeEpisode}
         AND ($2::integer IS NULL OR number=$2) ORDER BY number LIMIT 1) e
       WHERE id=$1 AND ${readableStory(null)}`,
      [id, episode ?? null],
    );
    return card;
  }

  /** 画像を差し替えた後も古いURLから取得できないよう、現在の参照を確認する。 */
  async servesImage(key: string) {
    const { rowCount } = await this.pool.query(
      `SELECT 1 WHERE EXISTS (SELECT 1 FROM world_player_icon WHERE image_key=$1)
        OR EXISTS (SELECT 1 FROM world_npc_icon WHERE image_key=$1)
        OR EXISTS (SELECT 1 FROM player_device WHERE icon_key=$1)
        OR EXISTS (SELECT 1 FROM player_story_episode e JOIN player_story s ON s.id=e.story_id
          WHERE (e.image_key=$1 OR e.thumbnail_key=$1) AND e.deleted_at IS NULL AND s.deleted_at IS NULL
          AND NOT e.suspended AND NOT s.suspended)`,
      [key],
    );
    return !!rowCount;
  }

  async worlds(
    user: string,
    {
      before,
      worldId,
    }: { before?: string | undefined; worldId?: string | undefined },
  ) {
    const { rows } = await this.pool.query<{ id: string; title: string }>(
      `SELECT id,public_title AS title FROM world_construction
       WHERE id IN (${playerWorlds("$1")}) AND ($2::uuid IS NULL OR id<$2) AND ($3::uuid IS NULL OR id=$3)
       ORDER BY id DESC LIMIT 51`,
      [user, before ?? null, worldId ?? null],
    );
    return {
      items: rows.slice(0, 50),
      next: rows.length > 50 ? rows[49]!.id : null,
    };
  }

  async characters(
    user: string,
    { worldId, storyId, before }: z.infer<typeof StoryCharacterQuery>,
  ) {
    const after = (column: string) =>
      `${column}>coalesce($4::uuid,'00000000-0000-0000-0000-000000000000')`;
    const { rows } = await this.pool.query<{ id: string; selected: boolean }>(
      `SELECT actor_id AS id,bool_or(selected) AS selected FROM (
         SELECT actor_id,false AS selected FROM (${availableCharacters("$1", after, pageSize + 1)}) available WHERE world_id=$2
         UNION ALL
         (SELECT c.actor_id,true FROM player_story_character c JOIN player_story s ON s.id=c.story_id
          WHERE s.id=$3 AND s.world_id=$2 AND s.author_id=$1 AND s.deleted_at IS NULL AND ${after("c.actor_id")}
          ORDER BY c.actor_id LIMIT ${pageSize + 1})
       ) candidates
       GROUP BY actor_id ORDER BY actor_id LIMIT ${pageSize + 1}`,
      [user, worldId, storyId ?? null, before ?? null],
    );
    const items = rows.slice(0, pageSize);
    return { items, next: rows.length > pageSize ? items.at(-1)!.id : null };
  }

  async list(
    user: string | null,
    query: z.infer<typeof StoryListQuery>,
  ): Promise<z.infer<typeof StoryList>> {
    if (query.character && !user) return { items: [], next: null };
    const values = [user];
    const filters = [readableStory(user), ...dateWhere(values, query)];
    if (query.bookmarked) filters.push(bookmarked);
    if (query.worldId) filters.push(`world_id=$${values.push(query.worldId)}`);
    if (query.player)
      filters.push(`${playerKey}=$${values.push(query.player)}`);
    if (query.character === "mine")
      filters.push(`EXISTS (SELECT 1 FROM (${ownedCharacters("$1")}) own
        JOIN player_story_character c USING(actor_id)
        WHERE c.story_id=player_story.id AND own.world_id=player_story.world_id)`);
    else if (query.character) {
      const character = `$${values.push(query.character)}`;
      filters.push(`id IN (SELECT story_id FROM player_story_character WHERE actor_id=${character})
        AND EXISTS (SELECT 1 FROM (${availableCharacters("$1", (column) => `${column}=${character}`)}) available
        WHERE available.world_id=player_story.world_id)`);
    }
    for (const field of ["author", "title"] as const) {
      if (!query[field]) continue;
      const value = `$${values.push(query[field])}`;
      filters.push(`md5(${field})=md5(${value}) AND ${field}=${value}`);
    }
    const sort = query.sort ?? "updated";
    const order = storyOrder[sort];
    const descending = sort === "updated" || sort === "newest";
    if (query.before)
      filters.push(
        `(${order.join(",")})${descending ? "<" : ">"}(SELECT ${order.join(",")} FROM player_story WHERE id=$${values.push(query.before)} AND ${visible(user)})`,
      );
    const { rows } = await this.pool.query<
      StoryRow & {
        updated_at: Date;
        latestEpisode: number;
        image: string | null;
        icon: string | null;
      }
    >(
      `SELECT ${columns},updated_at,(SELECT max(number) FROM player_story_episode
       WHERE story_id=player_story.id AND deleted_at IS NULL AND (NOT suspended OR author_id=$1)) AS "latestEpisode",
       ${coverImage("thumbnail_key")} AS image,${authorIcon("i.image_key")} AS icon
       FROM player_story WHERE ${filters.join(" AND ")}
       ORDER BY ${order.map((field) => `${field} ${descending ? "DESC" : "ASC"}`).join(",")} LIMIT ${pageSize + 1}`,
      values,
    );
    // 画像は読める人だけに名前を渡し、名前で引く公開の配信でキャッシュさせる(ADR-175)。
    const items = rows
      .slice(0, pageSize)
      .map(({ updated_at, image, icon, ...story }) => ({
        ...storyView(story),
        updatedAt: updated_at.toISOString(),
        hasImage: image !== null,
        hasIcon: icon !== null,
        image: imagePath(image),
        icon: imagePath(icon),
      }));
    return { items, next: rows.length > pageSize ? items.at(-1)!.id : null };
  }

  async read(
    user: string | null,
    id: string,
    query: z.infer<typeof StoryReadQuery>,
  ): Promise<z.infer<typeof StoryRead>> {
    const {
      rows: [story],
    } = await this.pool.query<StoryRow>(
      `SELECT ${columns} FROM player_story WHERE id=$2 AND ${readableStory(user)}`,
      [user, id],
    );
    if (!story) throw missing();
    const available = story.mine ? "deleted_at IS NULL" : activeEpisode;
    const values: (string | number)[] = [id];
    const filters = ["story_id=$1", available, ...dateWhere(values, query)];
    const byDate = query.sort === "newest" || query.sort === "oldest";
    const descending = query.sort === "newest";
    const comparator = descending ? "<" : ">";
    if (query.after) {
      const after = `$${values.push(Number(query.after))}`;
      filters.push(
        byDate
          ? `(published_at,number)${comparator}(SELECT published_at,number FROM player_story_episode WHERE story_id=$1 AND number=${after})`
          : `number>${after}`,
      );
    }
    const direction = descending ? "DESC" : "ASC";
    const [page, entry] = await Promise.all([
      this.pool.query<{
        number: number;
        published_at: Date;
        title: string | null;
      }>(
        `SELECT number,published_at,title FROM player_story_episode WHERE ${filters.join(" AND ")}
         ORDER BY ${byDate ? `published_at ${direction},` : ""}number ${direction} LIMIT ${pageSize + 1}`,
        values,
      ),
      this.pool.query<{
        number: number;
        title: string | null;
        body: string;
        published_at: Date;
        previous: number | null;
        next: number | null;
        has_image: boolean;
        image_key: string | null;
      }>(
        `SELECT current.number,title,body,published_at,image_key IS NOT NULL AS has_image,
         CASE WHEN $3::boolean THEN image_key END AS image_key,
         (SELECT number FROM player_story_episode WHERE story_id=$1 AND ${available}
          AND number<current.number ORDER BY number DESC LIMIT 1) AS previous,
         (SELECT number FROM player_story_episode WHERE story_id=$1 AND ${available}
          AND number>current.number ORDER BY number LIMIT 1) AS next
         FROM player_story_episode current WHERE story_id=$1 AND ${available}
         AND ($2::integer IS NULL OR current.number=$2) ORDER BY current.number LIMIT 1`,
        [id, query.episode ?? null, query.image === "1"],
      ),
    ]);
    const selected = entry.rows[0];
    if (!selected) throw missing();
    const image =
      selected.image_key && (await images().get(selected.image_key));
    const episodes = page.rows.slice(0, pageSize).map((row) => ({
      number: row.number,
      publishedAt: row.published_at.toISOString(),
      ...(row.title !== null && { title: row.title }),
    }));
    return {
      story: storyView(story),
      episodes,
      episode: {
        number: selected.number,
        ...(selected.title !== null && { title: selected.title }),
        body: selected.body,
        publishedAt: selected.published_at.toISOString(),
        hasImage: selected.has_image,
        ...(image && { image: image.toString("base64") }),
      },
      hasNextEpisode: selected.next !== null,
      previousEpisode: selected.previous,
      nextEpisode: selected.next,
      next: page.rows.length > pageSize ? episodes.at(-1)!.number : null,
    };
  }

  /** Counts only stories and episodes that are still published. */
  async stats(
    user: string,
    { worldId, since, until }: z.infer<typeof StoryDates> & { worldId: string },
  ) {
    const values = [user, worldId];
    const period = dateWhere(values, { since, until })
      .map((predicate) => ` AND ${predicate}`)
      .join("");
    const { rows } = await this.pool.query<Record<string, number>>(
      `SELECT (SELECT count(*)::int FROM player_story
         WHERE world_id=$2 AND ${readableStory(user)}${period}) AS stories,
       count(*)::int AS episodes,
       count(*) FILTER (WHERE number=1)::int AS "firstEpisodes",
       count(*) FILTER (WHERE number>1)::int AS "continuedEpisodes",
       count(DISTINCT author_id)::int AS players
       FROM player_story_episode JOIN (SELECT id AS story_id,author_id FROM player_story
         WHERE world_id=$2 AND ${readableStory(user)}) story USING(story_id)
       WHERE deleted_at IS NULL AND (NOT suspended OR author_id=$1)${period}`,
      values,
    );
    return { worldId, since, until, ...rows[0] };
  }

  async bookmark(user: string, id: string, saved: boolean) {
    if (saved) {
      const {
        rows: [result],
      } = await this.pool.query<{ available: boolean }>(
        `WITH available AS (SELECT id FROM player_story WHERE id=$2 AND ${readableStory(user)}),
         saved AS (
           INSERT INTO player_story_bookmark(user_id,story_id) SELECT $1,id FROM available
           ON CONFLICT DO NOTHING
         ) SELECT EXISTS (SELECT 1 FROM available) AS available`,
        [user, id],
      );
      if (!result?.available) return undefined;
    } else {
      await this.pool.query(
        "DELETE FROM player_story_bookmark WHERE user_id=$1 AND story_id=$2",
        [user, id],
      );
    }
    return { bookmarked: saved };
  }

  async post(
    user: string,
    world: string,
    input: z.infer<typeof StoryPost | typeof StoryEdit | typeof StoryDelete>,
  ) {
    const incomingImage = "image" in input ? input.image : undefined;
    const stored =
      incomingImage == null
        ? null
        : await storeStoryImage(
            await staticWebp(incomingImage, STORY_IMAGE_MAX_BYTES, 1600).catch(
              () => {
                throw new AccessError(
                  400,
                  "STORY_IMAGE_INVALID",
                  "JPEG・PNG・WebPの静止画を指定してください（5MiB以下、長辺4096px以下）",
                );
              },
            ),
          );
    const image = stored?.image ?? null;
    const db = await this.pool.connect();
    const storyId = "storyId" in input ? input.storyId : input.requestId;
    const posting = !("operation" in input);
    const creation = !("storyId" in input);
    const add = [
      ...new Set(
        creation
          ? input.characters
          : "addCharacters" in input
            ? input.addCharacters
            : [],
      ),
    ].sort();
    const remove = [
      ...new Set("removeCharacters" in input ? input.removeCharacters : []),
    ].sort();
    const payload = JSON.stringify(
      posting
        ? [
            "post",
            creation ? input.title : null,
            creation ? input.author : null,
            input.body,
            image,
            ...(input.episodeTitle === undefined ? [] : [input.episodeTitle]),
            ...(creation && input.public ? [true] : []),
            ...(add.length ? [{ add }] : []),
          ]
        : input.operation === "delete"
          ? ["delete", input.episode]
          : [
              "edit",
              input.episode,
              input.title,
              input.author,
              input.body,
              input.image !== undefined,
              image,
              input.episodeTitle !== undefined,
              input.episodeTitle,
              ...(input.public === undefined ? [] : [input.public]),
              ...(add.length || remove.length ? [{ add, remove }] : []),
            ],
    );
    try {
      await db.query("BEGIN");
      if (creation) {
        await db.query(
          `INSERT INTO player_story(id,world_id,world_title,author_id,author,title,public)
           SELECT $1,c.id,c.public_title,$3,$4,$5,$6 FROM world_construction c
           WHERE c.id=$2 AND c.id IN (${playerWorlds("$3")}) ON CONFLICT(id) DO NOTHING`,
          [storyId, world, user, input.author, input.title, !!input.public],
        );
      }
      const {
        rows: [story],
      } = await db.query<{
        author_id: string;
        world_id: string;
        deleted_at: Date | null;
      }>(
        "SELECT author_id,world_id,deleted_at FROM player_story WHERE id=$1 FOR UPDATE",
        [storyId],
      );
      if (!story || story.author_id !== user || story.world_id !== world)
        return "forbidden";
      const {
        rows: [previous],
      } = await db.query<{
        episode: number;
        matches: boolean;
        deleted: "story" | "episode" | null;
      }>(
        `SELECT episode,deleted,story_id=$1 AND fingerprint=${fingerprint("$3::jsonb")} AS matches
         FROM player_story_request WHERE id=$2`,
        [storyId, input.requestId, payload],
      );
      if (previous)
        return previous.matches
          ? {
              storyId,
              episode: previous.episode,
              ...(previous.deleted && { deleted: previous.deleted }),
            }
          : "conflict";
      if (story.deleted_at) return "missing";
      if (add.length) {
        const added = await db.query<{ count: number }>(
          `WITH allowed AS (
             SELECT DISTINCT actor_id FROM (${availableCharacters("$1", (column) => `${column}=ANY($3::uuid[])`)}) available
             WHERE world_id=$2
           ), saved AS (
             INSERT INTO player_story_character(story_id,actor_id)
             SELECT $4,actor_id FROM allowed ON CONFLICT DO NOTHING
           ) SELECT count(*)::int AS count FROM allowed`,
          [user, world, add, storyId],
        );
        if (added.rows[0]!.count !== add.length) return "invalid-characters";
      }
      if (remove.length)
        await db.query(
          "DELETE FROM player_story_character WHERE story_id=$1 AND actor_id=ANY($2::uuid[])",
          [storyId, remove],
        );
      let episode: number;
      let deleted: "story" | "episode" | undefined;
      if (posting) {
        const inserted = await db.query<{ number: number }>(
          `INSERT INTO player_story_episode(story_id,number,request_id,body,image_key,title,thumbnail_key)
           VALUES($1,coalesce((SELECT number FROM player_story_episode
             WHERE story_id=$1 ORDER BY number DESC LIMIT 1),0)+1,$2,$3,$4,$5,$6)
           ON CONFLICT(request_id) DO NOTHING RETURNING number`,
          [
            storyId,
            input.requestId,
            input.body,
            image,
            input.episodeTitle ?? null,
            stored?.thumbnail ?? null,
          ],
        );
        if (!inserted.rows[0]) return "conflict";
        episode = inserted.rows[0].number;
      } else if (input.operation === "delete") {
        episode = input.episode ?? 1;
        if (input.episode !== undefined) {
          const changed = await db.query(
            "UPDATE player_story_episode SET deleted_at=now() WHERE story_id=$1 AND number=$2 AND deleted_at IS NULL",
            [storyId, episode],
          );
          if (!changed.rowCount) return "missing";
        }
        const removed = await db.query(
          `UPDATE player_story SET deleted_at=now() WHERE id=$1 AND ($2::boolean OR NOT EXISTS (
            SELECT 1 FROM player_story_episode WHERE story_id=$1 AND deleted_at IS NULL
          ))`,
          [storyId, input.episode === undefined],
        );
        deleted = removed.rowCount ? "story" : "episode";
      } else {
        episode = input.episode ?? 1;
        if (input.episode !== undefined) {
          const updated = await db.query(
            `UPDATE player_story_episode SET body=coalesce($3,body),image_key=CASE WHEN $4 THEN $5 ELSE image_key END,
             thumbnail_key=CASE WHEN $4 THEN $8 ELSE thumbnail_key END,image=CASE WHEN $4 THEN NULL ELSE image END,
             title=CASE WHEN $6 THEN $7 ELSE title END
             WHERE story_id=$1 AND number=$2 AND deleted_at IS NULL`,
            [
              storyId,
              episode,
              input.body ?? null,
              input.image !== undefined,
              image,
              input.episodeTitle !== undefined,
              input.episodeTitle ?? null,
              stored?.thumbnail ?? null,
            ],
          );
          if (!updated.rowCount) return "missing";
        }
      }
      const journal = await db.query(
        `INSERT INTO player_story_request(id,story_id,episode,fingerprint,deleted)
         VALUES($1,$2,$3,${fingerprint("$4::jsonb")},$5) ON CONFLICT(id) DO NOTHING`,
        [input.requestId, storyId, episode, payload, deleted ?? null],
      );
      if (!journal.rowCount) return "conflict";
      if (posting || input.operation === "edit")
        await db.query(
          "UPDATE player_story SET updated_at=clock_timestamp(),title=coalesce($2,title),author=coalesce($3,author),public=coalesce($4,public) WHERE id=$1",
          [
            storyId,
            posting ? null : (input.title ?? null),
            posting ? null : (input.author ?? null),
            posting ? null : (input.public ?? null),
          ],
        );
      await db.query("COMMIT");
      return { storyId, episode, ...(deleted && { deleted }) };
    } finally {
      try {
        await db.query("ROLLBACK");
      } finally {
        db.release();
      }
    }
  }
}
