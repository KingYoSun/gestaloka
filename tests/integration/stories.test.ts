import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { expect, test } from "vitest";
import {
  setupStories,
  Stories,
} from "../../packages/server/src/http/stories.js";
import {
  copyLegacyImages,
  deleteUnusedImages,
  images,
} from "../../packages/server/src/runtime/images.js";
import { isolatedDatabases } from "../support/isolated-db.js";

test("登場人物を作品ごとに設定し、本人と承認済みフレンドが読める作品を探せる", async () => {
  const isolated = isolatedDatabases();
  await isolated.setup();
  try {
    const db = isolated.databases.postgres;
    const stories = new Stories(db);
    const [
      world,
      otherWorld,
      author,
      reader,
      authorActor,
      readerActor,
      pending,
      otherActor,
    ] = Array.from({ length: 8 }, () => randomUUID()) as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    await setupStories(db);
    await db.query(`CREATE TABLE world_construction(id uuid,public_title text);
      CREATE TABLE world_access(construction_id uuid,subject_id uuid,role text,actor_id uuid,id uuid DEFAULT gen_random_uuid());
      CREATE TABLE world_subject(id uuid,user_id uuid,active boolean);
      CREATE TABLE world_player_icon(player_id uuid,image_key text);
      CREATE TABLE player_friend(world_id uuid,proposer uuid,recipient uuid,accepted boolean);`);
    await db.query("INSERT INTO world_construction VALUES($1,'港'),($2,'山')", [
      world,
      otherWorld,
    ]);
    await db.query(
      "INSERT INTO world_subject VALUES($1,$1,true),($2,$2,true)",
      [author, reader],
    );
    await db.query(
      `INSERT INTO world_access VALUES($1,$2,'player',$3),($1,$4,'player',$5),($6,$2,'player',$7)`,
      [world, author, authorActor, reader, readerActor, otherWorld, otherActor],
    );
    await db.query(
      "INSERT INTO player_friend VALUES($1,$2,$3,true),($1,$2,$4,false)",
      [world, authorActor, readerActor, pending],
    );

    const post = {
      requestId: randomUUID(),
      title: "潮が満ちる前",
      author: "舟守",
      body: "港の門を開けた。",
    };
    const tagged = { ...post, characters: [readerActor] };
    expect(await stories.post(author, world, tagged)).toEqual({
      storyId: post.requestId,
      episode: 1,
    });
    expect(await stories.post(author, world, tagged)).toEqual({
      storyId: post.requestId,
      episode: 1,
    });
    expect(
      await stories.post(author, world, {
        ...tagged,
        characters: [authorActor],
      }),
    ).toBe("conflict");
    for (const actor of [pending, otherActor]) {
      const rejected = {
        ...post,
        requestId: randomUUID(),
        characters: [readerActor, actor],
      };
      expect(await stories.post(author, world, rejected)).toBe(
        "invalid-characters",
      );
      expect(
        (
          await db.query("SELECT 1 FROM player_story WHERE id=$1", [
            rejected.requestId,
          ])
        ).rowCount,
      ).toBe(0);
    }
    expect(
      (
        await stories.characters(author, {
          worldId: world,
          storyId: post.requestId,
        })
      ).items,
    ).toEqual(
      expect.arrayContaining([
        { id: authorActor, selected: false },
        { id: readerActor, selected: true },
      ]),
    );
    expect(
      (
        await stories.characters(reader, {
          worldId: world,
          storyId: post.requestId,
        })
      ).items,
    ).toEqual(
      expect.arrayContaining([
        { id: authorActor, selected: false },
        { id: readerActor, selected: false },
      ]),
    );
    expect(
      (await stories.characters(author, { worldId: world })).items,
    ).toHaveLength(2);

    const ids = async (
      user: string | null,
      query: Parameters<Stories["list"]>[1],
    ) => (await stories.list(user, query)).items.map(({ id }) => id);
    expect(await ids(reader, { character: "mine" })).toEqual([post.requestId]);
    expect(
      await ids(author, {
        character: readerActor,
        worldId: world,
        title: post.title,
      }),
    ).toEqual([post.requestId]);
    expect(await ids(author, { character: "mine" })).toEqual([]);
    expect(await ids(author, { character: pending })).toEqual([]);
    expect(await ids(null, { character: readerActor })).toEqual([]);
    expect(await ids(reader, { character: "mine", bookmarked: "1" })).toEqual(
      [],
    );
    await stories.bookmark(reader, post.requestId, true);
    expect(
      await ids(reader, {
        character: "mine",
        bookmarked: "1",
        since: "2000-01-01",
      }),
    ).toEqual([post.requestId]);

    // 当人の参加が取り消された後も、作品の公開範囲を通る。
    await db.query(
      "UPDATE world_access SET construction_id=$2 WHERE actor_id=$1",
      [readerActor, otherWorld],
    );
    expect(await ids(reader, { character: "mine" })).toEqual([]);
    await db.query(
      "UPDATE world_access SET construction_id=$2 WHERE actor_id=$1",
      [readerActor, world],
    );

    await db.query("DELETE FROM player_friend WHERE world_id=$1 AND accepted", [
      world,
    ]);
    expect(await ids(author, { character: readerActor })).toEqual([]);
    expect(await ids(reader, { character: "mine" })).toEqual([post.requestId]);
    expect(
      (
        await stories.characters(author, {
          worldId: world,
          storyId: post.requestId,
        })
      ).items,
    ).toContainEqual({ id: readerActor, selected: true });
    const edit = {
      operation: "edit" as const,
      requestId: randomUUID(),
      storyId: post.requestId,
      addCharacters: [authorActor],
      removeCharacters: [readerActor],
    };
    expect(await stories.post(author, world, edit)).toMatchObject({
      storyId: post.requestId,
    });
    expect(await ids(reader, { character: "mine" })).toEqual([]);
    expect(await ids(author, { character: "mine" })).toEqual([post.requestId]);

    await db.query(
      `WITH works AS (
        INSERT INTO player_story(id,world_id,world_title,author_id,author,title)
        SELECT gen_random_uuid(),$1,'港',$2,'舟守','港の話' FROM generate_series(1,50) RETURNING id
      ) INSERT INTO player_story_character SELECT id,$3 FROM works`,
      [world, author, authorActor],
    );
    const first = await stories.list(author, {
      character: "mine",
      sort: "title",
    });
    expect(first.items).toHaveLength(50);
    const second = await stories.list(author, {
      character: "mine",
      sort: "title",
      before: first.next!,
    });
    expect(second.items).toHaveLength(1);
    expect(first.items.map(({ id }) => id)).not.toContain(second.items[0]!.id);
    expect(second.next).toBeNull();
  } finally {
    await isolated.close();
  }
});

