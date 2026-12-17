import { createHash, randomUUID } from "node:crypto";
import { type Driver } from "neo4j-driver";
import { z } from "zod";
import { skillHeading, itemDefinitionId } from "./model.js";

const tables = Array.from({ length: 12 }, (_, i) => "s" + i);
const dim = 384,
  bits = 24;
const segments = new Intl.Segmenter("ja", { granularity: "sentence" });
let planes: Int8Array | undefined;

// Fixed random hyperplanes. The index partition includes the encoder revision.
export function signature(vector: number[]) {
  if (!planes) {
    let seed = 0x584;
    planes = Int8Array.from({ length: tables.length * bits * dim }, () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return seed < 0 ? -1 : 1;
    });
  }
  let k = 0;
  return tables.map(() => {
    let code = 0;
    for (let b = 0; b < bits; b++) {
      let dot = 0;
      for (const x of vector) dot += x * planes![k++]!;
      code = code * 2 + Number(dot >= 0);
    }
    return code.toString(16).padStart(6, "0");
  });
}

export function semanticConfig() {
  const url = process.env.JUDGMENT_EMBEDDING_URL,
    revision = process.env.JUDGMENT_EMBEDDING_REVISION;
  return url && revision ? { url, revision } : undefined;
}
type Config = NonNullable<ReturnType<typeof semanticConfig>>;
export function scopedSemanticConfig() {
  const config = semanticConfig();
  return config && { ...config, revision: config.revision + ":scoped-v2" };
}
// 分かち書きで独立した付属語だけを関連語から外す。名前やIDの照合には使わない。
export const judgmentKeyword = (word: string) =>
  !/^(?:でも|では|にも|には|とは|から|まで|より|だけ|など|って|なら|です|ます)$/u.test(
    word,
  );
const hiragana = (text: string) => /^\p{scx=Hira}+$/u.test(text);
// 起点ごと・持ち主ごとに、名前の後ろ側だけで当たった物を資料へ入れる数（ADR-173）。
export const judgmentTailNames = 5;
// 申請文が名前で指しているか。名前と申請文は正規化済みで渡す。全文のほか、5字以上の名前は
// 先頭と末尾の2字が名前の長さ以内に順に並べば指したと見る。「鉄の穂先を付けた長槍」を「鉄の穂先の長槍」
// と書く言い換えで、手持ちの品が判定資料から落ちないようにする（#1079）。名前の後ろ側（ひらがなの直後から
// 末尾までの2字以上）だけが申請文にあれば "tail" を返す。「鉄の縁取りを付けた木の盾」を「木の盾」と書くように、
// 前に付いた修飾を省いて基本名で書く場合（#1089、ADR-173）。最後の字がひらがなの名前には使わない。「した」のようにひらがなだけの
// 先頭・末尾は文の語尾にも現れるので、言い換えの手がかりにしない。
export function namedIn(name: string, text: string): boolean | "tail" {
  if (!name) return false;
  if (/^[\x20-\x7e]+$/u.test(name)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    return new RegExp(`(?<![a-z0-9_])${escaped}(?![a-z0-9_])`, "u").test(text);
  }
  const chars = [...name];
  if (chars.length < 2) return false;
  if (text.includes(name)) return true;
  const head = chars.slice(0, 2).join(""),
    tail = chars.slice(-2).join("");
  if (hiragana(tail)) return false;
  if (chars.length >= 5 && !hiragana(head))
    for (
      let at = text.indexOf(head);
      at >= 0;
      at = text.indexOf(head, at + 1)
    ) {
      const end = text.indexOf(tail, at + head.length);
      if (end < 0) break;
      if ([...text.slice(at, end + tail.length)].length <= chars.length)
        return true;
    }
  // 「紙を折って形を作る」のようにひらがなで終わる名前は、後ろ側が「作る」のような語尾になるので使わない。
  const kana = (char: string) => /\p{sc=Hira}/u.test(char);
  if (kana(chars.at(-1)!)) return false;
  for (let i = 1; i < chars.length - 1; i++)
    if (
      kana(chars[i - 1]!) &&
      !hiragana(chars[i]!) &&
      text.includes(chars.slice(i).join(""))
    )
      return "tail";
  return false;
}
export const judgmentOpenEnd = Number.MAX_SAFE_INTEGER + 1;
export type JudgmentEdgeKind = "has" | "status";
export function judgmentEdgeFilter(kind: JudgmentEdgeKind, edge: string) {
  return kind === "has"
    ? `(${edge}.role IS NULL OR ${edge}.role IN ['skill','use'])`
    : `(${edge}.role IN ['content','about'] OR
       (${edge}.role IS NULL AND (${edge}.data CONTAINS '"role":"content"'
         OR ${edge}.data CONTAINS '"role":"about"')))`;
}
export async function embed(config: Config, inputs: string[]) {
  const res = await fetch(config.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ inputs, normalize: true, truncate: true }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok)
    throw new Error("判定資料のベクトル化に失敗しました: " + res.status);
  return z
    .array(z.array(z.number().finite()).length(dim))
    .length(inputs.length)
    .parse(await res.json());
}
const partition = (owner: string, revision: string) => owner + ":" + revision;

