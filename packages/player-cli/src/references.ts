import { createHash } from "node:crypto";
import { chmodSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// 出力する時刻は、Nodeが決めた現地時刻（TZ環境変数が優先）にオフセットを付けて示す。
// 値の全体がUTCのISO日時である文字列だけを置き換え、本文中の時刻表現には触れない。
export const localTime = (_key: string, v: unknown) => {
  if (
    typeof v !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(v)
  )
    return v;
  const at = new Date(v),
    offset = -at.getTimezoneOffset(),
    two = (n: number) => String(Math.trunc(n)).padStart(2, "0");
  return (
    new Date(at.getTime() + offset * 60000).toISOString().slice(0, 19) +
    (offset < 0 ? "-" : "+") +
    two(Math.abs(offset) / 60) +
    ":" +
    two(Math.abs(offset) % 60)
  );
};
// 入力の時刻はオフセット付きも受け付け、UTCへ直して送る。ゾーンのない日時はサーバーが拒否する。
export const utcTime = (v: string) =>
  /(Z|[+-]\d\d:\d\d)$/.test(v) && !Number.isNaN(Date.parse(v))
    ? new Date(v).toISOString()
    : v;

const cachedPageSize = 20;
type StatusSnapshot = {
  scope: string;
  actor: string;
  scene: string | null;
  entries: { id: number | string; payload: unknown }[];
};

// Keep each profile's references and received history alongside its journal.
export class PlayerReferences {
  private readonly db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    if (path !== ":memory:") chmodSync(path, 0o600);
    this.db.exec(
      "PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS refs(short TEXT PRIMARY KEY, full TEXT NOT NULL UNIQUE); CREATE TABLE IF NOT EXISTS progress(name TEXT PRIMARY KEY, cursor INTEGER NOT NULL)",
    );
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS law_revision (
        scope TEXT NOT NULL, law TEXT NOT NULL, revision TEXT NOT NULL,
        PRIMARY KEY (scope,law)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS speech (
        device TEXT NOT NULL,
        scene TEXT NOT NULL,
        submitted_at INTEGER NOT NULL,
        request TEXT NOT NULL,
        PRIMARY KEY (device, scene, submitted_at, request)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS status_scope (
        scope TEXT PRIMARY KEY,
        actor TEXT NOT NULL,
        scene TEXT
      );
      CREATE TABLE IF NOT EXISTS status_entries (
        scope TEXT NOT NULL,
        actor TEXT NOT NULL,
        scene TEXT NOT NULL,
        id INTEGER NOT NULL,
        entry TEXT NOT NULL,
        PRIMARY KEY (scope, actor, scene, id)
      ) WITHOUT ROWID;
    `);
  }
  rememberLaws(scope: string, laws: { lawId: string; revision: string }[]) {
    const save = this.db.prepare(
      "INSERT OR REPLACE INTO law_revision(scope,law,revision) VALUES(?,?,?)",
    );
    for (const law of laws) save.run(scope, law.lawId, law.revision);
  }
  lawRevision(scope: string, lawId: string) {
    const row = this.db
      .prepare("SELECT revision FROM law_revision WHERE scope=? AND law=?")
      .get(scope, lawId);
    return row && String(row.revision);
  }
  recordSpeech(
    device: string,
    scene: string,
    request: string,
    submittedAt: number,
  ) {
    this.db
      .prepare("INSERT OR IGNORE INTO speech VALUES(?,?,?,?)")
      .run(device, scene, submittedAt, request);
  }
  recentSpeech(device: string, scene: string) {
    return this.db
      .prepare(
        "SELECT request FROM speech WHERE device=? AND scene=? ORDER BY submitted_at DESC, request DESC LIMIT 10",
      )
      .all(device, scene)
      .reverse()
      .map(({ request }) => String(request));
  }
  cursor(name: "status" | "welcome" = "status") {
    return String(
      this.db
        .prepare(
          "SELECT CAST(cursor AS TEXT) AS value FROM progress WHERE name=?",
        )
        .get(name)?.value ?? "0",
    );
  }
  advance(cursor: string, name: "status" | "welcome" = "status") {
    this.db
      .prepare(
        "INSERT INTO progress VALUES(?,CAST(? AS INTEGER)) ON CONFLICT(name) DO UPDATE SET cursor=max(cursor,excluded.cursor)",
      )
      .run(name, cursor);
  }
  advanceStatus(cursor: string, snapshot: StatusSnapshot) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const { scope, actor, scene, entries } = snapshot;
      this.db
        .prepare(
          "INSERT INTO status_scope VALUES(?,?,?) ON CONFLICT(scope) DO UPDATE SET actor=excluded.actor,scene=excluded.scene",
        )
        .run(scope, actor, scene);
      if (scene) {
        const save = this.db.prepare(
          "INSERT OR IGNORE INTO status_entries VALUES(?,?,?,CAST(? AS INTEGER),?)",
        );
        for (const entry of entries)
          save.run(scope, actor, scene, entry.id, JSON.stringify(entry));
      }
      this.advance(cursor);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  cachedStatus(scope: string, scene?: string, after?: string, before?: string) {
    const owner = this.db
      .prepare("SELECT actor,scene FROM status_scope WHERE scope=?")
      .get(scope);
    const sceneId =
      scene ?? (typeof owner?.scene === "string" ? owner.scene : null);
    const forward = after !== undefined;
    const cursor = after ?? before;
    const rows =
      typeof owner?.actor === "string" && sceneId
        ? this.db
            .prepare(
              `SELECT CAST(id AS TEXT) AS id,entry FROM status_entries
               WHERE scope=? AND actor=? AND scene=?
                 ${cursor === undefined ? "" : `AND id ${forward ? ">" : "<"} CAST(? AS INTEGER)`}
               ORDER BY status_entries.id ${forward ? "ASC" : "DESC"} LIMIT ?`,
            )
            .all(
              scope,
              owner.actor,
              sceneId,
              ...(cursor === undefined ? [] : [cursor]),
              cachedPageSize + 1,
            )
        : [];
    const page = rows.slice(0, cachedPageSize);
    const boundary = page.at(-1)?.id;
    return {
      state: "cached",
      sceneId,
      entries: (forward ? page : page.reverse()).map((row) =>
        JSON.parse(String(row.entry)),
      ),
      ...(rows.length > cachedPageSize
        ? { [forward ? "next" : "previous"]: boundary }
        : {}),
    };
  }
  private short(full: string) {
    const prior = this.db
      .prepare("SELECT short FROM refs WHERE full=?")
      .get(full);
    if (prior) return String(prior.short);
    const digest =
      createHash("sha256").update(full).digest("hex") +
      full.replaceAll("-", "");
    for (let n = 8; n <= digest.length; n += 2) {
      const short = "@" + digest.slice(0, n);
      this.db
        .prepare("INSERT OR IGNORE INTO refs(short,full) VALUES(?,?)")
        .run(short, full);
      const saved = this.db
        .prepare("SELECT short FROM refs WHERE full=?")
        .get(full);
      if (saved) return String(saved.short);
    }
    throw Error("短縮IDを保存できません");
  }
  expand(value: string) {
    if (!/^@[a-f0-9]{8,96}$/.test(value)) return value;
    const row = this.db
      .prepare("SELECT full FROM refs WHERE short=?")
      .get(value);
    if (!row)
      throw Object.assign(Error("このインスタンスでは未知の短縮IDです"), {
        code: "UNKNOWN_SHORT_ID",
      });
    return String(row.full);
  }
  // 本文に書かれた短縮IDのうち、この対応表にあるものを完全なIDと組にして返す。
  mentioned(value: unknown): Record<string, string> {
    const found: Record<string, string> = {};
    const find = this.db.prepare("SELECT full FROM refs WHERE short=?");
    for (const [short] of JSON.stringify(value).matchAll(/@[a-f0-9]{8}\b/g)) {
      const row = find.get(short);
      if (row) found[short] = String(row.full);
    }
    return found;
  }
  convert(value: unknown, input = false): unknown {
    const cache = new Map<string, string>();
    const convertId = (id: string) => {
      if (input) return this.expand(id);
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return id;
      const hit = cache.get(id);
      if (hit) return hit;
      const short = this.short(id);
      cache.set(id, short);
      return short;
    };
    const walk = (v: unknown, key: string, parent = ""): unknown => {
      if (Array.isArray(v)) return v.map((x) => walk(x, key, parent));
      if (v && typeof v === "object")
        return Object.fromEntries(
          Object.entries(v).map(([k, x]) => [
            input && key === "restore" ? convertId(k) : k,
            walk(x, k, key),
          ]),
        );
      if (typeof v !== "string") return v;
      if (input && key === "deferredUntil") return utcTime(v);
      if (key === "eq") return v.replace(/^[^.]+/, convertId);
      if (key === "key" && /^(node|edge|relations):/.test(v)) {
        const parts = v.split(":");
        parts[1] = convertId(parts[1]!);
        return parts.join(":");
      }
      if (
        /(?:Id|Ids)$/.test(key) ||
        (input && key === "satisfies") ||
        (!input && parent === "receiving" && key === "recipients") ||
        [
          "next",
          "id",
          "source",
          "target",
          "participants",
          "endEdges",
          "about",
          "holder",
          "person",
          "storage",
          "from",
          "to",
          "item",
        ].includes(key)
      )
        return convertId(v);
      return v;
    };
    // One commit per response also makes concurrent listeners see a complete mapping.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = walk(value, "");
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}