test("作品一覧は続話の公開や既刊の話・作品の編集で並び替わる", async () => {
  const isolated = isolatedDatabases();
  await isolated.setup();
  try {
    const db = isolated.databases.postgres;
    const stories = new Stories(db);
    const older = randomUUID();
    const newer = randomUUID();
    const world = randomUUID();
    const user = randomUUID();
    const actor = randomUUID();
    await setupStories(db);
    await db.query(`ALTER TABLE player_story DROP COLUMN updated_at;
      CREATE TABLE world_access(construction_id uuid,subject_id uuid,role text,actor_id uuid,id uuid DEFAULT gen_random_uuid());
      CREATE TABLE world_subject(id uuid,user_id uuid,active boolean);
      CREATE TABLE world_player_icon(player_id uuid,image_key text);`);
    await db.query("INSERT INTO world_subject VALUES($1,$1,true)", [user]);
    await db.query("INSERT INTO world_access VALUES($1,$2,'player',$3)", [
      world,
      user,
      actor,
    ]);
    await db.query(
      `INSERT INTO player_story(id,world_id,world_title,author_id,author,title,published_at) VALUES
        ($1,$3,'村',$4,'船主','初航海','2026-01-01T00:00:00Z'),
        ($2,$3,'村',$4,'船主','帰港','2026-01-02T00:00:00Z')`,
      [older, newer, world, user],
    );
    await db.query(
      `INSERT INTO player_story_episode(story_id,number,request_id,body,published_at) VALUES
        ($1,1,$1,'帆を揚げた。','2026-01-01T00:00:00Z'),
        ($2,1,$2,'岸に着いた。','2026-01-02T00:00:00Z'),
        ($1,2,$3,'岸を離れた。','2026-01-03T00:00:00Z')`,
      [older, newer, randomUUID()],
    );
    await setupStories(db);
    const order = async (query: Parameters<Stories["list"]>[1] = {}) =>
      (await stories.list(user, { worldId: world, ...query })).items.map(
        ({ id }) => id,
      );
    expect(await order()).toEqual([older, newer]);
    expect(
      (await stories.list(user, { worldId: world })).items.map(
        ({ latestEpisode }) => latestEpisode,
      ),
    ).toEqual([2, 1]);
    expect(await order({ before: older })).toEqual([newer]);
    expect(await order({ sort: "newest" })).toEqual([newer, older]);

    const continuation = {
      requestId: randomUUID(),
      storyId: newer,
      body: "綱を結んだ。",
    };
    expect(await stories.post(user, world, continuation)).toMatchObject({
      episode: 2,
    });
    expect(await order()).toEqual([newer, older]);

    const edit = {
      operation: "edit" as const,
      requestId: randomUUID(),
      storyId: older,
      episode: 1,
      body: "朝の風で帆を揚げた。",
    };
    expect(await stories.post(user, world, edit)).toMatchObject({ episode: 1 });
    expect(await order({ sort: "updated" })).toEqual([older, newer]);
    expect(await stories.post(user, world, continuation)).toMatchObject({
      episode: 2,
    });
    expect(await order()).toEqual([older, newer]);
    expect(await order({ until: "2026-01-01" })).toEqual([older]);

    await stories.post(user, world, {
      operation: "edit",
      requestId: randomUUID(),
      storyId: newer,
      title: "潮の引いた港",
    });
    expect(await order()).toEqual([newer, older]);
  } finally {
    await isolated.close();
  }
});