export async function setupJudgmentLookup(
  driver: Driver,
  kind: JudgmentEdgeKind,
) {
  for (const fields of [
    "r.judgmentSemanticDue",
    "r.worldId,r.judgmentSemanticAnchor,r.judgmentSemanticThrough",
    "r.worldId,r.judgmentSemanticAnchor,r.judgmentSemanticThrough,r.judgmentSemanticDue",
    ...[
      "judgmentSemanticFixed",
      "judgmentSemanticPrefix",
      "judgmentSemanticSuffix",
      "judgmentSemanticShortEdge",
      "judgmentSemanticShortNode",
    ].map(
      (field) =>
        `r.worldId,r.judgmentSemanticAnchor,r.${field},r.judgmentSemanticThrough`,
    ),
  ])
    await driver.executeQuery(
      `CREATE INDEX IF NOT EXISTS FOR ()-[r:${kind}]-() ON (${fields})`,
    );
}
export async function setupSemantic(driver: Driver) {
  for (const kind of ["happen", "status"])
    await driver.executeQuery(
      `CREATE INDEX IF NOT EXISTS FOR ()-[r:${kind}]-() ON (r.semanticDue)`,
    );
  await setupJudgmentLookup(driver, "status");
  for (const label of ["WorldExperiencePassage", "WorldJudgmentPassage"]) {
    await driver.executeQuery(
      `CREATE INDEX IF NOT EXISTS FOR (p:${label}) ON (p.worldId,p.edge)`,
    );
    for (const key of tables)
      await driver.executeQuery(
        `CREATE INDEX IF NOT EXISTS FOR (p:${label}) ON (p.owner,p.${key})`,
      );
  }
  for (const fields of ["p.expiresAt", "p.worldId,p.expiresAt"])
    await driver.executeQuery(
      `CREATE INDEX IF NOT EXISTS FOR (p:WorldJudgmentPassage) ON (${fields})`,
    );
  // ADR-173: 名前の末尾2字は、索引済みの名前から一度だけ書き込む（埋め込みは作り直さない）。
  const suffix = "name-suffix";
  const { records } = await driver.executeQuery(
    "MATCH (c:WorldJudgmentExcerptCursor {kind:$suffix}) RETURN c LIMIT 1",
    { suffix },
  );
  if (records.length) return;
  await driver.executeQuery(
    `MATCH ()-[r:has|status]->() WHERE r.judgmentSemanticName IS NOT NULL
     SET r.judgmentSemanticSuffix=right(r.judgmentSemanticName,2)`,
  );
  await driver.executeQuery(
    "MERGE (:WorldJudgmentExcerptCursor {kind:$suffix})",
    { suffix },
  );
}

