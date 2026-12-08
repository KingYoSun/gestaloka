import { createHash } from "node:crypto";
import { AwsClient } from "aws4fetch";
import type pg from "pg";
import sharp from "sharp";
import { z } from "zod";

const Environment = z.object({
  OBJECT_STORAGE_ENDPOINT: z.url(),
  OBJECT_STORAGE_BUCKET: z.string().min(1),
  OBJECT_STORAGE_REGION: z.string().min(1).default("auto"),
  OBJECT_STORAGE_ACCESS_KEY_ID: z.string().min(1),
  OBJECT_STORAGE_SECRET_ACCESS_KEY: z.string().min(1),
});

/** ADR-173: 画像はWebPの内容のsha256を名前にしてS3互換のオブジェクトストレージへ置く。消すのは退会のときだけ。 */
export class ImageStore {
  readonly #client: AwsClient;
  readonly #base: string;
  constructor(environment: NodeJS.ProcessEnv) {
    const config = Environment.parse(environment);
    this.#client = new AwsClient({
      accessKeyId: config.OBJECT_STORAGE_ACCESS_KEY_ID,
      secretAccessKey: config.OBJECT_STORAGE_SECRET_ACCESS_KEY,
      region: config.OBJECT_STORAGE_REGION,
      service: "s3",
    });
    this.#base = `${config.OBJECT_STORAGE_ENDPOINT.replace(/\/+$/, "")}/${config.OBJECT_STORAGE_BUCKET}/images/`;
  }
  async put(webp: Buffer) {
    const key = createHash("sha256").update(webp).digest("hex");
    const response = await this.#client.fetch(`${this.#base}${key}.webp`, {
      method: "PUT",
      body: new Uint8Array(webp),
      headers: { "content-type": "image/webp" },
    });
    if (!response.ok)
      throw new Error(`画像を保存できませんでした: HTTP ${response.status}`);
    return key;
  }
  async get(key: string) {
    const response = await this.#client.fetch(`${this.#base}${key}.webp`);
    if (response.status === 404) return null;
    if (!response.ok)
      throw new Error(`画像を読み込めませんでした: HTTP ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }
  async delete(key: string) {
    const response = await this.#client.fetch(`${this.#base}${key}.webp`, {
      method: "DELETE",
    });
    if (!response.ok && response.status !== 404)
      throw new Error(`画像を消せませんでした: HTTP ${response.status}`);
  }
}

/**
 * 退会で消した行が指していた画像のうち、残った行がどれも使っていないものを保存先から消す。
 * 行を消した取引の中で呼び、消せなければ取引ごと戻してやり直させる。
 */
export async function deleteUnusedImages(
  db: Pick<pg.Pool, "query">,
  keys: (string | null)[],
  store: ImageStore,
) {
  const { rows } = await db.query<{ k: string }>(
    `SELECT DISTINCT k FROM unnest($1::text[]) k WHERE k IS NOT NULL
     AND NOT EXISTS(SELECT 1 FROM player_story_episode WHERE image_key=k OR thumbnail_key=k)
     AND NOT EXISTS(SELECT 1 FROM world_player_icon WHERE image_key=k)
     AND NOT EXISTS(SELECT 1 FROM world_npc_icon WHERE image_key=k)
     AND NOT EXISTS(SELECT 1 FROM player_device WHERE icon_key=k)`,
    [keys],
  );
  for (const { k } of rows) await store.delete(k);
}

let store: ImageStore | undefined;
/** 設定が無ければ例外にする。APIは起動時に呼んで設定漏れで止まる。 */
export const images = () => (store ??= new ImageStore(process.env));
export const imagePath = (key: string | null) =>
  key === null ? null : `/api/images/${key}`;

/** 作品の画像と、一覧に出す長辺320pxの縮小画像を保存する。 */
export async function storeStoryImage(webp: Buffer) {
  const thumbnail = await sharp(webp)
    .resize(320, 320, { fit: "inside", withoutEnlargement: true })
    .webp()
    .toBuffer();
  const [image, small] = await Promise.all([
    images().put(webp),
    images().put(thumbnail),
  ]);
  return { image, thumbnail: small };
}

/**
 * ADR-173の移行: DBにbase64で持っていた画像のうち、名前の無いものをオブジェクトストレージへ写す。
 * 旧列は前の版へ戻せるよう1版のあいだ残し、起動のたびに残りを写す。
 */
export async function copyLegacyImages(pool: pg.Pool) {
  for (const [table, column] of [
    ["player_story_episode", "image"],
    ["world_player_icon", "image"],
    ["world_npc_icon", "image"],
    ["player_device", "icon"],
  ] as const) {
    const key = `${column}_key`;
    const { rows } = await pool.query<{ ctid: string }>(
      `SELECT ctid::text FROM ${table} WHERE ${column} IS NOT NULL AND ${key} IS NULL`,
    );
    for (const { ctid } of rows) {
      const {
        rows: [row],
      } = await pool.query<{ image: string }>(
        `SELECT ${column} AS image FROM ${table} WHERE ctid=$1::tid AND ${key} IS NULL`,
        [ctid],
      );
      if (!row) continue;
      // アイコンはdata URL、作品の画像はbase64だけで持っていた。
      const webp = Buffer.from(
        row.image.slice(row.image.indexOf(",") + 1),
        "base64",
      );
      const keys =
        table === "player_story_episode"
          ? await storeStoryImage(webp).then(({ image, thumbnail }) => [
              image,
              thumbnail,
            ])
          : [await images().put(webp)];
      await pool.query(
        `UPDATE ${table} SET ${key}=$2${keys[1] ? ",thumbnail_key=$3" : ""} WHERE ctid=$1::tid AND ${key} IS NULL`,
        [ctid, ...keys],
      );
    }
  }
}