test("旧版で公開した話の再送は修正の前後で同じ結果を返す", async () => {
  const isolated = isolatedDatabases();
  await isolated.setup();
  try {
    const db = isolated.databases.postgres;
    const stories = new Stories(db);
    const storyId = randomUUID(),
      world = randomUUID(),
      user = randomUUID();
    const first = {
      requestId: storyId,
      title: "初航海",
      author: "船主",
      body: "帆を揚げた。",
    };
    const second = { requestId: randomUUID(), storyId, body: "岸を離れた。" };
    await setupStories(db);
    await db.query("DROP TABLE player_story_request");
    await db.query(
      "INSERT INTO player_story(id,world_id,world_title,author_id,author,title) VALUES($1,$2,'村',$3,$4,$5)",
      [storyId, world, user, first.author, first.title],
    );
    await db.query(
      "INSERT INTO player_story_episode(story_id,number,request_id,body) VALUES($1,1,$1,$2),($1,2,$3,$4)",
      [storyId, first.body, second.requestId, second.body],
    );
    // A first-post replay can reach the old INSERT path without an active grant.
    await db.query(`CREATE TABLE world_construction(id uuid,public_title text);
      CREATE TABLE world_access(construction_id uuid,subject_id uuid,role text,actor_id uuid,id uuid DEFAULT gen_random_uuid());
      CREATE TABLE world_subject(id uuid,user_id uuid,active boolean);
      CREATE TABLE world_player_icon(player_id uuid,image_key text);`);
    await setupStories(db);
    const edit = {
      operation: "edit" as const,
      requestId: randomUUID(),
      storyId,
      episode: 2,
      body: "港を出た。",
      title: "初航海の記録",
    };
    expect(await stories.post(user, world, edit)).toEqual({
      storyId,
      episode: 2,
    });
    expect(await stories.post(user, world, first)).toEqual({
      storyId,
      episode: 1,
    });
    expect(await stories.post(user, world, second)).toEqual({
      storyId,
      episode: 2,
    });
    expect(
      await stories.post(user, world, { ...second, body: "別の本文" }),
    ).toBe("conflict");
    await db.query("INSERT INTO world_subject VALUES($1,$1,true)", [user]);
    await db.query("INSERT INTO world_access VALUES($1,$2,'player',$3)", [
      world,
      user,
      randomUUID(),
    ]);
    expect(await stories.read(user, storyId, { episode: "2" })).toMatchObject({
      story: { title: "初航海の記録" },
      episode: { body: "港を出た。" },
    });
    await stories.bookmark(user, storyId, true);
    await db.query("UPDATE world_subject SET active=false WHERE id=$1", [user]);
    expect(await stories.list(user, { bookmarked: "1" })).toEqual({
      items: [],
      next: null,
    });
    await expect(
      stories.read(user, storyId, { image: "1" }),
    ).rejects.toMatchObject({ code: "STORY_NOT_FOUND" });
  } finally {
    await isolated.close();
  }
});