async function passageRows(config: Config, text: string, edgeId: string) {
  const quotes = new Set<string>();
  for (const { segment } of segments.segment(text)) {
    const chars = [...segment.trim()];
    for (let i = 0; i < chars.length; i += 64) {
      quotes.add(chars.slice(i, i + 96).join(""));
      if (i + 96 >= chars.length) break;
    }
  }
  const pieces = [...quotes],
    rows = [];
  for (let i = 0; i < pieces.length; i += 32) {
    const part = pieces.slice(i, i + 32);
    const vectors = await embed(
      config,
      part.map((t) => "passage: " + t),
    );
    for (const [j, vector] of vectors.entries()) {
      const salt = createHash("sha256")
        .update(edgeId + ":" + String(i + j))
        .digest("hex")
        .slice(0, 12);
      const codes = signature(vector);
      rows.push({
        vector,
        ...Object.fromEntries(tables.map((key, t) => [key, codes[t] + salt])),
      });
    }
  }
  return rows;
}

export async function indexSemanticExperience(
  driver: Driver,
  config: Config,
  worldId?: string,
  kind: "happen" | "status" = "happen",
) {
  const claim = randomUUID(),
    now = Date.now();
  const sources =
    kind === "happen"
      ? "[{owner:r.experienceOwner,event:n.id,at:r.validFrom,known:n.knownFrom}]"
      : `[prefix IN ['stateStart','stateEnd'] WHERE r[prefix+'Owner'] IS NOT NULL |
        {prefix:prefix,owner:r[prefix+'Owner'],event:'experience:'+prefix+':'+r.id,
         at:toInteger(r[prefix+'At']),known:r[prefix+'Request'],text:r[prefix+'Text']}]`;
  const job = (
    await driver.executeQuery(
      `MATCH ()-[r:${kind}]->(n) USING INDEX r:${kind}(semanticDue)
       WHERE r.semanticDue<=$now AND ($scope IS NULL OR r.worldId=$scope)
       WITH r,n ORDER BY r.semanticDue LIMIT 1
       SET r.semanticLock=true REMOVE r.semanticLock
       WITH r,n WHERE r.semanticDue<=$now SET r.semanticDue=$lease,r.semanticClaim=$claim
       RETURN r.worldId AS world,r.id AS edge,${kind === "happen" ? "n.data" : "null"} AS data,${sources} AS sources`,
      { now, lease: now + 60000, claim, scope: worldId ?? null },
    )
  ).records[0];
  if (!job) return;
  const data = job.get("data") as string | null;
  const eventText: string | null = data && JSON.parse(data).text;
  const rows = [];
  for (const source of job.get("sources")) {
    const passages = await passageRows(
      config,
      eventText ?? source.text,
      job.get("edge"),
    );
    for (const passage of passages)
      rows.push({
        ...passage,
        event: source.event,
        at: source.at,
        known: source.known,
        prefix: source.prefix ?? null,
        owner: partition(source.owner, config.revision),
      });
  }
  await driver.executeQuery(
    `MATCH ()-[r:${kind} {worldId:$world,id:$edge}]->(n)
     SET r.semanticLock=true REMOVE r.semanticLock
     WITH r,n WHERE r.semanticClaim=$claim AND ($data IS NULL OR n.data=$data)
     CALL (r) { MATCH (old:WorldExperiencePassage {worldId:r.worldId,edge:r.id}) DELETE old }
     SET r.semanticRevision=$revision REMOVE r.semanticDue,r.semanticClaim
     WITH r,n UNWIND $rows AS row
     CREATE (p:WorldExperiencePassage {worldId:r.worldId,edge:r.id}) SET p+=row`,
    {
      world: job.get("world"),
      edge: job.get("edge"),
      claim,
      data,
      rows,
      revision: config.revision,
    },
  );
}

