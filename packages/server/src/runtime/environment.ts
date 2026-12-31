import { createHash } from "node:crypto";
import type pg from "pg";
import { Environment } from "@gestaloka/contracts";
import type { WorldContext } from "../world/store.js";
import { readPlaceSeries } from "../world/place-series.js";

type Db = Pick<pg.Pool, "query">;
const latest = Number.MAX_SAFE_INTEGER;
const hour = 3_600_000;

// 環境のプリセット（ADR-172）。サーバー全体で1つの一覧に置き、系統は名前で指す。
export const environmentTables = `CREATE TABLE IF NOT EXISTS environment_preset (
  name text PRIMARY KEY,environment jsonb NOT NULL,version integer NOT NULL DEFAULT 1,
  updated_by uuid,updated_at timestamptz NOT NULL DEFAULT now());`;

const daylight = (
  day: string,
  dusk: string,
  night: string,
  dawn: string,
): Environment["axes"][number] => ({
  minutes: 60,
  patterns: [
    { text: day, hours: { from: 7, until: 16 } },
    { text: dusk, hours: { from: 16, until: 18 } },
    { text: night, hours: { from: 18, until: 5 } },
    { text: dawn, hours: { from: 5, until: 7 } },
  ],
});

// 既定のプリセット。文には気温の数値などの定量的な表現を書かない。
export const defaultEnvironments: Record<string, Environment> = {
  居住地区: {
    summary:
      "人の手が入った街並み。道は踏み固められ、軒先や建物に入れば雨風をしのげる。水と火は近くで手に入る。",
    axes: [
      {
        minutes: 180,
        patterns: [
          { text: "晴れ。空気は乾いて過ごしやすい", weight: 5 },
          { text: "曇り。風が少しあり、空は暗い", weight: 3 },
          { text: "雨。道がぬかるみ、外を歩く人は少ない", weight: 2 },
          {
            text: "霧。通りの先がかすんで見える",
            hours: { from: 4, until: 8 },
          },
        ],
      },
      daylight(
        "日中。通りは明るく、人の行き来が多い",
        "夕暮れ。家々に灯りがともり始める",
        "夜。灯りのない路地は暗く、人通りはまばら",
        "夜明け。空が白み、早い店が戸を開ける",
      ),
    ],
  },
  "雪山・雪原": {
    summary:
      "一年を通して雪に覆われる。足場は深い雪と凍った岩で滑りやすい。薪になる木は少ない。",
    axes: [
      {
        minutes: 180,
        patterns: [
          { text: "晴れ間。冷え込みがやわらぎ、風は弱い", weight: 3 },
          { text: "降雪。厚着でも体の芯が冷え、遠くは雪にかすむ", weight: 4 },
          {
            text: "吹雪。露出した肌がすぐにかじかみ、すぐ先の人影も見失う",
            weight: 2,
          },
          {
            text: "夜の冷え込み。吐く息が凍り、金具が肌に貼りつく",
            hours: { from: 20, until: 5 },
          },
        ],
      },
      daylight(
        "日中。雪面の照り返しが強い",
        "夕暮れ。影が長く伸び、急に冷えてくる",
        "夜。月明かりがなければ足元も見えない",
        "夜明け。空が白み、雪面が青く見える",
      ),
    ],
  },
  火山: {
    summary:
      "黒い溶岩の岩場と火山灰の斜面が続く。足場はもろく崩れやすい。草木と真水は乏しく、岩の割れ目から熱い蒸気が上がる。",
    axes: [
      {
        minutes: 180,
        patterns: [
          { text: "穏やか。地面は温かく、硫黄の匂いがかすかに漂う", weight: 4 },
          { text: "噴煙。灰が降り、目と喉が痛む", weight: 3 },
          {
            text: "地鳴り。足元が小刻みに揺れ、斜面から小石が転がり落ちる",
            weight: 2,
          },
          {
            text: "熱気。風が止まり、立っているだけで汗が流れ息が苦しい",
            weight: 2,
          },
        ],
      },
      daylight(
        "日中。噴煙が陽をさえぎり、辺りは薄暗い",
        "夕暮れ。岩肌が赤く染まる",
        "夜。火口の赤い光が雲の底を照らす",
        "夜明け。灰色の空が少しずつ明るくなる",
      ),
    ],
  },
  砂漠: {
    summary:
      "砂と岩の乾いた土地。日陰と水場はごくわずかで、砂に足を取られて歩みが遅くなる。昼と夜で暑さと寒さが大きく入れ替わる。",
    axes: [
      {
        minutes: 180,
        patterns: [
          { text: "快晴。雲がなく、空気は乾ききっている", weight: 5 },
          { text: "熱風。乾いた風が吹きつけ、喉がすぐに渇く", weight: 3 },
          {
            text: "砂嵐。砂が顔を打ち、目を開けていられない。足跡はすぐに消える",
            weight: 2,
          },
        ],
      },
      daylight(
        "日中。日差しが肌を焼き、砂は素足で踏めないほど熱い",
        "夕暮れ。暑さが引き、歩きやすくなる",
        "夜。上着がなければ震えるほど冷え込む。星明かりで遠くまで見通せる",
        "夜明け。砂が冷たく、空気は澄んでいる",
      ),
    ],
  },
  湿地: {
    summary:
      "浅い水と泥が広がる。踏み場を誤ると膝まで沈む。葦や低木が茂って見通しは悪く、虫が多い。乾いた薪は見つけにくい。",
    axes: [
      {
        minutes: 180,
        patterns: [
          { text: "曇り。空気が重く湿り、服が乾かない", weight: 4 },
          { text: "霧雨。細かい雨が降り続き、体が冷える", weight: 3 },
          { text: "晴れ間。水面が光り、蒸し暑い", weight: 2 },
          {
            text: "濃い霧。すぐ先の茂みも見分けにくい",
            hours: { from: 3, until: 9 },
          },
        ],
      },
      daylight(
        "日中。虫の羽音が絶えない",
        "夕暮れ。蛙の声が高まり、水面が暗く沈む",
        "夜。水と陸の境が見分けられない",
        "夜明け。靄が水面を覆う",
      ),
    ],
  },
  "海・海岸": {
    summary:
      "潮の満ち引きがある海辺。砂浜と濡れた岩場が続き、岩は滑りやすい。潮風で金物が錆びやすい。真水は陸の側でしか得られない。",
    axes: [
      {
        minutes: 180,
        patterns: [
          { text: "凪。波は穏やかで、沖まで見通せる", weight: 4 },
          { text: "潮風。風が強く、しぶきが届く", weight: 3 },
          { text: "時化。波が高く、岩場に近づくとさらわれる", weight: 2 },
          {
            text: "海霧。沖が白くかすみ、音だけが届く",
            hours: { from: 4, until: 9 },
          },
        ],
      },
      {
        minutes: 360,
        patterns: [
          { text: "満ち潮。波打ち際が陸へ寄り、岩場の一部が水に沈む" },
          { text: "引き潮。濡れた砂と岩が広く現れ、潮だまりが残る" },
        ],
      },
      daylight(
        "日中。水面の照り返しがまぶしい",
        "夕暮れ。海が赤く染まり、風が冷えてくる",
        "夜。波の音だけが響き、水際が見えにくい",
        "夜明け。水平線が明るみ、浜に鳥が集まる",
      ),
    ],
  },
  森林: {
    summary:
      "木々が茂り、枝葉が日差しと雨をいくらかさえぎる。下草と根で足元は歩きにくい。薪と水は見つけやすく、獣の気配がある。",
    axes: [
      {
        minutes: 180,
        patterns: [
          { text: "晴れ。木漏れ日が差し、風は穏やか", weight: 5 },
          { text: "曇り。森の中は薄暗く、湿った匂いがする", weight: 3 },
          {
            text: "雨。葉を打つ音で物音が聞き取りにくく、地面が滑る",
            weight: 2,
          },
          { text: "朝霧。木々の間が白くかすむ", hours: { from: 4, until: 8 } },
        ],
      },
      daylight(
        "日中。鳥の声がよく響く",
        "夕暮れ。木の陰から先に暗くなる",
        "夜。枝葉が星明かりをさえぎり、灯りがなければ進めない",
        "夜明け。鳥が鳴き始め、梢から明るくなる",
      ),
    ],
  },
  "洞窟・地下": {
    summary:
      "岩に囲まれた地下。日の光は届かず、灯りがなければ何も見えない。空気はひんやりと湿り、音がよく響く。外の天気は及ばない。",
    axes: [
      {
        minutes: 240,
        patterns: [
          { text: "静か。水の滴る音だけが聞こえる", weight: 5 },
          {
            text: "風が通る。奥から冷たい空気が流れ、灯りの火が揺れる",
            weight: 2,
          },
          { text: "よどんだ空気。息苦しく、火が弱く燃える", weight: 1 },
          {
            text: "水かさが増す。低い通路に水がたまり、足元が濡れる",
            weight: 1,
          },
        ],
      },
    ],
  },
};

