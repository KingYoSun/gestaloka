import type {
  BoardCommand,
  BoardPost,
  BoardResult,
} from "@gestaloka/contracts";
import type pg from "pg";
import type { z } from "zod";
import { AccessError } from "../http/access-error.js";
import { derivedId } from "../world/model.js";
import type { WorldContext } from "../world/store.js";

// 場所の共有伝言（ADR-244）。品でも世界の記録でもないので、所持・保管・世界変更の操作は届かない。
export const placeBoardTable = `CREATE TABLE IF NOT EXISTS place_post(
    id uuid PRIMARY KEY,world_id uuid NOT NULL REFERENCES world_construction(id) ON DELETE CASCADE,
    place_id uuid NOT NULL,author_id uuid NOT NULL,body text NOT NULL,posted_at timestamptz NOT NULL DEFAULT now(),
    edited_at timestamptz,edited_by text CHECK(edited_by IN ('author','operator')),
    removed_at timestamptz,removed_by text CHECK(removed_by IN ('author','operator')));
  CREATE INDEX IF NOT EXISTS place_post_place ON place_post(world_id,place_id,posted_at,id);
  CREATE INDEX IF NOT EXISTS place_post_world ON place_post(world_id,posted_at,id);
  CREATE INDEX IF NOT EXISTS place_post_author ON place_post(author_id);`;

/** プレイヤーが共有伝言を使えるか。公開するまでは、環境変数を設定しない限り使えない（ADR-244）。 */
export const placeBoardOpen = () => process.env.PLACE_BOARD_ENABLED === "1";

type Db = Pick<pg.Pool, "query">;
type Row = {
  id: string;
  place_id: string;
  author_id: string;
  body: string | null;
  posted_at: Date;
  edited_at: Date | null;
  edited_by: "author" | "operator" | null;
  removed_at: Date | null;
  removed_by: "author" | "operator" | null;
};
const pageSize = 20;

/**
 * 人物ごとに、共有伝言の操作（共有）と初めてのNPC化（単独）の順序を決める。取引が終わるまで持つ。
 * 参加記録の行は使わない。通常の操作の確定や退会の削除処理も同じ行を押さえるので、それらと待ち合ってしまう。
 */
export async function lockBoardPlayer(
  db: Db,
  world: string,
  actor: string,
  mode: "use" | "assign",
) {
  await db.query(
    `SELECT pg_advisory_xact_lock${mode === "use" ? "_shared" : ""}(hashtextextended($1::uuid::text||':'||$2::uuid::text,244))`,
    [world, actor],
  );
}

/**
 * NPCになった人物は、担当者も元のプレイヤーも、担当が空いている間も使えない。担当NPCの判断に使う情報と行動を変えないためでもある。
 * 取引の中で呼ぶと、その取引が終わるまで、この人物の初めてのNPC化（npcs.put）を待たせる。
 */
export async function boardPlayer(db: Db, world: string, actor: string) {
  await lockBoardPlayer(db, world, actor, "use");
  const npc = await db.query(
    "SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2",
    [world, actor],
  );
  if (npc.rowCount)
    throw new AccessError(
      403,
      "BOARD_PLAYER_REQUIRED",
      "共有伝言は、プレイヤーの人物だけが使えます",
    );
}