// Each range uses the scoped index order and stops before scoring any vectors.
// Check the canonical event and its owner again on the bounded result, including
// after a revision but before the worker has replaced the old vectors.
const probes = (label: "WorldExperiencePassage" | "WorldJudgmentPassage") =>
  tables
    .flatMap((key, i) =>
      ["ASC", "DESC"].map((order) => {
        const comparison = order === "DESC" ? "<" : ">=";
        // Including the equality prefix in ORDER BY lets Neo4j stop the index seek
        // at eight rows. Ordering by the signature alone sorts the entire range.
        return `MATCH (p:${label}) USING RANGE INDEX p:${label}(owner,${key})
    WHERE p.owner=$owner AND p.${key} ${comparison} q.codes[${i}]
    WITH p ORDER BY p.owner ${order},p.${key} ${order} LIMIT 8 RETURN p`;
      }),
    )
    .join(" UNION ALL ");

const experienceProbes = probes("WorldExperiencePassage");
const judgmentProbes = probes("WorldJudgmentPassage");

export async function judgmentQueryVectors(
  config: Config,
  texts: readonly string[],
) {
  const inputs = [...new Set(texts.map((text) => text.trim().slice(0, 2400)))];
  if (!inputs.length || inputs.every((text) => !text)) return [];
  const vectors = await embed(
    config,
    inputs.map((text) => "query: " + text),
  ).catch(() => undefined);
  return vectors?.map((vec, i) => ({
    vec,
    codes: signature(vec).map(
      (part) =>
        part +
        createHash("sha256").update(inputs[i]!).digest("hex").slice(0, 12),
    ),
  }));
}

function judgmentOwner(
  world: string,
  kind: JudgmentEdgeKind,
  anchor: string,
  revision: string,
) {
  return partition(`${world}:${kind}:${anchor}`, revision);
}

// 同期の所持検索と非同期の意味索引で、同じ名前と参照先を使う。
// 成立時の経緯を保存したまま、現在の品の検索には改訂された定義を使う。
export const definitionProjection = `[(n)-[d:has {role:'summary'}]->(v:WorldNode) WHERE d.validTo IS NULL | {id:v.id,data:v.data}]`;
export function indexedDefinition(
  item: string,
  definitions: { id: string; data: string }[],
) {
  const current = definitions.find((d) => d.id === itemDefinitionId(item));
  return current ? (JSON.parse(current.data).text as string) : undefined;
}

export function judgmentReferenceFields(
  source: {
    kind: string;
    id: string;
    role?: string | undefined;
    text?: string | undefined;
    commandRestrictions?: readonly string[] | undefined;
  },
  body: { id: string; name?: string | undefined; text?: string | undefined },
) {
  const name = (
    source.kind === "status"
      ? body.name
      : source.role === "skill"
        ? (body.name ?? skillHeading(body.text)?.[1])
        : body.text
  )
    ?.normalize("NFKC")
    .toLowerCase()
    .trim();
  return {
    judgmentSemanticName: name || null,
    judgmentSemanticPrefix: name ? [...name].slice(0, 2).join("") : null,
    judgmentSemanticSuffix: name ? [...name].slice(-2).join("") : null,
    judgmentSemanticShortEdge: judgmentShortId(source.id),
    judgmentSemanticShortNode: judgmentShortId(body.id),
    judgmentSemanticFixed:
      source.kind === "has"
        ? source.role === "use"
        : source.role === "about" ||
          ["location", "ground", "system:sp-use-prohibited"].includes(
            source.text ?? "",
          ) ||
          !!source.commandRestrictions?.length,
  };
}