test("投稿状況は期間内に公開された公開中の話から数え、編集や著者名の変更で増やさない", async () => {
  const isolated = isolatedDatabases();
  await isolated.setup();
  try {
    const db = isolated.databases.postgres;
    const stories = new Stories(db);
    const id = () => randomUUID() as string;
    const [world, other, first, second, outsider] = [
      id(),
      id(),
      id(),
      id(),
      id(),
    ];
    const [serial, started, joined, removed, elsewhere] = [
      id(),
      id(),
      id(),
      id(),
      id(),
    ];
    await setupStories(db);
    await db.query(`CREATE TABLE world_access(construction_id uuid,subject_id uuid,role text,actor_id uuid,id uuid DEFAULT gen_random_uuid());
      CREATE TABLE world_subject(id uuid,user_id uuid,active boolean);
      CREATE TABLE world_player_icon(player_id uuid,image_key text);`);
    for (const user of [first, second, outsider])
      await db.query("INSERT INTO world_subject VALUES($1,$1,true)", [user]);
    for (const [construction, user] of [
      [world, first],
      [world, second],
      [other, first],
      [other, outsider],
    ])
      await db.query("INSERT INTO world_access VALUES($1,$2,'player',$3)", [
        construction,
        user,
        randomUUID(),
      ]);
    await db.query(
      `INSERT INTO player_story(id,world_id,world_title,author_id,author,title,published_at) VALUES
        ($1,$6,'村',$8,'船主','初航海','2026-01-10T00:00:00Z'),
        ($2,$6,'村',$8,'別名','港の朝','2026-01-31T15:30:00Z'),
        ($3,$6,'村',$9,'漁師','網','2026-02-10T00:00:00Z'),
        ($4,$6,'村',$9,'漁師','消した話','2026-02-11T00:00:00Z'),
        ($5,$7,'町',$8,'船主','町の話','2026-02-12T00:00:00Z')`,
      [
        serial,
        started,
        joined,
        removed,
        elsewhere,
        world,
        other,
        first,
        second,
      ],
    );
    await db.query(
      `INSERT INTO player_story_episode(story_id,number,request_id,body,published_at) VALUES
        ($1,1,$1,'帆を揚げた。','2026-01-10T00:00:00Z'),
        ($1,2,$6,'岸を離れた。','2026-02-05T00:00:00Z'),
        ($1,3,$7,'嵐が来た。','2026-02-28T15:00:00Z'),
        ($2,1,$2,'朝が来た。','2026-01-31T15:30:00Z'),
        ($3,1,$3,'網を張った。','2026-02-10T00:00:00Z'),
        ($4,1,$4,'消える。','2026-02-11T00:00:00Z'),
        ($5,1,$5,'町に着いた。','2026-02-12T00:00:00Z')`,
      [serial, started, joined, removed, elsewhere, randomUUID(), randomUUID()],
    );
    await stories.post(second, world, {
      operation: "delete",
      requestId: randomUUID(),
      storyId: removed,
    });
    const february = {
      worldId: world,
      since: "2026-02-01",
      until: "2026-02-28",
    };
    const counts = {
      stories: 2,
      episodes: 3,
      firstEpisodes: 2,
      continuedEpisodes: 1,
      players: 2,
    };
    expect(await stories.stats(first, february)).toMatchObject(counts);
    for (const change of [
      { episode: 1, body: "朝の風で帆を揚げた。" },
      { author: "老船主" },
    ])
      await stories.post(first, world, {
        operation: "edit",
        requestId: randomUUID(),
        storyId: serial,
        ...change,
      });
    expect(await stories.stats(first, february)).toEqual({
      ...february,
      ...counts,
    });
    expect(await stories.stats(first, { worldId: world })).toMatchObject({
      stories: 3,
      episodes: 5,
      players: 2,
    });
    expect(await stories.stats(outsider, february)).toMatchObject({
      stories: 0,
      episodes: 0,
      players: 0,
    });
  } finally {
    await isolated.close();
  }
});

