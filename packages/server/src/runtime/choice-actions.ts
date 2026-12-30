import {
  type ObservationRecord,
  applicationSp,
  durationText,
  type ExtensionLaw,
  type ItemUse,
  type PlayerPlayCommand,
  type ReservationStage,
  type SelectionPreview,
  type WorldApplication,
  pairOf,
} from "@gestaloka/contracts";
import type { z } from "zod";
import { AccessError } from "../http/access-error.js";
import type { CraftGoal } from "./blueprints.js";
import { craftedProperty, stoneLabel } from "../world/belongings.js";
import { derivedId } from "../world/model.js";

export type NativeCommand = z.infer<typeof PlayerPlayCommand>;
export const selfStateTextLimit = 200;
// 品に引き継ぐ技能の説明。製作の可否は技能そのものを照合するので、申請の成果には数えない。
export const skillOrigin = ({ label, detail }: ChoiceOption) =>
  detail && detail !== label ? `\n技能「${label}」の説明: ${detail}` : "";
// 使った本人に残す状態の本文。材料や工程の記録は効果ではないので、製作時に付けた文から外す。
export const lastingEffect = (label: string, description: string, basis = "") =>
  `本人は「${label}」を使った者として、次の説明にある効果を受けている。` +
  description
    .replace(basis, () => craftedProperty(basis) ?? basis)
    .replace(/^製作記録。.*$/m, "")
    .trim();
export const skillPractice = (subject: string, skill: string) =>
  `「${subject}」を題材に、手順を一つずつ確かめて繰り返し練習する。新たに身につけるのは「${skill}」。`;
// 題材だけで得た技能の定型文。名前がなければ全文が呼称になるので、重ねずに段数で数える。
const practiced = "。手順を確かめてから一人で実践できる。";
const applied = new RegExp(`の応用(?:（(\\d+)段目）)?${practiced}$`);
const practicedSkill = (text: string) => {
  let level = 0;
  for (let m; (m = applied.exec(text)); text = text.slice(0, m.index))
    level += Number(m[1] ?? 1);
  if (text.endsWith(practiced)) text = text.slice(0, -practiced.length);
  const name = (n: number) =>
    n ? `${text}の応用${n > 1 ? `（${n}段目）` : ""}` : text;
  return { label: name(level), lesson: name(level + 1) };
};
// 技能の本文が同じかを比べる形。定型の末尾と、全角・半角の違いをそろえる。
export const skillDefinition = (text: string) =>
  practicedSkill(text.trim()).label.normalize("NFKC");
export const alreadyLearned = () =>
  new AccessError(
    409,
    "CHOICE_CONFLICT",
    "選んだ題材で得る技能と同じ定義を既に習得しています。元技能を失う指定を変えても再取得はできません。別の題材を選んでください。",
  );
export const skillReplacement = (names: string[]) =>
  names.length
    ? `${names.map((name) => "「" + name + "」").join("、")}を失い、新しい技能に置き換える。`
    : "今の技能は残す。";
export type ChoiceOption = { id: string; label: string; detail?: string };
export const extraTreatmentSlots = ["target2", "target3", "target4", "target5"];
export type Proposal = {
  title: string;
  property: string;
  method?: string;
  requires?: string;
};
// 置き換えで、残る状態を書かないときの文。長い旧状態は終了対象の関係から照合し、繰り返さない。
export const easedState = (state: string, other: boolean) => {
  const rest = `普段の${other ? "様子" : "動き"}に戻りつつある。`;
  const linked = `「${state}」の影響は軽くなり、${rest}`;
  return [...linked].length <= selfStateTextLimit
    ? linked
    : `状態の影響は軽くなり、${rest}`;
};
export type PickChoice = <T extends ChoiceOption>(
  slot: string,
  label: string,
  options: T[],
  optional?: boolean,
  // 候補が1件も無いときに、合わなかった条件として伝える文。
  none?: string,
) => T | undefined;
export type ChoiceFacts = {
  actor: string;
  requestId: string;
  template: string;
  items: (ChoiceOption & {
    count: number;
    seriesId?: string;
    before?: number;
    reserved?: number;
    use?: ItemUse;
    carrySlots?: number;
  })[];
  maxCarrySlots?: number;
  storageSlots?: number;
  products?: ChoiceOption[];
  goals?: CraftGoal[];
  references?: ChoiceOption[];
  localItems?: ChoiceFacts["items"];
  skills: ChoiceOption[];
  states: ChoiceOption[];
  // 手当て・置き換え・終了で本人以外を対象に選んだとき、その対象から本人が読める状態。
  targetStates?: ChoiceOption[];
  // 手当てで選んだ状態と、それぞれと同じ文の状態。候補では1件にまとめた分も含む全件のID。
  sameStates?: string[];
  treatmentPeople?: ChoiceOption[];
  additionalTreatments?: ReadonlyMap<
    string,
    { options: ChoiceOption[]; sameStates: string[] }
  >;
  places: (ChoiceOption & {
    states?: ChoiceOption[];
    registerable?: boolean;
    canUse?: boolean;
    // 選んだ移動先の、本人がまだ満たしていない通行の条件（ADR-237）。
    unmet?: string;
  })[];
  people: (ChoiceOption & {
    instant?: boolean;
    count?: number;
    companion?: boolean;
    server?: boolean;
    sourceRequestId?: string;
    npcIndex?: number;
    items?: (ChoiceOption & { count: number })[];
  })[];
  nearby: (ChoiceOption & {
    placeId?: string;
    count?: number;
    vehicle?: boolean;
  })[];
  // 現在地が持つ品と、現在地に出ている人物以外の物。状態の対象にだけ使う。
  things?: ChoiceOption[];
  // 未登録の現在地が直接持ち、取り除ける品と個数。落ちているだけの品と、取り置き中の分は含めない。
  removable?: (ChoiceOption & { count: number })[];
  needs: (ChoiceOption & { turns: number })[];
  laws: (ChoiceOption & { law: ExtensionLaw; revision?: string })[];
  // 選んだ法則の枠が、IDで指した存在。
  named?: ChoiceOption[];
  // 選んだ観察の対象にある記録（ADR-221）。
  records?: (ChoiceOption & { id: ObservationRecord })[];
  // 選んだ法則の「$枠の名前」ごとの、対になる物（ADR-219）。
  pairs?: Record<string, ChoiceOption[]>;
  // 対になる物が無いとき、合わなかった条件の説明。
  unpaired?: Record<string, string>;
};

const options = (values: Record<string, string>) =>
  Object.entries(values).map(([id, label]) => ({ id, label }));
export function recoveryPortions(turns: number) {
  const portions = options({
    10: "ひと口",
    25: "一人前",
    50: "十分な量",
    100: "満量",
  }).map(({ id, label: portion }) => {
    const n = Math.max(1, Math.floor((turns * Number(id)) / 100));
    return { id, n, portion, label: `${portion}（${id}%・残り＋${n}）` };
  });
  if (portions[0]!.n > 1)
    portions.unshift({
      id: "1",
      n: 1,
      portion: "ごく少量",
      label: "ごく少量（残り＋1）",
    });
  return portions;
}
const amounts = (...values: number[]) =>
  [...new Set(values)].map((n) => ({ id: String(n), label: String(n), n }));