export async function indexSemanticJudgmentEdge(
  driver: Driver,
  config: Config,
  kind: JudgmentEdgeKind,
  worldId?: string,
) {
  const claim = randomUUID();
  const now = Date.now();
  if (kind === "status")
    await driver.executeQuery(
      `MATCH (p:WorldJudgmentPassage)
       USING RANGE INDEX p:WorldJudgmentPassage(${worldId ? "worldId," : ""}expiresAt)
       WHERE ${worldId ? "p.worldId=$scope AND " : ""}p.expiresAt<=$now
       WITH p ORDER BY ${worldId ? "p.worldId," : ""}p.expiresAt LIMIT 64 DELETE p`,
      { now, scope: worldId ?? null },
    );
  const job = (
    await driver.executeQuery(
      `MATCH (s)-[r:${kind}]->(n) USING INDEX r:${kind}(judgmentSemanticDue)
       WHERE r.judgmentSemanticDue<=$now AND ($scope IS NULL OR r.worldId=$scope)
       WITH s,r,n ORDER BY r.judgmentSemanticDue LIMIT 1
       SET r.judgmentSemanticLock=true REMOVE r.judgmentSemanticLock
       WITH s,r,n WHERE r.judgmentSemanticDue<=$now
       SET r.judgmentSemanticDue=$lease,r.judgmentSemanticClaim=$claim
       RETURN r.worldId AS world,s.id AS anchor,r.id AS edge,r.data AS edgeData,n.data AS nodeData,r.validTo AS until,
       ${kind === "has" ? definitionProjection : "[]"} AS definitions`,
      { now, lease: now + 60000, claim, scope: worldId ?? null },
    )
  ).records[0];
  if (!job) return;
  const world: string = job.get("world"),
    anchor: string = job.get("anchor"),
    edge: string = job.get("edge"),
    edgeData: string = job.get("edgeData"),
    nodeData: string = job.get("nodeData");
  const source = JSON.parse(edgeData),
    body = JSON.parse(nodeData);
  const fields = judgmentReferenceFields(source, body);
  const text =
    indexedDefinition(body.id, job.get("definitions")) ?? source.text;
  const until = job.get("until");
  const rows =
    fields.judgmentSemanticFixed || (until !== null && Number(until) <= now)
      ? []
      : await passageRows(
          config,
          [...new Set([body.name, body.text, text].filter(Boolean))].join("\n"),
          edge,
        );
  await driver.executeQuery(
    `MATCH (s)-[r:${kind} {worldId:$world,id:$edge}]->(n)
     SET r.judgmentSemanticLock=true REMOVE r.judgmentSemanticLock
     WITH s,r,n WHERE r.judgmentSemanticClaim=$claim AND r.data=$edgeData AND n.data=$nodeData
     CALL (r) { MATCH (old:WorldJudgmentPassage {worldId:r.worldId,edge:r.id}) DELETE old }
     SET r += $fields, r.judgmentSemanticRevision=$revision,r.judgmentSemanticAnchor=s.id,
         r.judgmentSemanticThrough=coalesce(r.validTo,${judgmentOpenEnd})
     REMOVE r.judgmentSemanticDue,r.judgmentSemanticClaim
     WITH s,r,n UNWIND $rows AS row
     CREATE (p:WorldJudgmentPassage {worldId:r.worldId,edge:r.id,owner:$owner,known:n.knownFrom,expiresAt:r.validTo})
     SET p+=row`,
    {
      world,
      edge,
      edgeData,
      nodeData,
      claim,
      fields,
      rows,
      revision: config.revision,
      owner: judgmentOwner(world, kind, anchor, config.revision),
    },
  );
}

export const judgmentShortId = (id: string) =>
  "@" + createHash("sha256").update(id).digest("hex").slice(0, 8);