/** 新しい順の1ページ。撤去した伝言は、本文を除いた記録だけを返す。place を省くのは運営の照会だけ。 */
export async function boardPage(
  db: Db,
  world: string,
  place: string | undefined,
  before: string | undefined,
  names: (ids: string[]) => Promise<Map<string, { text: string }> | undefined>,
) {
  const { rows } = await db.query<Row>(
    `SELECT id,place_id,author_id,CASE WHEN removed_at IS NULL THEN body END AS body,
       posted_at,edited_at,edited_by,removed_at,removed_by FROM place_post
     WHERE world_id=$1 AND ($2::uuid IS NULL OR place_id=$2) AND ($3::uuid IS NULL OR (posted_at,id)<
       (SELECT posted_at,id FROM place_post WHERE id=$3 AND world_id=$1 AND ($2::uuid IS NULL OR place_id=$2)))
     ORDER BY posted_at DESC,id DESC LIMIT ${pageSize + 1}`,
    [world, place ?? null, before ?? null],
  );
  const page = rows.slice(0, pageSize);
  const people = await names(page.map((row) => row.author_id));
  return {
    posts: page.map((row): z.infer<typeof BoardPost> => ({
      postId: row.id,
      placeId: row.place_id,
      authorId: row.author_id,
      author: people?.get(row.author_id)?.text ?? "人物",
      postedAt: row.posted_at.toISOString(),
      ...(row.body !== null && { text: row.body }),
      ...(row.edited_at && {
        edited: { at: row.edited_at.toISOString(), by: row.edited_by! },
      }),
      ...(row.removed_at && {
        removed: { at: row.removed_at.toISOString(), by: row.removed_by! },
      }),
    })),
    next: rows.length > pageSize ? page.at(-1)!.id : null,
  };
}

// 本人か運営が、残っている伝言を1件だけ書き換えるか撤去する。拠点の登録者かどうかは見ない。
async function change(
  db: Db,
  world: string,
  post: string,
  text: string | undefined,
  by: { author: string; place?: string } | "operator",
) {
  const self = by === "operator" ? undefined : by;
  return (
    await db.query<{ author_id: string; place_id: string }>(
      `UPDATE place_post SET ${
        text === undefined
          ? "removed_at=now(),removed_by=$3"
          : "body=$6,edited_at=now(),edited_by=$3"
      } WHERE id=$1 AND world_id=$2 AND removed_at IS NULL
       AND ($4::uuid IS NULL OR author_id=$4) AND ($5::uuid IS NULL OR place_id=$5)
       RETURNING author_id,place_id`,
      [
        post,
        world,
        self ? "author" : "operator",
        self?.author ?? null,
        self?.place ?? null,
        ...(text === undefined ? [] : [text]),
      ],
    )
  ).rows[0];
}

const missing = (message: string) =>
  new AccessError(404, "BOARD_POST_NOT_FOUND", message);

/** 応答は保存されて再送に使うので、本文を入れない。 */
export async function boardCommand(
  db: Db,
  world: string,
  actor: string,
  input: z.infer<typeof BoardCommand>,
  here: () => Promise<string>,
): Promise<z.infer<typeof BoardResult>> {
  if (input.action === "post") {
    const postId = derivedId(`${input.requestId}:board`);
    await db.query(
      "INSERT INTO place_post(id,world_id,place_id,author_id,body) VALUES($1,$2,$3,$4,$5)",
      [postId, world, await here(), actor, input.text],
    );
    return { postId, state: "posted", message: "この場所に伝言を残しました" };
  }
  const { postId } = input;
  // 書き換えは、その場所へ新しい文を出すことなので、投稿と同じ条件を確かめる。撤去は離れていても出禁でもできる。
  const editing = input.action === "edit";
  const changed = await change(
    db,
    world,
    postId,
    editing ? input.text : undefined,
    { author: actor, ...(editing && { place: await here() }) },
  );
  if (!changed)
    throw missing(
      editing
        ? "本人が今いる場所に残した伝言のIDを指定してください"
        : "本人が残した伝言のIDを指定してください",
    );
  return editing
    ? { postId, state: "edited", message: "伝言を書き換えました" }
    : { postId, state: "removed", message: "伝言を撤去しました" };
}

/** 管理操作での編集と撤去。投稿者へ知らせる文も返す。 */
export async function moderatePost(
  db: Db,
  context: WorldContext,
  world: string,
  post: string,
  text?: string,
) {
  const changed = await change(db, world, post, text, "operator");
  if (!changed) throw missing("残っている伝言のIDを指定してください");
  const place = (await context.node(changed.place_id))?.text ?? "場所";
  return {
    authorId: changed.author_id,
    placeId: changed.place_id,
    notice: `運営が、「${place}」に残したあなたの伝言（${post}）を${text === undefined ? "撤去しました" : "書き換えました"}。`,
  };
}