const unique = (options: ChoiceOption[]) => [
  ...new Map(options.map((o) => [o.id, o])).values(),
];
// 記録の語は候補名にだけ使う。取り分けられるか、技能で作れるかは元の資料で照合する。
function mentionedProducts(detail: string | undefined, owner: string) {
  if (!detail) return [];
  const names = Array.from(
    detail.matchAll(
      /「([^「」\n]+)」|[\p{Script=Han}\p{Script=Katakana}ー]+(?=[をがはのやにでとへも。、\s]|$)|\p{Script=Latin}+/gu,
    ),
    ([word, name]) => name ?? word,
  );
  return [...new Set(names)].map((label, i) => ({
    id: "record" + i,
    label,
    detail: `「${owner}」の記述から`,
  }));
}
const residue = (
  source: string,
  stock: ChoiceOption[],
  part = `「${source}」の残り`,
) =>
  [
    ...options({ container: `「${source}」の空き容器`, part }),
    ...stock.filter((i) => i.label !== source),
  ].filter((i) => i.label && i.label.length <= 400);
const scope: Record<string, ExtensionLaw["scope"]> = {
  craft: "generate",
  learn: "learn",
  "increase-count": "increase-count",
  state: "state",
  treat: "state",
  replace: "state",
  end: "state",
  oppose: "oppose",
  explore: "explore",
  demand: "demand",
  seize: "seize",
  law: "change",
};

// 品に記録された効果を、候補に添える文にする。未定の品は、申請した後の判定で決まる。
export const itemEffectText = (
  use: ItemUse | undefined,
  needs: ChoiceFacts["needs"],
) => {
  if (!use) return "効果は未定で、申請した後に判定する";
  const effects = [
    ...needs
      .filter((n) => use.satisfies.includes(n.id))
      .map((n) => {
        const restored = use.restore?.[n.id];
        return restored === undefined
          ? `「${n.label}」を最大まで戻す`
          : `「${n.label}」を＋${restored}`;
      }),
    ...(use.buff ? ["使った後に続く効果がある"] : []),
  ];
  return effects.length
    ? `記録済みの効果: ${effects.join("、")}`
    : "記録済みの効果は、今の欲求を満たさない";
};
// 現在地の供給は、申請した後にだけ判定する（ADR-125）。候補を開いた時点で、確かめていないことを伝える。
const supplyNotes = (place: string, described: boolean) => [
  `「${place}」で水や食事などを使えるかは、まだ確かめていません。「飲み水を飲む」「食事をとる」はどの場所でも出る候補で、ここにあるという意味ではありません。`,
  (described
    ? "現在地の候補に出しているのは、今の時点の場所の説明です。申請した時に、その時の説明と世界の設定をもとに判定します。"
    : "今、この場所には判定で読む説明がありません。申請した時に、場所の名前や世界の設定をもとに判定します。") +
    "たとえば、使える供給が見当たらない、選んだ量に足りない、代金や対価が要る、使うと減る、人が所持している、利用者が限られるなどと分かれば断ります。はっきりしないときは、使えることがあります。",
  "候補と見積もりを見るだけでは、SP・手番・在庫は減りません。その場の供給を使う申請は0 SPで、断られたときも、SP・手番・在庫は減りません。",
];

// 候補に表示するのは、申請の前に本人が読める事実だけ。
export async function supplyGuide(
  facts: Pick<ChoiceFacts, "localItems" | "needs" | "places">,
  preview: Pick<SelectionPreview, "fields">,
  pickedItem: string | undefined,
  readDescription: (
    place: Pick<ChoiceOption, "id" | "label">,
  ) => Promise<string | undefined>,
) {
  const options =
    preview.fields.find((field) => field.slot === "item")?.options ?? [];
  for (const { id, use } of facts.localItems ?? []) {
    const option = options.find((o) => o.id === id);
    if (option) option.detail += `。${itemEffectText(use, facts.needs)}`;
  }
  const place = options.find((o) => o.id === facts.places[0]?.id);
  if (!place) return [];
  const description = await readDescription(place);
  delete place.detail;
  if (description) place.detail = description;
  return !pickedItem || pickedItem === place.id
    ? supplyNotes(place.label, !!description)
    : [];
}