export async function semanticJudgmentEdgeScores(
  driver: Driver,
  config: Config,
  world: string,
  kind: JudgmentEdgeKind,
  anchors: readonly string[],
  at: number,
  qs: NonNullable<Awaited<ReturnType<typeof judgmentQueryVectors>>>,
) {
  if (!qs.length) return new Map<string, number>();
  const { records } = await driver.executeQuery(
    `UNWIND $scopes AS scope
     WITH scope.anchor AS anchor,scope.owner AS owner UNWIND $qs AS q
     CALL (q,owner,anchor) {
       CALL (q,owner) { ${judgmentProbes.replaceAll("$owner", "owner")} }
       WITH DISTINCT p,q,anchor
       OPTIONAL MATCH (s:WorldNode {worldId:$world,id:anchor})-[r:${kind} {worldId:$world,id:p.edge}]->(n)
       WHERE n.knownFrom=p.known AND r.judgmentSemanticRevision=$revision
         AND r.judgmentSemanticDue IS NULL AND r.validFrom<=$at AND (r.validTo IS NULL OR r.validTo>$at)
       WITH r.id AS id,max(vector.similarity.cosine(p.vector,q.vec)) AS score
       ORDER BY score DESC,id
       RETURN id,score
     }
     WITH id,max(score) AS score ORDER BY score DESC,id
     RETURN id,score`,
    {
      world,
      qs,
      at,
      revision: config.revision,
      scopes: anchors.map((anchor) => ({
        anchor,
        owner: judgmentOwner(world, kind, anchor, config.revision),
      })),
    },
  );
  // An invalid posting already used a slot in a bounded index probe. Its
  // absence after validation does not establish that no valid neighbor exists.
  if (records.some((record) => record.get("id") === null)) return;
  return new Map<string, number>(
    records.map((record) => [
      record.get("id") as string,
      Math.max(0, Math.min(1, record.get("score") as number)),
    ]),
  );
}
export type StateExperienceHit = {
  id: string;
  state: { ref: string; subjectId: string; requestId: string; text: string };
};
export async function semanticExperiences(
  driver: Driver,
  config: Config,
  world: string,
  owner: string,
  at: number,
  texts: string[][],
) {
  const scope = partition(owner, config.revision);
  if (
    !(
      await driver.executeQuery(
        "MATCH (p:WorldExperiencePassage {owner:$owner}) WHERE p.s0 IS NOT NULL RETURN p.event LIMIT 1",
        { owner: scope },
      )
    ).records.length
  )
    return texts.map(() => []);
  const inputs = texts.flatMap((pair, index) =>
    [...new Set(pair)].map((text) => ({ index, text: text.slice(0, 2400) })),
  );
  const vectors = await embed(
    config,
    inputs.map(({ text }) => "query: " + text),
  ).catch(() => undefined);
  if (!vectors) return texts.map((): string[] => []);
  const qs = vectors.map((vec, i) => ({
    idx: inputs[i]!.index,
    vec,
    codes: signature(vec).map(
      (s) =>
        s +
        createHash("sha256").update(inputs[i]!.text).digest("hex").slice(0, 12),
    ),
  }));
  const { records } = await driver.executeQuery(
    `UNWIND $qs AS q CALL (q) {
       CALL (q) { ${experienceProbes} }
       WITH DISTINCT p,q WHERE p.at<=$at
       WITH p.event AS id,p.edge AS edge,p.known AS known,p.prefix AS prefix,max(vector.similarity.cosine(p.vector,q.vec)) AS score
       ORDER BY score DESC,id LIMIT 20
       CALL (id,edge,known,prefix) {
         WITH id,edge,known,prefix WHERE prefix IS NULL
         MATCH ()-[r:happen {worldId:$world,id:edge}]->(n:WorldNode {worldId:$world,id:id})
         WHERE r.experienceOwner=$authority AND n.knownFrom=known AND r.semanticRevision=$revision AND r.semanticDue IS NULL
         RETURN id AS hit
         UNION ALL
         WITH id,edge,known,prefix WHERE prefix IS NOT NULL
         MATCH (s)-[r:status {worldId:$world,id:edge}]->(n)
         WHERE id='experience:'+prefix+':'+r.id AND r[prefix+'Owner']=$authority
           AND r[prefix+'Request']=known AND toInteger(r[prefix+'At'])<=$at
         RETURN {id:n.id,state:{ref:id,subjectId:s.id,text:r[prefix+'Text'],requestId:known}} AS hit
       }
       RETURN id,hit,score
     }
     WITH q.idx AS idx,id,hit,max(score) AS score ORDER BY idx,score DESC,id
     RETURN idx,collect(hit)[..20] AS ids`,
    {
      owner: scope,
      authority: owner,
      world,
      at,
      qs,
      revision: config.revision,
    },
  );
  const result = texts.map((): (string | StateExperienceHit)[] => []);
  for (const r of records) result[Number(r.get("idx"))] = r.get("ids");
  return result;
}