// 起動時に、一覧にない名前の既定のプリセットだけを入れる。運営が直したものは上書きしない。
export async function seedEnvironments(db: Db) {
  const names = Object.keys(defaultEnvironments);
  await db.query(
    `INSERT INTO environment_preset(name,environment)
     SELECT * FROM unnest($1::text[],$2::jsonb[]) ON CONFLICT(name) DO NOTHING`,
    [names, names.map((name) => JSON.stringify(defaultEnvironments[name]))],
  );
}

// 今の環境の文。系統・軸・時間枠から決めるので、同じ時間枠では誰が読んでも同じになる。
export function currentEnvironment(
  environment: Environment,
  seriesId: string,
  at: number,
) {
  // 時刻の範囲は状態の期限の表示と同じ Asia/Tokyo で読む。
  const now = Math.floor((at + 9 * hour) / hour) % 24;
  return [
    environment.summary,
    ...environment.axes.flatMap(({ minutes, patterns }, axis) => {
      const open = patterns.filter(
        ({ hours }) =>
          !hours ||
          (hours.from < hours.until
            ? hours.from <= now && now < hours.until
            : hours.from <= now || now < hours.until),
      );
      if (!open.length) return [];
      const slot = Math.floor(at / (minutes * 60_000));
      const digest = createHash("sha256")
        .update(`${seriesId}:${axis}:${slot}`)
        .digest();
      let point =
        (digest.readUIntBE(0, 6) / 2 ** 48) *
        open.reduce((sum, { weight = 1 }) => sum + weight, 0);
      const chosen =
        open.find(({ weight = 1 }) => (point -= weight) < 0) ?? open.at(-1)!;
      return [chosen.text];
    }),
  ].join("\n");
}

// 判定の要因としてGMが引用する参照。環境の文の行ごとに分け、本人にはその行を見せる。
export const environmentReferences = (text: string) =>
  text
    .split("\n")
    .map(
      (line, i) => [`environment:${i}`, { label: `環境「${line}」` }] as const,
    );

/** 現在地の系統に適用された今の環境。系統がなければ part-of を外側へたどる。 */
export async function placeEnvironment(
  db: Db,
  context: Pick<WorldContext, "partParents" | "edges" | "nodes">,
  place: string | undefined,
  at: number,
) {
  const seen = new Set(place ? [place] : []);
  for (const id of seen) {
    const series = (await readPlaceSeries(context, [id], at)).get(id);
    if (series) {
      if (!series.environment) return;
      const stored = (
        await db.query<{ environment: unknown }>(
          "SELECT environment FROM environment_preset WHERE name=$1",
          [series.environment],
        )
      ).rows[0];
      const environment = Environment.safeParse(stored?.environment).data;
      return (
        environment && {
          series: series.text,
          summary: environment.summary,
          text: currentEnvironment(environment, series.id, at),
        }
      );
    }
    if (seen.size > 64) break;
    for (const parent of await context.partParents(id, latest))
      seen.add(parent);
  }
}