// 申請に書く文、対象、数量と変更は同じ選択から作る。根拠の選別と審査は通常の申請と共通。
export function choiceAction(
  f: ChoiceFacts,
  pick: PickChoice,
  proposal?: Proposal,
): NativeCommand | undefined {
  const {
    actor,
    requestId,
    template,
    items,
    skills,
    states,
    places,
    people,
    nearby,
  } = f;
  const here = places[0];
  const tried = (method?: string) =>
    method ? `「${method}」という方法を試す。` : "";
  const methodText = tried(proposal?.property);
  const free = (i: ChoiceFacts["items"][number]) => i.count - (i.reserved ?? 0);
  const available = items.filter((i) => free(i) > 0);
  const others = people.filter((p) => p.id !== actor);
  const eligible = f.laws.filter(
    ({ law }) =>
      law.scope === scope[template] &&
      (!law.places || law.places.includes(here?.id ?? "")) &&
      (!law.requireSkill || skills.length) &&
      (!law.requireMaterial || available.length) &&
      (!law.minMinutes ||
        (["state", "craft", "learn"].includes(template) &&
          law.minMinutes <= 360)),
  );
  const selected = eligible.length
    ? pick("law", "使う拡張法則", eligible, true)
    : undefined;
  const law = selected?.law;
  const base = {
    requestId,
    ...(selected && { lawId: selected.id, lawRevision: selected.revision }),
  };
  const withDependencies = { ...base, dependencies: [] };
  const apply = (action: WorldApplication): NativeCommand => ({
    ...withDependencies,
    command: "apply",
    action,
    expectedSp: applicationSp(action),
  });
  const menu = (slot: string, label: string, choices: Record<string, string>) =>
    pick(slot, label, options(choices));
  const subjects = unique([...items, ...nearby, ...places, ...others]);
  const objects = unique([
    ...available,
    ...nearby.filter((i) => i.placeId && i.placeId === here?.id),
    ...(f.things ?? []),
  ]);
  const passageMeans = [...skills, ...states, ...items];
  const stateTargets = [
    { id: actor, label: "自分" },
    ...others,
    ...objects,
    ...places.slice(0, 1),
  ];
  // 出現個体は受領も予約もできないので、働きかけは対抗と同じ確定を使う。
  const isInstant = (id: string) =>
    others.some((p) => p.instant && p.id === id);
  const lawOutput = law ? [{ id: "law", label: law.outcome }] : [];
  // 在庫に比例する数の候補を並べず、端数も選べるようにする。
  const quantity = (
    limit: number,
    slot = "quantity",
    label = "個数",
    fallback?: number,
  ) => {
    const digits = Array.from({ length: 10 }, (_, n) => n);
    const direct = amounts(
      ...[
        ...digits.slice(1),
        ...(limit > Number.MAX_SAFE_INTEGER / 2 ? [] : [limit]),
      ].filter((n) => n <= limit && n > 0),
    );
    const count = pick(
      slot,
      label,
      [
        ...direct,
        ...(limit > 10 ? [{ id: "digits", label: "桁を選んで指定する" }] : []),
      ],
      fallback !== undefined,
    );
    if (!count || count.id !== "digits")
      return count ? Number(count.id) : fallback;
    let n = 0;
    for (let i = 1; ; i++) {
      const choices = digits
        .filter((d) => n * 10 + d > 0 && n * 10 + d <= limit)
        .map((d) => ({ id: String(d), label: String(n * 10 + d) }));
      if (!choices.length) return n;
      const next = pick(slot + "Digit" + i, label, [
        ...(n ? [{ id: "done", label: n + "で決定" }] : []),
        ...choices,
      ]);
      if (!next) return;
      if (next.id === "done") return n;
      n = n * 10 + Number(next.id);
    }
  };
  const many = (
    slot: string,
    label: string,
    rows: ChoiceOption[],
    first?: ChoiceOption,
    max = rows.length,
  ) => {
    const chosen = first ? [first] : [];
    while (chosen.length < Math.min(max, rows.length)) {
      const next = pick(
        slot + (chosen.length ? chosen.length + 1 : ""),
        label,
        rows.filter((o) => !chosen.some((c) => c.id === o.id)),
        true,
      );
      if (!next) break;
      chosen.push(next);
    }
    return chosen;
  };
  // 同じ呼称・系列の束は1種類。使用可能数と残品は束ごとに選ぶ。
  const ingredients = (
    label: string,
    candidates: ChoiceFacts["items"],
    limit: number,
    needed: boolean,
    leftover: (
      item: ChoiceFacts["items"][number],
      count: number,
      suffix: string,
    ) => string | null,
  ) => {
    const parts: {
      id: string;
      label: string;
      count: number;
      leaves: string | null;
    }[] = [];
    const kind = (item: ChoiceFacts["items"][number]) =>
      JSON.stringify([item.label, item.seriesId]);
    const kinds = new Set<string>();
    while (candidates.length) {
      const suffix = parts.length ? String(parts.length + 1) : "";
      const material = pick(
        "material" + suffix,
        `${label}（${limit}種類まで）`,
        candidates,
        !!suffix || !needed,
      );
      if (!material) {
        if (suffix || !needed) break;
        return;
      }
      const count = quantity(
        free(material),
        "quantity" + suffix,
        `「${material.label}」を使う個数（使用可能 ${free(material)} / 在庫 ${material.count}）`,
      );
      if (!count) return;
      const leaves = leftover(material, count, suffix);
      parts.push({ id: material.id, label: material.label, count, leaves });
      kinds.add(kind(material));
      candidates = candidates.filter(
        (i) =>
          i.id !== material.id && (kinds.size < limit || kinds.has(kind(i))),
      );
    }
    return parts;
  };
  // 状態の変化に使い切る品。成功したときだけ減る。
  const consumed = (targetId: string) => {
    const parts = ingredients(
      "使い切る品（選ばなければ、本文に書いても減らない）",
      available.filter((i) => i.id !== targetId),
      5,
      false,
      (item) => item.use?.leaves ?? null,
    );
    return (
      parts && {
        text: parts
          .map(
            (m) =>
              `「${m.label}」を${m.count}個使い切る。` +
              (m.leaves ? `「${m.leaves}」は手元に残す。` : ""),
          )
          .join(""),
        action: parts.length
          ? { materials: parts.map(({ id, count }) => ({ id, count })) }
          : {},
      }
    );
  };
  // 本文の時間は読み取らない。選んだ長さだけが期限になり、照合する文にも書く。
  const lasting = () => {
    const unit = pick(
      "duration",
      "続く時間の単位（選ばなければ、本文に時間を書いても自動では終わらない）",
      [
        { id: "minutes", label: "分", minutes: 1 },
        { id: "hours", label: "時間", minutes: 60 },
        { id: "days", label: "日", minutes: 1440 },
      ],
      true,
    );
    if (!unit) return { text: "" };
    const count = quantity(999, "durationCount", `続く長さ（${unit.label}）`);
    if (!count) return;
    const minutes = count * unit.minutes;
    return {
      text: `成立から${durationText(minutes)}で自然に終わる。`,
      minutes,
    };
  };
  const stealth = () =>
    pick(
      "stealth",
      "隠密行動",
      [{ id: "yes", label: "気付かれないように行う" }],
      true,
    )
      ? { stealth: true }
      : {};
  if (template === "law") {
    if (!eligible.length)
      throw new AccessError(
        409,
        "CHOICE_UNAVAILABLE",
        "今いる場所で使える、変化を起こす法則はありません。report --laws で使える場所と条件を確認してください。",
      );
    if (!law) return;
    const groups: Record<string, ChoiceOption[]> = {
      actor: [{ id: actor, label: "自分" }],
      people: others,
      items: available,
      skills,
      states,
      nearby: [
        ...nearby,
        ...(f.localItems ?? []).map(({ id, label }) => ({ id, label })),
      ],
      ...f.pairs,
    };
    const slots: { name: string; label: string; option?: ChoiceOption }[] = [];
    for (const { name, label, from, nameIncludes = "" } of law.slots ?? []) {
      // 対になる物は、元の物を選んでから並べる。
      const source = pairOf({ from });
      if (source && !slots.some((s) => s.name === source && s.option)) return;
      const found = unique(
        from.flatMap(
          (x) => groups[x] ?? f.named?.filter(({ id }) => id === x) ?? [],
        ),
      ).filter((x) => x.id !== here?.id);
      const option = pick(
        name,
        label,
        found.filter((x) => x.label.includes(nameIncludes)),
        false,
        ((source && f.unpaired?.["$" + source]) || "") +
          (nameIncludes && found.length
            ? `ほかの条件に合う${found.length}件は、呼称に「${nameIncludes}」を含みません。`
            : ""),
      );
      slots.push({ name, label, ...(option && { option }) });
    }
    if (slots.some(({ option }) => !option)) return;
    return apply({
      type: "law",
      text:
        `「${law.name}」を使う。${law.condition}。` +
        slots.map((s) => `${s.label}は「${s.option!.label}」。`).join("") +
        methodText,
      picks: Object.fromEntries(slots.map((s) => [s.name, s.option!.id])),
      ...(law.free && { free: true as const }),
    });
  }
  if (template === "travel") {
    const place = pick("destination", "移動先", places.slice(1));
    if (!place) return;
    if (
      place.unmet &&
      !pick(
        "means",
        `${place.unmet}。使う技能・状態・品`,
        passageMeans,
        false,
        `${place.unmet}。満たす手段を得るか、条件を満たす乗り物で移動してください。`,
      )
    )
      return;
    return apply({
      type: "direct",
      ...stealth(),
      text: methodText + `「${place.label}」へ移動する。`,
      operations: [
        {
          type: "locate",
          subjectId: actor,
          text: place.label,
          aboutIds: [place.id],
        },
      ],
    });
  }
  if (template === "remove-place-item") {
    const item = pick("item", "その場から取り除く品", f.removable ?? []);
    if (!item || !here) return;
    const count = quantity(item.count);
    if (!count) return;
    return apply({
      type: template,
      itemId: item.id,
      placeId: here.id,
      count,
      text:
        methodText +
        `「${item.label}」を${count}個、置かれた場所から取り除く。`,
    });
  }
  if (template === "seize" || template === "demand") {
    const target = pick(
      "target",
      "相手",
      others.filter(
        (p) =>
          p.items?.length || (template === "demand" && (p.instant || p.server)),
      ),
    );
    if (!target) return;
    const targetId = target.id;
    if (template === "seize") {
      const item = pick("item", "奪う品", target.items ?? []);
      if (!item) return;
      const count = quantity(
        Math.min(item.count, law?.maxOutput ?? item.count),
      );
      if (!count) return;
      const text =
        methodText +
        `「${target.label}」の隙を突き、「${item.label}」を${count}個奪い取る。`;
      return apply({
        type: "seize",
        ...stealth(),
        text,
        operation: {
          type: "move",
          item: item.id,
          from: targetId,
          to: actor,
          count,
          basis: text,
        },
      });
    }
    const method = menu("method", "要求する内容", {
      ...(target.server || target.instant
        ? { action: "その場で道を空けてもらう" }
        : {}),
      ...(target.server && { work: "周辺を調べて報告してもらう" }),
      ...(available.length && target.items?.length
        ? { buy: "品を買う", sell: "品を売る" }
        : {}),
    });
    if (!method) return;
    const demand = { command: "demand" as const, ...base, targetId };
    if (method.id === "action")
      return {
        ...demand,
        text: proposal
          ? `「${proposal.property}」を頼む。`
          : "ここを通るため、道を空けてほしい。",
        terms: {
          kind: "action",
          action: proposal?.property ?? "通り道から退く",
        },
      };
    if (method.id === "work" && here) {
      const purpose = proposal?.property ?? `「${here.label}」の周辺を調べる`;
      const completion = "確認できたことを依頼者に報告する";
      return {
        ...demand,
        text: `${purpose}よう頼み、結果の報告を求める。`,
        terms: { kind: "work", purpose, completion },
      };
    }
    const buy = method.id === "buy";
    const own = available.map((i) => ({ ...i, count: free(i) }));
    const item = pick("item", "売買する品", buy ? (target.items ?? []) : own);
    const payment = pick("payment", "代価", buy ? own : (target.items ?? []));
    if (!item || !payment) return;
    const count = quantity(Math.min(item.count, law?.maxOutput ?? item.count));
    const paymentCount = quantity(
      payment.count,
      "paymentCount",
      "代価の合計個数",
    );
    if (!count || !paymentCount) return;
    return {
      ...demand,
      text:
        methodText +
        `「${item.label}」${count}個を「${payment.label}」合計${paymentCount}個で${buy ? "買い" : "売り"}たい。`,
      terms: {
        kind: "trade",
        itemLabel: item.label,
        count,
        paymentLabel: payment.label,
        paymentCount,
        buy,
      },
    };
  }
  if (template === "promote-npc") {
    const target = pick(
      "target",
      "昇格を申請する個体",
      others.filter(
        (p) => p.instant && p.sourceRequestId && p.npcIndex !== undefined,
      ),
    );
    if (!target?.sourceRequestId || target.npcIndex === undefined) return;
    return {
      requestId,
      command: template,
      sourceRequestId: target.sourceRequestId,
      npcIndex: target.npcIndex,
      description: proposal?.property ?? target.detail ?? target.label,
    };
  }
  if (template === "npc-action") {
    const npc = pick(
      "npc",
      "行動する個体",
      others.filter((p) => p.instant),
    );
    if (!npc) return;
    const action = menu("action", "行動", {
      look: "周囲の様子をうかがう",
      block: "進路に立ち、足を止めさせる",
      leave: "この場から去る",
    });
    if (!action) return;
    const input = {
      requestId,
      command: template as "npc-action",
      npcId: npc.id,
      text: proposal?.property ?? action.label,
    };
    if (action.id !== "block")
      return { ...input, departs: action.id === "leave" };
    const target = pick("target", "作用する相手", [
      { id: actor, label: "自分" },
      ...others.filter((p) => p.id !== npc.id),
    ]);
    if (!target) return;
    const state = proposal?.property ?? "行く手を遮られて足が止まっている。";
    return {
      ...input,
      effect: {
        targetId: target.id,
        state,
        effects: [
          {
            targetId: target.id,
            states: [{ text: state, minutes: 1, release: "進路を確保する。" }],
          },
        ],
      },
    };
  }
  if (template === "draw-configure") {
    const target = pick("target", "抽選器にする物・場所", [
      ...items,
      ...places.slice(0, 1),
    ]);
    if (!target) return;
    const prizes = items.filter((i) => i.id !== target.id);
    const first = pick("prize", "景品の候補", prizes);
    if (!first) return;
    const second = pick(
      "another",
      "もう一つの景品候補",
      prizes.filter((i) => i.label !== first.label),
      true,
    );
    const candidates = (second ? [first, second] : [first]).map(
      ({ label }) => ({ kind: "item" as const, label }),
    );
    return {
      requestId,
      command: template,
      targetId: target.id,
      description:
        (proposal?.property ?? "") +
        `毎回、${candidates.map((c) => "「" + c.label + "」").join("、")}の候補から等確率で一つが当たる。`,
      candidates,
    };
  }
  if (template === "attach") {
    const item = pick("item", "身に付ける品", items);
    if (!item) return;
    const max = f.maxCarrySlots ?? 0;
    const carrySlots =
      item.carrySlots ??
      pick(
        "carrySlots",
        "追加する携帯枠",
        amounts(0, ...[1, Math.ceil(max / 2), max].filter((n) => n <= max)),
      )?.n;
    if (carrySlots === undefined) return;
    return apply({ type: template, itemId: item.id, carrySlots });
  }
  if (template === "rename" || template === "clarify") {
    const subject = pick(
      "target",
      "変更する対象",
      template === "clarify"
        ? skills
        : unique([...skills, ...items, ...places, ...others]),
    );
    if (!subject) return;
    if (template === "clarify") {
      if (proposal)
        return apply({
          type: template,
          targetId: subject.id,
          text: proposal.property,
        });
      const text = subject.detail ?? subject.label;
      const note = menu("note", "明記する内容", {
        name: `技能名：${subject.label}\n${text}`,
        scope: `${text} 記載の手順と対象に限る。`,
      });
      if (!note) return;
      return apply({ type: template, targetId: subject.id, text: note.label });
    }
    if (proposal)
      return apply({
        type: template,
        targetId: subject.id,
        name: proposal.title,
      });
    const name = pick("name", "新しい呼び名", [
      ...places
        .filter((p) => p.id !== subject.id)
        .map((p) => ({ id: p.id, label: `${p.label}の${subject.label}` })),
      ...options({
        short: subject.label.split(/[（(・、。]/)[0]!,
        ...(items.some((i) => i.id === subject.id) && {
          personal: `愛用の${subject.label}`,
        }),
      }).filter((o) => o.label && o.label !== subject.label),
    ]);
    if (!name) return;
    return apply({ type: template, targetId: subject.id, name: name.label });
  }
  if (template === "consume") {
    const stock = [
      ...available,
      ...(f.localItems ?? []).filter((i) => free(i) > 0),
    ];
    const item = pick("item", "使う現物、またはその場で利用する供給", [
      ...stock,
      ...(here && f.needs.length ? [here] : []),
    ]);
    if (!item) return;
    const atPlace = item.id === here?.id;
    const held = stock.find((i) => i.id === item.id);
    const source = atPlace
      ? pick("source", "その場で利用するもの（持ち帰らない）", [
          ...options({
            drink: "飲み水を飲む",
            eat: "食事をとる",
            use: "備え付けのものを使う",
          }),
          ...mentionedProducts(here?.detail, item.label).map((x) => ({
            ...x,
            label: `「${x.label}」を使う`,
          })),
        ])
      : undefined;
    if (atPlace && !source) return;
    let use: ItemUse | undefined;
    let text =
      methodText +
      (source
        ? `「${item.label}」で、そこにある${source.label}。`
        : `「${item.label}」を一つ使う。`);
    // 効果が決まった品でも、残る品がなければ使うたびに選べる。照合に通す欲求と量は品の効果から補う（ADR-229）。
    const fixed =
      held?.use &&
      !held.use.leaves &&
      f.needs.find((n) => n.id === held.use!.satisfies[0]);
    if ((!held?.use || fixed) && f.needs.length) {
      const need = fixed || pick("need", "満たす欲求", f.needs);
      if (!need) return;
      const amount = fixed
        ? recoveryPortions(need.turns)[0]
        : pick("restore", "量に見合う回復の目安", recoveryPortions(need.turns));
      if (!amount) return;
      const rest = !atPlace
        ? pick(
            "leaves",
            "使用後に残る品",
            residue(item.label, unique([...(f.products ?? []), ...items])),
            true,
          )
        : undefined;
      if (!fixed || rest)
        use = {
          satisfies: [need.id],
          restore: { [need.id]: amount.n },
          ...(rest && { leaves: rest.label }),
        };
      text +=
        (fixed ? "" : `${amount.portion}を目安に「${need.label}」を満たす。`) +
        (rest ? `「${rest.label}」は残す。` : "");
    }
    return apply({
      type: "direct",
      text,
      operations: [
        {
          type: "consume",
          id: item.id,
          ...(!atPlace && { count: 1 }),
          onSelf: true,
          ...(use && { use }),
        },
      ],
    });
  }
  if (template === "companion-request") {
    const target = pick(
      "target",
      "同行を頼む相手",
      others.filter((p) => !p.instant && p.companion !== false),
    );
    if (!target) return;
    const reason = proposal
      ? { label: proposal.property }
      : pick("reason", "一緒にしたいこと", [
          ...places.map((p) => ({
            id: p.id,
            label: `「${p.label}」の周囲を一緒に調べる`,
          })),
          ...items.map((i) => ({
            id: i.id,
            label: `「${i.label}」の使い方を一緒に確かめる`,
          })),
          ...skills.map((s) => ({
            id: s.id,
            label: `「${s.label}」を一緒に練習する`,
          })),
        ]);
    if (!reason) return;
    return {
      command: "companion-request",
      requestId,
      targetId: target.id,
      text: `${reason.label}ために、同行をお願いする。`,
    };
  }
  if (template === "appear") {
    const role = proposal
      ? { label: proposal.title }
      : menu("role", "周囲に探す相手", {
          local: "この辺りに詳しい人",
          passerby: "通りかかった人",
          worker: "近くで作業する人",
        });
    if (!role || !here) return;
    const subject = pick("subject", "話題", subjects);
    if (!subject) return;
    // 本人が知っている品と、提案に書いた品から選ぶ。同じ呼称の系列品は確定時に系列を引き継ぐ。
    const known = [
      ...items,
      ...nearby,
      ...mentionedProducts(proposal?.property, "提案"),
    ].filter((i) => i.label.length <= 400);
    const held = many(
      "held",
      "相手が持っている品",
      [...new Map(known.map((i) => [i.label, i])).values()],
      undefined,
      6,
    ).map(({ label }, i) => ({
      label,
      count:
        quantity(
          Number.MAX_SAFE_INTEGER,
          "heldCount" + (i ? i + 1 : ""),
          `相手が持つ「${label}」の個数（選ばなければ1個）`,
          1,
        ) ?? 1,
    }));
    return {
      command: "say",
      requestId,
      text: `「${subject.label}」を手掛かりに、「${role.label}」の姿を探し、呼びかける。`,
      instantNpcs: [
        {
          name: role.label,
          description:
            `「${here.label}」に居合わせた${role.label}。` +
            (proposal?.property ?? ""),
          ...(held.length && { items: held }),
        },
      ],
    };
  }
  if (template === "observe") {
    const target = pick(
      "target",
      "観察する対象",
      subjects.filter((s) => !others.some((p) => p.instant && p.id === s.id)),
    );
    if (!target) return;
    const record = pick("record", "読む記録", f.records ?? [], true);
    return {
      ...withDependencies,
      command: "observe",
      targetId: target.id,
      text: `「${target.label}」を近くから目で確かめる。`,
      ...(record && { record: record.id }),
    };
  }
  if (template === "explore") {
    if (!here) return;
    const to = pick("to", "その先につなぐ場所", places.slice(1), true);
    const route = menu("route", "進み方", {
      edge: "外縁をたどる",
      across: "向こう側へ抜ける",
      inside: "奥へ進む",
    });
    if (!route) return;
    const requires = proposal?.requires;
    const means =
      requires &&
      pick("means", `「${requires}」を満たす、あなたの手段`, [
        ...passageMeans,
        ...nearby.filter((i) => i.vehicle),
      ]);
    if (requires && !means) return;
    const label =
      proposal?.title ??
      (to
        ? `「${here.label}」から「${to.label}」への通り道`
        : `${here.label}の${route.id === "edge" ? "外れ" : route.id === "across" ? "向こう側" : "奥"}`);
    const path = `「${here.label}」から、元の場所まで引き返せる道を確かめながら${route.label}。`;
    return {
      ...withDependencies,
      command: "explore",
      fromId: here.id,
      ...(to && { toId: to.id }),
      label,
      text: path + `「${label}」への道を探す。`,
      geography: {
        route: path,
        description:
          (proposal?.property ?? "") +
          `「${label}」から来た道を振り返ると「${here.label}」が見える。`,
        ...(to && { exit: `足場から「${to.label}」へ道が続く。` }),
        ...(requires && means && { passage: { requires, meansId: means.id } }),
      },
    };
  }
  if (template === "oppose") {
    const person = pick("target", "対抗する相手", others);
    if (!person) return;
    const aid = pick(
      "means",
      "使う技能・道具",
      unique([...skills, ...items]),
      true,
    );
    // 相手が倒れるか退くかは、相手に付いた不利な状態の数と手ごわさで決まる（ADR-226・ADR-241）。
    const attack = menu(
      "effect",
      proposal ? "成功したときの結果" : "試みる作用",
      {
        ...(proposal
          ? {
              state: "提案した内容を、約10分続く状態として相手に残す",
              damage: "提案した内容を、傷として相手に残す",
            }
          : {
              block: "進路に立ち、足を止めさせる",
              push: "押して体勢を崩す",
              damage: "隙を突き、傷を負わせる",
            }),
        ...(person.instant && {
          remove: proposal
            ? "提案した内容で、相手をその場から退ける"
            : "追い払い、その場から去らせる",
        }),
      },
    );
    if (!attack) return;
    const targetId = person.id;
    const damage = attack.id === "damage";
    const description =
      proposal?.property ??
      (damage
        ? "傷を負っている。"
        : attack.id === "push"
          ? "体勢が崩れている。"
          : attack.id === "remove"
            ? "追い払われ、この場から離れようとしている。"
            : "行く手を遮られて足が止まっている。");
    return apply({
      type: "oppose",
      text: `「${person.label}」に対し、${aid ? `「${aid.label}」を使って` : ""}${proposal?.property ?? attack.label}。`,
      targetId,
      description,
      effects: [
        {
          targetId,
          states: [
            {
              text: description,
              minutes: 10,
              release: damage
                ? "傷の手当てを受ける。"
                : "体勢を整え、進路を確保する。",
            },
          ],
          ...(damage && { damage }),
          ...(attack.id === "remove" && { separate: 1, stays: false }),
        },
      ],
    });
  }
  if (template === "increase-count") {
    const item = pick(
      "item",
      "増やす品",
      items.filter(
        (i) =>
          (i.before ?? i.count) < (law?.maxOutput ?? Number.MAX_SAFE_INTEGER),
      ),
    );
    if (!item) return;
    const before = item.before ?? item.count;
    // 同じ品の束は材料にならない。まとめるだけなら抽選の要らない操作がある。
    const merge = available.some(
      (i) => i.id !== item.id && i.label === item.label,
    )
      ? "（同じ品の束をまとめるだけなら、増量ではなく move の into を使う）"
      : "";
    const means = pick("means", "補充する手段" + merge, [
      ...(!law?.requireMaterial
        ? skills.map((s) => ({
            id: s.id,
            label: `「${s.label}」の手順を使い、見本と同じ形に仕上げる`,
          }))
        : []),
      ...available
        .filter((i) => i.label !== item.label)
        .map((i) => ({ id: i.id, label: `「${i.label}」を1個使って作る` })),
      ...(here && here.canUse !== false && !law?.requireMaterial
        ? [
            {
              id: here.id,
              label: `「${here.label}」で見本と同じ種類のものを探し、見つけた分を手元の品に加える`,
            },
          ]
        : []),
    ]);
    if (!means) return;
    const material = items.find((i) => i.id === means.id);
    const amount = quantity(
      (law?.maxOutput ?? Number.MAX_SAFE_INTEGER) - before,
      "quantity",
      "追加する個数",
    );
    if (!amount) return;
    const count = before + amount;
    const leaves = material?.use?.leaves;
    return apply({
      type: "increase-count",
      itemId: item.id,
      count,
      text:
        methodText +
        `${means.label}。手元の「${item.label}」は${before ? before + "個" : "個数の記録なし"}。同じ品を${amount}個追加し、合計${count}個にする。` +
        (leaves ? `「${leaves}」は手元に残す。` : ""),
      ...(material
        ? { materials: [{ id: material.id, count: 1, leaves: leaves ?? null }] }
        : means.id === here?.id
          ? { materials: [{ id: here.id, count: 1, purpose: "source" }] }
          : {}),
    });
  }
  if (["treat", "replace", "end"].includes(template)) {
    const chosen = pick(
      "target",
      "対象（選ばなければ自分）",
      stateTargets,
      true,
    );
    const target = chosen?.id === actor ? undefined : chosen;
    const targetId = target?.id ?? actor;
    const current = target ? (f.targetStates ?? []) : states;
    const state = pick("state", "対象の状態", current);
    if (!state) return;
    if (template === "end") {
      const selected = many("state", "一緒に終える状態", current, state);
      const endStateIds = selected.map((s) => s.id);
      const text =
        methodText +
        selected
          .map(
            (s) =>
              (target ? `「${target.label}」の` : "") +
              `「${s.label}」を終える。` +
              (s.detail ?? ""),
          )
          .join("");
      return apply(
        isInstant(targetId)
          ? {
              type: "oppose",
              targetId,
              text,
              description: "選んだ状態が終わる。",
              effects: [{ targetId, states: [], endStateIds }],
            }
          : { type: "state", operation: "end", targetId, text, endStateIds },
      );
    }
    const treat = template === "treat";
    // 続けて選んだ状態と、それぞれと同じ文の状態を、1回の手当てで一緒に終える（ADR-216）。
    const selected = treat
      ? many("state", "一緒に手当てする状態", current, state)
      : [state];
    const endStateIds = (treat && f.sameStates) || [state.id];
    const additional: {
      target: ChoiceOption;
      states: ChoiceOption[];
      ids: string[];
    }[] = [];
    const candidates = (f.treatmentPeople ?? []).filter(
      (p) => p.id !== targetId,
    );
    if (treat && f.treatmentPeople?.some((p) => p.id === targetId))
      for (const slot of extraTreatmentSlots) {
        if (!candidates.length) break;
        const next = pick(slot, "追加で手当てする出現個体", candidates, true);
        if (!next) break;
        candidates.splice(candidates.indexOf(next), 1);
        const options = f.additionalTreatments?.get(slot)?.options ?? [];
        const key = slot + "State";
        const wound = pick(key, `「${next.label}」の状態`, options);
        if (!wound) return;
        additional.push({
          target: next,
          states: many(
            key,
            `「${next.label}」の一緒に手当てする状態`,
            options,
            wound,
          ),
          ids: f.additionalTreatments?.get(slot)?.sameStates ?? [wound.id],
        });
      }
    const same = endStateIds.length - selected.length;
    // 手当てでは、残る状態を書いたときだけ付ける。書かなければ、終えるだけにする。
    const left =
      proposal?.property || (treat ? "" : easedState(state.label, !!target));
    const method = target
      ? `「${target.label}」${treat ? "を手当てする" : "に働きかける"}。`
      : proposal?.method
        ? ""
        : treat
          ? "負担のかかる箇所を動かさずに支えて手当てする。"
          : "動作を止めて無理のない姿勢に戻す。";
    const duration = left ? lasting() : { text: "" };
    if (!duration) return;
    const used = consumed(targetId);
    if (!used) return;
    const change = {
      targetId,
      text: `${method}${tried(proposal?.method)}${used.text}成功したら${selected.length > 1 ? selected.map((s) => `「${s.label}」`).join("") : "指定した状態"}${same > 0 ? `と、同じ文の状態${same}件` : ""}${left ? "を終え、次の状態だけに置き換える。" + duration.text + left : "を終える。新しい状態は残さない。"}`,
      description: left || "手当てした状態が治まる。",
      ...used.action,
    };
    const minutes = "minutes" in duration && { minutes: duration.minutes };
    const instant = isInstant(targetId);
    const effects = [
      {
        targetId,
        states: left ? [{ text: left, ...(instant && minutes) }] : [],
        endStateIds,
      },
    ];
    if (additional.length) {
      const treatments = [
        { target: target!, states: selected, ids: endStateIds },
        ...additional,
      ];
      return apply({
        type: "oppose",
        ...change,
        targetId: treatments.map(({ target }) => target.id),
        text: `${tried(proposal?.method)}${used.text}一度の手当てで、${treatments
          .map(
            ({ target, states }) =>
              `「${target.label}」の${states.map(({ label }) => `「${label}」`).join("、")}`,
          )
          .join(
            "と",
          )}を治そうとする。${left ? "手当ての後に残る状態。" + duration.text + left : ""}`,
        effects: treatments.map(({ target, ids }) => ({
          ...effects[0]!,
          targetId: target.id,
          endStateIds: ids,
        })),
      });
    }
    return apply(
      instant
        ? { type: "oppose", ...change, effects }
        : {
            type: "state",
            ...change,
            ...(treat && { stateId: state.id }),
            ...minutes,
            effects,
          },
    );
  }
  if (!["craft", "learn", "state"].includes(template)) return;
  const schedule = (
    kind: ReservationStage["outcome"]["kind"],
    result: string,
    materials: { label: string; count: number; leaves: string | null }[] = [],
    canReward = true,
  ) => {
    const plan = menu("plan", "成立の時期", {
      now: law?.minMinutes ? `${law.minMinutes}分かける` : "今すぐ試す",
      ...(kind !== "item" &&
        places.length > 1 && { when: "指定の場所に到着したら" }),
      // 段取りは成果の名称だけを次の段へ渡すので、呼び出す個体を持つ品には使えない。
      ...((!law || law.maxOutput >= 2) &&
        !result.endsWith(stoneLabel("")) &&
        result.length <= 240 &&
        materials.length <= 3 &&
        materials.every(
          (m) => !m.leaves && m.count <= 20 && m.label.length <= 40,
        ) && {
          stages: "準備と仕上げの二段階",
        }),
    });
    if (!plan) return;
    const waitMinutes = law?.minMinutes;
    if (plan.id === "stages") {
      // 要件名に対象を入れる。定型の名前だけでは、Jevが後の行為をどの予約の要件か決めきれない。
      const name = `「${result.split(/[。：:]/)[0]!.slice(0, 24)}」`;
      const stages: ReservationStage[] = [
        {
          outcome: { kind: "state", text: "作業の準備が整っている。" },
          waitMinutes: waitMinutes ?? 0,
          needs: materials.length
            ? materials.map(({ label, count }) => ({ label, count }))
            : [
                {
                  by: "action",
                  label: `${name}${kind === "item" ? "を作る" : "の"}手順を確認する`,
                  count: 1,
                },
              ],
        },
        {
          outcome: { kind, text: result },
          needs: [
            {
              by: "action",
              label:
                name +
                (kind === "skill"
                  ? "を練習して手順を確かめる"
                  : "の仕上げを行う"),
              count: 1,
            },
          ],
          waitMinutes: 0,
        },
      ];
      const units = stages
        .flatMap((s) => s.needs)
        .reduce((n, need) => n + need.count, 0);
      const item = canReward
        ? pick(
            "reward",
            "依頼の報酬（選んだときだけ取り置く）",
            available.filter((i) => free(i) >= units),
            true,
          )
        : undefined;
      if (!item) return { growth: true as const, stages };
      const count = quantity(
        Math.min(999, Math.floor(free(item) / units)),
        "rewardCount",
        `1回あたりの報酬（${units}回分を取り置く。使える数 ${free(item)} / 在庫 ${item.count}）`,
      );
      if (!count) return;
      return {
        growth: true as const,
        stages,
        reward: { itemId: item.id, count },
      };
    }
    if (plan.id === "when") {
      const place = pick("when", "到着先", places.slice(1));
      if (!place) return;
      return {
        waitMinutes,
        when: `本人が「${place.label}」に着いたら`,
        whenCondition: {
          eq: ["$actor.directPlaceId", place.id] as [string, string],
        },
      };
    }
    return { waitMinutes };
  };
  if (template === "state") {
    const target = pick("target", "状態を付ける対象", stateTargets);
    if (!target) return;
    const object = objects.some((o) => o.id === target.id);
    const person = !object && target.id !== here?.id;
    const instant = isInstant(target.id);
    const effect = proposal
      ? { id: "compose", label: proposal.property }
      : pick("effect", "どんな状態を目指すか", [
          ...options({
            ...(person
              ? {
                  rest: "呼吸が落ち着いている。",
                  ready: "周囲に注意を向けている。",
                }
              : {
                  arrange: "整理されて使いやすくなっている。",
                  repair: "傷んでいた箇所が補修されている。",
                }),
            ...((object || (person && !instant)) &&
              !law?.minMinutes && {
                vehicle: "人を乗せて移動できる乗り物にする",
              }),
          }),
          ...(person ? skills : []).map((s) => ({
            id: s.id,
            label: `「${s.label}」の練習に集中している。`,
          })),
          ...lawOutput,
        ]);
    if (!effect) return;
    if (effect.id === "vehicle")
      return apply({
        type: "state",
        feature: "vehicle",
        targetId: target.id,
        ...(person
          ? {
              text: `${target.id === actor ? "自分" : `「${target.label}」`}が人を乗せ、移動中に支えられるよう備える。`,
              description: "人を乗せて移動できる。",
            }
          : {
              text: `「${target.label}」に人が乗る部分を設け、移動中に人を支えられるよう固定する。`,
              description: `「${target.label}」は人を乗せて移動できる。`,
            }),
      });
    if (instant)
      return apply({
        type: "oppose",
        targetId: target.id,
        text: `${tried(proposal?.method)}「${target.label}」に働きかけ、「${effect.label}」という状態を目指す。`,
        description: effect.label,
        effects: [{ targetId: target.id, states: [{ text: effect.label }] }],
      });
    const timing = schedule(
      "state",
      effect.label,
      [],
      !person || target.id === actor,
    );
    if (!timing) return;
    // 段取りの成果には期限を付けられない。
    const duration = "growth" in timing ? { text: "" } : lasting();
    if (!duration) return;
    // 段取りと予約では、使う品を要件か成立時の行動で選ぶ。
    const planned =
      "growth" in timing || timing.waitMinutes || "when" in timing;
    const used = planned ? { text: "", action: {} } : consumed(target.id);
    if (!used) return;
    // 一つの行為で同じ状態を付ける人物は5人まで（ADR-136）。段取りと予約は1人のまま。
    const targets =
      person && !planned
        ? many(
            "target",
            "同じ状態を付けるほかの人物",
            [{ id: actor, label: "自分" }, ...others.filter((p) => !p.instant)],
            target,
            5,
          )
        : [target];
    const together =
      targets.length > 1
        ? "同じ状態を付ける相手は、" +
          targets
            .map((t) => (t.id === actor ? "自分" : `「${t.label}」`))
            .join("と") +
          "。"
        : "";
    const text =
      effect.id === "arrange"
        ? `「${target.label}」を使いやすいよう整理する。`
        : effect.id === "repair"
          ? `「${target.label}」の傷んだ箇所を確認して補修する。`
          : effect.id === "rest"
            ? "ひと息ついて呼吸を整える。"
            : effect.id === "ready"
              ? "立ち止まって周囲を見渡す。"
              : `「${effect.label}」という状態を目指す。`;
    return apply({
      type: "state",
      targetId: together ? targets.map((t) => t.id) : target.id,
      text:
        tried(proposal?.method) + used.text + text + together + duration.text,
      description: effect.label,
      ...used.action,
      ...timing,
      ...(duration.minutes && { minutes: duration.minutes }),
    });
  }
  if (template === "learn") {
    const source = pick("subject", "練習の題材", [
      ...skills.map((s) => ({ ...s, ...practicedSkill(s.label) })),
      ...items.map((i) => ({ ...i, lesson: `${i.label}の扱い方` })),
      ...places.map((p) => ({ ...p, lesson: `${p.label}での道順の見分け方` })),
      ...lawOutput.map((o) => ({ ...o, lesson: o.label })),
    ]);
    if (!source) return;
    const skill = proposal?.property ?? source.lesson + practiced;
    if (
      skills.some(
        (s) => skillDefinition(s.detail ?? s.label) === skillDefinition(skill),
      )
    )
      throw alreadyLearned();
    const timing = schedule(
      "skill",
      proposal ? `${proposal.title}：${skill}` : skill,
    );
    if (!timing) return;
    const consume = many("consumeSkill", "発展・統合で失う元技能", skills);
    const replacement = skillReplacement(consume.map((s) => s.label));
    const text = skillPractice(source.label, skill) + replacement;
    return apply({
      type: "generate",
      plans: [
        {
          text,
          operation: {
            type: "learn",
            person: actor,
            ...(proposal && { name: proposal.title }),
            text: skill,
            basis: text,
            consumeSkillIds: consume.map((s) => s.id),
          },
        },
      ],
      ...timing,
    });
  }
  const stock = unique([
    ...(f.products ?? []),
    ...items,
    ...nearby.filter((i) => i.placeId),
  ]);
  // 呼称の出所は目標の候補にだけ使う。所持や入手可能性を証明しない。
  const targets = new Map<string, ChoiceOption>();
  for (const source of [...skills, ...(f.references ?? [])]) {
    for (const word of mentionedProducts(source.detail, source.label)) {
      if (!targets.has(word.label))
        targets.set(word.label, {
          ...word,
          id: derivedId("craft-word:" + source.id + ":" + word.label),
        });
    }
  }
  const goal = pick(
    "product",
    "作りたい品・目的",
    unique([
      ...(f.goals ?? []),
      ...lawOutput,
      ...stock,
      { id: "compose", label: "新しい品の名称と性質を組み立てる" },
      ...(here ? mentionedProducts(here.detail, here.label) : []),
      ...targets.values(),
      ...options({
        ...(available.length && {
          part: "最初の材料の小片",
          bundle: "最初の材料を束ねた品",
        }),
        ...(skills.length && { sample: "技能と同じ呼称の品" }),
        ...(!law &&
          here?.registerable &&
          f.storageSlots && { grant: "現在地を新しく保管先に登録する" }),
        ...(!law &&
          here?.states?.length && {
            "place-item": "場所の説明から現物を特定する",
          }),
      }),
    ]),
  );
  if (!goal || (goal.id === "compose" && !proposal)) return;
  if (goal.id === "grant" && here && f.storageSlots) {
    const limitSlots = quantity(f.storageSlots, "slots", "希望する保管枠数");
    if (!limitSlots) return;
    const text = `「${here.label}」を整理し、持ち物を保管するために${limitSlots}枠を設ける。`;
    return apply({
      type: "generate",
      plans: [
        {
          text,
          operation: {
            type: "grant",
            person: actor,
            storage: here.id,
            basis: text,
            limitSlots,
          },
        },
      ],
    });
  }
  if (goal.id === "place-item" && here?.states) {
    const record = pick("description", "現在地の説明", here.states);
    if (!record) return;
    const body = record.label;
    const placed = nearby.filter(
      (i) => i.placeId === here.id && body.includes(i.label),
    );
    const product = pick(
      "object",
      "説明の中の現物",
      [
        ...placed,
        ...mentionedProducts(body, here.label).filter(
          (p) => !placed.some((i) => i.label === p.label),
        ),
      ].filter((p) => body.indexOf(p.label) === body.lastIndexOf(p.label)),
    );
    if (!product) return;
    const { label } = product;
    const existing = placed.find((i) => i.id === product.id);
    return apply({
      type: "generate",
      placeItem: {
        relationId: record.id,
        quote: label,
        label,
        itemId: existing?.id,
        text: `「${here.label}」の説明にある「${label}」を現物として特定する。`,
      },
    });
  }
  const byMaterial = goal.id === "part" || goal.id === "bundle";
  const sample = goal.id === "sample";
  const order = f.goals?.find((g) => g.id === goal.id);
  const method = menu("method", "作り方", {
    ...(available.length && !sample && { process: "手持ちの品を加工する" }),
    ...(skills.length && !byMaterial && { skill: "技能を使って作る" }),
    ...(here &&
      here.canUse !== false &&
      !byMaterial &&
      !sample &&
      !law?.requireMaterial && {
        gather:
          "現在地で採取する（取り分けるだけで済めば0 SP、それ以外は1 SPの抽選）",
        ...(!law?.minMinutes && {
          supply:
            "0 SPで取り分けられる場合だけ入手する（抽選になるなら入手しない）",
        }),
      }),
    ...(available.length &&
      !byMaterial &&
      !proposal &&
      !sample && { buy: "代価を払って入手する" }),
  });
  if (!method) return;
  const supply = method.id === "supply",
    gather = method.id === "gather" || supply,
    buy = method.id === "buy";
  const skill =
    !buy && skills.length
      ? pick("skill", "使う技能", skills, method.id !== "skill")
      : undefined;
  if (method.id === "skill" && !skill) return;
  const title = proposal?.title ?? (sample ? skill!.label : goal.label);
  // 採取・取り分けでは、容器や餌など一緒に使い切る品を1種類だけ任意で選ぶ。
  const limit = buy || gather ? 1 : 5;
  const candidates = available.filter(
    (i) => byMaterial || i.label !== goal.label,
  );
  const needsParts =
    !gather && (method.id !== "skill" || !!law?.requireMaterial);
  if (!candidates.length && needsParts)
    throw new AccessError(
      409,
      "CHOICE_CONFLICT",
      "目的の品とは別の材料や代価を用意してください。",
    );
  const parts = ingredients(
    buy ? "支払う品" : gather ? "一緒に使い切る品" : "加工する材料",
    candidates,
    limit,
    needsParts,
    (material, count, suffix) =>
      buy || gather
        ? null
        : (material.use?.leaves ??
          pick(
            "leaves" + suffix,
            `使う${count}個から残る品（未使用の${material.count - count}個は別）`,
            // 加工で残る品は「残り」と呼ぶと未使用の在庫と区別できず、Jevが残品の成否を決めきれない。
            // 端材からさらに端材を残すと、1つの材料から際限なく作れるので選ばせない。
            // 作る品を残る品にも選ぶと、同じ品が二重にできる。
            residue(
              material.label,
              stock,
              material.label.endsWith("の端材")
                ? ""
                : `${material.label}の端材`,
            ).filter((i) => i.label !== title),
            true,
          )?.label ??
          null),
  );
  if (!parts) return;
  const source = parts[0]?.label;
  const name =
    proposal || !byMaterial
      ? title
      : goal.id === "part"
        ? `${source}の小片`
        : `束ねた${source}`;
  // 「〜の召喚石」は、その呼称の個体を呼び出せる品として作る。
  const creature = name.endsWith(stoneLabel(""))
    ? name.slice(0, -stoneLabel("").length)
    : name;
  const summons =
    !buy &&
    !gather &&
    !byMaterial &&
    (creature !== name ||
      pick(
        "summons",
        "召喚石にする",
        [{ id: "yes", label: `「${name}」を呼び出せる召喚石にする` }],
        true,
      ))
      ? creature
      : undefined;
  const label = summons ? stoneLabel(summons) : name;
  const tools = available.filter((i) => !parts.some((m) => m.id === i.id));
  const tool =
    !buy && tools.length
      ? pick("tool", "繰り返し使う道具（消費しない）", tools, true)
      : undefined;
  const step =
    order?.instruction && !buy
      ? pick(
          "procedure",
          "参考にする工程",
          [
            {
              id: "order",
              label: "依頼の推奨手順を試す",
              detail: order.instruction,
            },
          ],
          true,
        )
      : undefined;
  const timing = supply
    ? { waitMinutes: undefined }
    : schedule("item", label, parts);
  if (!timing) return;
  // 段取りの成果と、購入で得る品は1個のまま。
  const count =
    buy || "growth" in timing
      ? 1
      : quantity(
          law?.maxOutput ?? Number.MAX_SAFE_INTEGER,
          "count",
          `${gather ? "得る" : "完成する"}個数（選ばなければ1個）`,
          1,
        );
  if (!count) return;
  const output = `「${label}」を${count}個`;
  const technique =
    (step ? "依頼の推奨手順を試す。" : "") +
    (tool ? `「${tool.label}」を道具として使う。` : "") +
    (skill ? `「${skill.label}」を使って` : "");
  const text =
    technique +
    (gather
      ? parts.map((m) => `「${m.label}」を${m.count}個使い切り、`).join("") +
        `「${here!.label}」で${output}取り分ける。` +
        (proposal ? `性質・用途は「${proposal.property}」。` : "")
      : (parts.length
          ? parts.map((m) => `「${m.label}」を${m.count}個`).join("、") +
            (buy ? "支払い、" : "使い、")
          : "") +
        output +
        (buy ? "手に入れる。" : "作る。") +
        (proposal ? `性質・用途は「${proposal.property}」。` : "") +
        parts
          .map((m) =>
            m.leaves
              ? `「${m.label}」から「${m.leaves}」が${m.count}個残る。`
              : "",
          )
          .join(""));
  const materials = [
    ...(gather ? [{ id: here!.id, count: 1, purpose: "source" as const }] : []),
    ...parts.map(({ id, count, leaves }) => ({
      id,
      count,
      leaves,
      ...(buy && { purpose: "payment" as const }),
    })),
  ];
  return apply({
    type: "generate",
    plans: [
      {
        text,
        operation: {
          type: "create",
          holder: actor,
          label,
          // 技能の作用は技能の説明にしかないので、品の由来として残す。
          basis: "製作記録。" + text + (skill ? skillOrigin(skill) : ""),
          count,
          ...(summons && { summons }),
        },
        ...(!("growth" in timing) && {
          // 採取と材料なしの技能は、取り分けるだけなら0 SPで成立させ、それ以外を抽選する。
          ...((supply || summons || (!gather && parts.length > 0)) && {
            intent: supply ? ("supply" as const) : ("craft" as const),
          }),
          ...(materials.length && { materials }),
        }),
      },
    ],
    ...timing,
  });
}

// 多段製作は提供時に消費する。照合用にだけ先頭段の個数と選んだ現物IDを結び直す。
export function stageMaterials(
  command: NativeCommand | undefined,
  picks: Record<string, string>,
  place?: ChoiceOption,
) {
  if (
    command?.command !== "apply" ||
    command.action.type !== "generate" ||
    !("stages" in command.action) ||
    !command.action.stages
  )
    return;
  return [
    ...(picks.method === "gather" && place
      ? [
          {
            id: place.id,
            label: place.label,
            count: 1,
            purpose: "source" as const,
          },
        ]
      : []),
    ...command.action.stages[0]!.needs.flatMap(({ label, count, by }, i) =>
      by
        ? []
        : [
            {
              id: picks[i ? "material" + (i + 1) : "material"]!,
              label,
              count,
              ...(picks.method === "buy" && { purpose: "payment" as const }),
            },
          ],
    ),
  ];
}