test("作品一覧に、投稿者の人物アイコンと画像のある最新の話の縮小画像を出す", async () => {
  const isolated = isolatedDatabases();
  await isolated.setup();
  try {
    const db = isolated.databases.postgres;
    const stories = new Stories(db);
    const id = () => randomUUID() as string;
    const [world, author, access, open, plain] = [id(), id(), id(), id(), id()];
    await setupStories(db);
    await db.query(`CREATE TABLE world_construction(id uuid,public_title text);
      CREATE TABLE world_access(construction_id uuid,subject_id uuid,role text,actor_id uuid,id uuid DEFAULT gen_random_uuid());
      CREATE TABLE world_subject(id uuid,user_id uuid,active boolean);
      CREATE TABLE world_player_icon(player_id uuid,image_key text);`);
    await db.query("INSERT INTO world_construction VALUES($1,'村')", [world]);
    await db.query("INSERT INTO world_subject VALUES($1,$1,true)", [author]);
    await db.query("INSERT INTO world_access VALUES($1,$2,'player',$3,$4)", [
      world,
      author,
      id(),
      access,
    ]);
    const picture = (width: number) =>
      sharp({
        create: { width, height: 600, channels: 3, background: "#456" },
      })
        .png()
        .toBuffer()
        .then((bytes) => bytes.toString("base64"));
    const post = (input: Record<string, unknown>) =>
      stories.post(author, world, {
        requestId: id(),
        body: "本文",
        ...input,
      } as Parameters<Stories["post"]>[2]);
    await post({ requestId: open, title: "旅", author: "船主", public: true });
    await post({ storyId: open, image: await picture(1200) });
    await post({ storyId: open, image: await picture(800) });
    await post({ storyId: open });
    await post({ requestId: plain, title: "無地", author: "船主" });
    const flags = async (user: string | null) =>
      (await stories.list(user, {})).items.map(({ id, hasImage, hasIcon }) => ({
        id,
        hasImage,
        hasIcon,
      }));
    expect(await flags(author)).toEqual([
      { id: plain, hasImage: false, hasIcon: false },
      { id: open, hasImage: true, hasIcon: false },
    ]);
    // 一覧は読める作品の画像だけを、名前で引く公開の配信の場所として渡す。
    const served = async (user: string | null, kind: "image" | "icon") => {
      const item = (await stories.list(user, {})).items.find(
        (story) => story.id === open,
      )!;
      const path = item[kind]!;
      expect(path).toMatch(/^\/api\/images\/[0-9a-f]{64}\.webp$/);
      return (await images().get(path.slice(12, 76)))!;
    };

    const cover = async () => {
      const { format, width, height } = await sharp(
        await served(null, "image"),
      ).metadata();
      return [format, width, height];
    };
    expect(await cover()).toEqual(["webp", 320, 240]);
    const { image } = (
      await stories.read(author, open, {
        episode: "3",
        image: "1",
      })
    ).episode;
    expect(await sharp(Buffer.from(image!, "base64")).metadata()).toMatchObject(
      { format: "webp", width: 800 },
    );
    await post({ operation: "delete", storyId: open, episode: 3 });
    expect(await cover()).toEqual(["webp", 320, 160]);

    const icon = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "#123" },
    })
      .webp()
      .toBuffer();
    await db.query("INSERT INTO world_player_icon VALUES($1,$2)", [
      access,
      await images().put(icon),
    ]);
    expect(await flags(null)).toEqual([
      { id: open, hasImage: true, hasIcon: true },
    ]);
    expect(await served(null, "icon")).toEqual(icon);
    expect(
      (await stories.list(author, {})).items.find(({ id }) => id === plain),
    ).toMatchObject({ image: null, hasImage: false });
  } finally {
    await isolated.close();
  }
});

