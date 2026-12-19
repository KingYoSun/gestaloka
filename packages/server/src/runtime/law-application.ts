import type pg from "pg";
import { z } from "zod";
import {
  type ExtensionLaw,
  type PlayerPlayCommand,
  planOperations,
  WorldLaws,
} from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import { canonical } from "../llm/prompt.js";
import { activeLaw, getWorldLaws } from "./extension-laws.js";
import { lean } from "./lean.js";
import { judgmentStage } from "./request-stages.js";

type Db = Pick<pg.Pool, "query">;
type Submission = z.infer<typeof PlayerPlayCommand>;
export type LawUse = {
  world: string;
  actor: string;
  lawId: string;
  revision: string;
  law: ExtensionLaw;
  worldLaws: WorldLaws;
  // 枠で選んだ相手。判定の資料に記録を必ず届ける（ADR-219）。
  picks: string[];
};

function changed(): never {
  throw new AccessError(
    409,
    "LAW_CHANGED",
    "選んだ法則が改訂または無効化されました。report --laws で現在の条件を読み、内容を確認して新しい要求IDで申請してください。",
  );
}

// 数は、製作では1案の全成果、個数変更では変更後の総数、人物への作用では対象別の変化を数える。
function proposal(input: Submission, actor: string, law: ExtensionLaw) {
  const single = (scope: string, count = 1) => ({
    scope,
    outputs: [[count]],
    minutes: 0,
  });
  if (input.command === "demand")
    return single(
      "demand",
      input.terms.kind === "trade" ? input.terms.count : 1,
    );
  if (input.command === "explore") return single("explore");
  if (
    input.command === "observe" &&
    !input.query &&
    (!input.observerId || input.observerId === actor)
  )
    return single("observe");
  if (input.command === "apply") {
    const a = input.action;
    const stages = "stages" in a ? a.stages : undefined;
    const minutes =
      stages?.[0]?.waitMinutes ?? ("waitMinutes" in a ? a.waitMinutes : 0) ?? 0;
    // 段取りの成果も1案のうち。最終段と申請の表題は重ねて数えない。
    const staged = stages?.map((s) =>
      s.outcome.kind === "item" ? (s.outcome.count ?? 1) : 1,
    );
    const counts = (numbers: number[][]) =>
      staged ? [...numbers, staged] : numbers;
    if (a.type === "generate" && "plans" in a) {
      const plans = a.plans.map(planOperations);
      const kinds = new Set(plans.flat().map((op) => op.type));
      if (kinds.size === 1 && (kinds.has("create") || kinds.has("learn")))
        return {
          scope: kinds.has("learn") ? "learn" : "generate",
          outputs: counts(
            plans.map((ops) =>
              ops.map((op) => (op.type === "create" ? (op.count ?? 1) : 1)),
            ),
          ),
          minutes,
        };
    }
    if (a.type === "law")
      return {
        ...single("change", law.effects?.length),
        picks: Object.entries(a.picks),
      };
    if (a.type === "increase-count") return single(a.type, a.count);
    if (a.type === "observe" && (!a.observerId || a.observerId === actor))
      return single(a.type);
    if (a.type === "state" || a.type === "oppose" || a.type === "seize") {
      const count =
        a.type === "seize"
          ? (a.operation.count ?? 1)
          : [a.targetId].flat().length;
      const effects = "effects" in a ? a.effects : undefined;
      const size =
        effects?.reduce(
          (sum, e) =>
            sum +
            e.states.length +
            (e.endStateIds?.length ?? 0) +
            Number("placeId" in e && !!e.placeId) +
            Number("fatal" in e && !!e.fatal) +
            ("reduction" in e ? Number(e.reduction ?? 0) : 0) +
            ("separate" in e ? Number(e.separate ?? 0) : 0),
          0,
        ) ?? ("endStateIds" in a ? a.endStateIds.length : 0);
      return {
        scope: a.type,
        outputs: counts([
          [a.type === "seize" ? size + count : Math.max(size, count)],
        ]),
        minutes,
      };
    }
  }
  throw new AccessError(
    409,
    "LAW_SCOPE",
    "この行動には指定の拡張法則を適用できません。種類が異なる成果は別の申請にしてください。",
  );
}

export async function selectLaw(
  db: Db,
  world: string,
  actor: string,
  input: Submission,
): Promise<LawUse | undefined> {
  if (!("lawId" in input) || !input.lawId) return;
  const { lawId, lawRevision } = input;
  return judgmentStage("lawSelect", async () => {
    const current = await activeLaw(db, world, lawId);
    if (!current || (lawRevision && current.revision !== lawRevision))
      changed();
    const { law, revision } = current;
    const worldLaws = await getWorldLaws(db, world);
    const issue = await lean<string | null>({
      kind: "application",
      world: worldLaws,
      // IDの一覧だけで決めた枠は、相手がその一覧にあることも確かめる。
      law: {
        ...law,
        slots: (law.slots ?? []).map(({ name, from }) => ({
          name,
          options: from.every((id) => z.uuid().safeParse(id).success)
            ? from
            : null,
        })),
      },
      picks: [],
      ...proposal(input, actor, law),
    });
    if (issue) {
      const reason =
        issue === "minutes"
          ? `この法則では実時間で${law.minMinutes}分以上の waitMinutes が必要です。`
          : issue === "count"
            ? `この法則で認める1案の成果数は${law.maxOutput}までです。`
            : issue === "scope"
              ? "選んだ法則の適用範囲と行動が一致しません。"
              : issue === "picks"
                ? "法則の枠の相手を、候補から選び直してください。"
                : "この法則は現在の世界の委任範囲から外れています。";
      throw new AccessError(409, "LAW_NOT_APPLICABLE", reason);
    }
    const picks =
      input.command === "apply" && input.action.type === "law"
        ? Object.values(input.action.picks)
        : [];
    return { world, actor, lawId, law, revision, worldLaws, picks };
  });
}

async function policy(db: Db, world: string) {
  const { rows } = await db.query(
    "SELECT laws FROM creation_policy WHERE world_id=$1 FOR SHARE",
    [world],
  );
  return WorldLaws.parse(rows[0]?.laws ?? {});
}

// 取得後にJevを呼ぶ間はロックしない。抽選と同じ取引で、世界→拡張の順に再照合する。
export async function confirmLaw(db: Db, use: LawUse | undefined) {
  if (!use) return;
  return judgmentStage("lawConfirm", async () => {
    const laws = await policy(db, use.world);
    const active = await activeLaw(db, use.world, use.lawId);
    if (
      !active ||
      active.revision !== use.revision ||
      canonical(laws) !== canonical(use.worldLaws)
    )
      changed();
  });
}