test("一般公開にした作品だけを、ログインしていない閲覧者と世界の外のアカウントが読める", async () => {
  const isolated = isolatedDatabases();
  await isolated.setup();
  try {
    const db = isolated.databases.postgres;
    const stories = new Stories(db);
    const id = () => randomUUID() as string;
    const [world, author, outsider, open, closed] = [
      id(),
      id(),
      id(),
      id(),
      id(),
    ];
    await setupStories(db);
    await db.query(`CREATE TABLE world_construction(id uuid,public_title text);
      CREATE TABLE world_access(construction_id uuid,subject_id uuid,role text,actor_id uuid,id uuid DEFAULT gen_random_uuid());
      CREATE TABLE world_subject(id uuid,user_id uuid,active boolean);
      CREATE TABLE world_player_icon(player_id uuid,image_key text);`);
    await db.query("INSERT INTO world_construction VALUES($1,'村')", [world]);
    for (const user of [author, outsider])
      await db.query("INSERT INTO world_subject VALUES($1,$1,true)", [user]);
    await db.query("INSERT INTO world_access VALUES($1,$2,'player',$3)", [
      world,
      author,
      id(),
    ]);
    const first = {
      requestId: open,
      title: "初航海",
      author: "船主",
      body: "帆を揚げた。",
      public: true,
    };
    const receipt = { storyId: open, episode: 1 };
    expect(await stories.post(author, world, first)).toEqual(receipt);
    expect(await stories.post(author, world, first)).toEqual(receipt);
    expect(await stories.post(author, world, { ...first, public: false })).toBe(
      "conflict",
    );
    await stories.post(author, world, {
      requestId: closed,
      title: "帰港",
      author: "船主",
      body: "岸に着いた。",
    });
    const listed = async (user: string | null) =>
      (await stories.list(user, {})).items.map((story) => story.id);
    for (const reader of [null, outsider]) {
      expect(await listed(reader)).toEqual([open]);
      expect(await stories.read(reader, open, {})).toMatchObject({
        story: { public: true, mine: false },
        episode: { body: first.body },
      });
      await expect(stories.read(reader, closed, {})).rejects.toMatchObject({
        code: "STORY_NOT_FOUND",
      });
    }
    expect(await listed(author)).toEqual([closed, open]);
    expect(await stories.bookmark(outsider, open, true)).toEqual({
      bookmarked: true,
    });
    expect(await stories.bookmark(outsider, closed, true)).toBeUndefined();

    const edit = (storyId: string, shared: boolean) =>
      stories.post(author, world, {
        operation: "edit",
        requestId: id(),
        storyId,
        public: shared,
      });
    await edit(open, false);
    await edit(closed, true);
    for (const reader of [null, outsider])
      expect(await listed(reader)).toEqual([closed]);
    expect((await stories.sitemap()).map((story) => story.id)).toEqual([
      closed,
    ]);
    expect((await stories.list(outsider, { bookmarked: "1" })).items).toEqual(
      [],
    );
    expect(await stories.read(author, open, {})).toMatchObject({
      story: { public: false, mine: true },
    });
  } finally {
    await isolated.close();
  }
});

test("旧版がDBに持っていた画像を保存先へ写し、退会では使われなくなった画像だけを消す", async () => {
  const isolated = isolatedDatabases();
  await isolated.setup();
  try {
    const db = isolated.databases.postgres;
    await setupStories(db);
    await db.query(`CREATE TABLE world_player_icon(player_id uuid,image text,image_key text);
      CREATE TABLE world_npc_icon(image text,image_key text);
      CREATE TABLE player_device(icon text,icon_key text)`);
    const picture = await sharp({
      create: { width: 1000, height: 500, channels: 3, background: "#654" },
    })
      .webp()
      .toBuffer();
    const legacy = picture.toString("base64");
    const story = randomUUID();
    await db.query(
      "INSERT INTO player_story(id,world_id,world_title,author_id,author,title) VALUES($1,$1,'村',$1,'船主','旅')",
      [story],
    );
    await db.query(
      "INSERT INTO player_story_episode(story_id,number,request_id,body,image) VALUES($1,1,$1,'本文',$2)",
      [story, legacy],
    );
    await db.query(
      "INSERT INTO world_player_icon(player_id,image) VALUES($1,$2)",
      [story, `data:image/webp;base64,${legacy}`],
    );
    await db.query("INSERT INTO player_device(icon) VALUES(NULL)");
    await copyLegacyImages(db);
    await copyLegacyImages(db);
    const {
      rows: [episode],
    } = await db.query(
      "SELECT image,image_key,thumbnail_key FROM player_story_episode",
    );
    expect(episode.image).toBe(legacy);
    expect(await images().get(episode.image_key)).toEqual(picture);
    expect(
      await sharp((await images().get(episode.thumbnail_key))!).metadata(),
    ).toMatchObject({ format: "webp", width: 320, height: 160 });
    expect(
      (await db.query("SELECT image_key FROM world_player_icon")).rows,
    ).toEqual([{ image_key: episode.image_key }]);
    expect((await db.query("SELECT icon_key FROM player_device")).rows).toEqual(
      [{ icon_key: null }],
    );

    const keys = [episode.image_key, episode.thumbnail_key];
    await db.query("DELETE FROM world_player_icon");
    await deleteUnusedImages(db, keys, images());
    expect(await images().get(episode.image_key)).toEqual(picture);
    await db.query("DELETE FROM player_story_episode");
    await deleteUnusedImages(db, keys, images());
    for (const key of keys) expect(await images().get(key)).toBeNull();
  } finally {
    await isolated.close();
  }
});
