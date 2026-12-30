import {
  stateNote,
  type PlaySelection,
  type WorldEdge,
} from "@gestaloka/contracts";
import { AccessError } from "../http/access-error.js";
import type { Session } from "./bot-play.js";
import {
  extraTreatmentSlots,
  type ChoiceOption,
  type NativeCommand,
} from "./choice-actions.js";
import { digest } from "./choices.js";
import { notScenery } from "./place-items.js";
import { editableStatus } from "./status-changes.js";

type TreatmentState = {
  id: string;
  text: string;
  relation: WorldEdge;
  relationId: string;
};
type ReadTreatmentStates = (
  target: string,
  select: false | readonly string[],
) => Promise<TreatmentState[]>;

export type TreatmentTarget = {
  targetId: string;
  label: string;
  wounds: { id: string; text: string }[];
};

export type TreatmentSnapshot = {
  revision: string;
  targets: TreatmentTarget[];
  until: number;
};

export function treatmentUnconfirmed(): never {
  throw new AccessError(
    409,
    "TREATMENT_UNCONFIRMED",
    "一度で全員に届く手段と、選んだ傷ごとに効くかどうかを現在の記録から確認できません。対象・傷・根拠を選び直してください。抽選なし・0 SPです。",
  );
}

export function treatmentEnds(
  targets: readonly TreatmentTarget[],
  verdicts: Partial<Record<string, boolean | null>>,
) {
  if (verdicts.treatmentReach !== true) treatmentUnconfirmed();
  const ended = new Set(
    targets
      .flatMap(({ wounds }) => wounds)
      .flatMap(({ id }, i) => {
        const fits = verdicts[`treatmentFits${i}`];
        const blocked = verdicts[`treatmentBlocked${i}`];
        if (typeof fits !== "boolean" || blocked !== !fits)
          treatmentUnconfirmed();
        return fits ? [id] : [];
      }),
  );
  if (!ended.size)
    throw new AccessError(
      409,
      "OPPOSITION_REJECTED",
      "選んだ傷にはいずれも今回の手段が効きません。手段か傷を選び直してください。抽選なし・0 SPです。",
    );
  return ended;
}

export function treatmentResult(
  targets: readonly TreatmentTarget[],
  endEdges: readonly string[],
) {
  const ended = new Set(endEdges);
  return targets.map(({ targetId, label, wounds }) => ({
    targetId,
    label,
    ended: wounds.filter(({ id }) => ended.has(id)),
    remaining: wounds.filter(({ id }) => !ended.has(id)),
  }));
}

export function treatmentChanged(): never {
  throw new AccessError(
    409,
    "CHOICE_CHANGED",
    "手当ての対象・傷・根拠が変わりました。現在の候補を確認し、選び直してください。抽選なし・0 SPです。",
  );
}

export const treatmentStateOption = ({
  relationId,
  text,
  relation,
}: TreatmentState) => ({
  id: relationId,
  label: text,
  detail: stateNote(relation),
});

export async function treatmentChoices(
  picks: PlaySelection["picks"],
  actor: string,
  stateOwner: string | false | undefined,
  people: (ChoiceOption & { instant?: boolean })[],
  members: Session["data"]["members"],
  locations: string[],
  readStates: ReadTreatmentStates,
) {
  const treatable = picks.state
    ? await readStates(stateOwner || actor, false)
    : [];
  const picked = new Set(Object.values(picks));
  const woundsPicked = (key: string) => {
    const slot = new RegExp(`^${key}(?:[0-9]+)?$`);
    return Object.entries(picks)
      .filter(([name]) => slot.test(name))
      .map(([, id]) => id);
  };
  const treatmentPeople = people.filter(
    ({ id, instant }) =>
      instant &&
      members
        .find((m) => m.actorId === id)
        ?.instant?.places.some((place) => locations.includes(place)),
  );
  const editableWound = ({ id, text, relation }: TreatmentState) =>
    editableStatus(relation, { id, kind: "script", text }) &&
    !notScenery.includes(relation.text ?? "");
  const additionalTreatments = new Map<
    string,
    { options: ChoiceOption[]; sameStates: string[] }
  >();
  if (treatmentPeople.some(({ id }) => id === stateOwner))
    for (const slot of extraTreatmentSlots) {
      const id = picks[slot];
      if (!id || !treatmentPeople.some((p) => p.id === id)) break;
      const ids = woundsPicked(slot + "State");
      const states = await readStates(id, ids);
      const texts = new Set(
        states.filter((s) => ids.includes(s.relationId)).map((s) => s.text),
      );
      const all = texts.size ? await readStates(id, false) : [];
      additionalTreatments.set(slot, {
        options: states.map(treatmentStateOption),
        sameStates: all
          .filter((state) => texts.has(state.text) && editableWound(state))
          .map((s) => s.relationId),
      });
    }
  const firstWounds = additionalTreatments.size
    ? new Set(woundsPicked("state"))
    : picked;
  const treated = new Set(
    treatable.filter((s) => firstWounds.has(s.relationId)).map((s) => s.text),
  );
  return {
    treatmentPeople,
    additionalTreatments,
    sameStates: treatable
      .filter(
        (s) =>
          treated.has(s.text) &&
          (!additionalTreatments.size || editableWound(s)),
      )
      .map((s) => s.relationId),
  };
}

export async function treatmentSnapshot(
  session: Session,
  places: string[],
  effects: readonly {
    targetId: string;
    endStateIds?: readonly string[] | undefined;
  }[],
  readStates: ReadTreatmentStates,
): Promise<TreatmentSnapshot> {
  const rows = await Promise.all(
    effects.map(async ({ targetId, endStateIds = [] }) => {
      const instant = session.data.members.find(
        (m) => m.actorId === targetId,
      )?.instant;
      if (
        !instant?.places.some((place) => places.includes(place)) ||
        !endStateIds.length
      )
        return treatmentChanged();
      const states = await readStates(targetId, endStateIds);
      const byId = new Map(states.map((state) => [state.relationId, state]));
      const wounds = endStateIds.map(
        (id) => byId.get(id) ?? treatmentChanged(),
      );
      return {
        target: {
          targetId,
          label: instant.name,
          wounds: wounds.map(({ relationId: id, text }) => ({ id, text })),
        },
        records: [
          instant,
          wounds.map(({ relation, text }) => [relation, text]),
        ],
        until: Math.min(
          ...wounds.map(({ relation }) => relation.period.until ?? Infinity),
        ),
      };
    }),
  );
  return {
    revision: digest([
      session.id,
      session.data.number,
      places,
      rows.map(({ target, records }) => ({ target, records })),
    ]),
    targets: rows.map(({ target }) => target),
    until: Math.min(...rows.map(({ until }) => until)),
  };
}

export function treatmentEffects(template: string, command: NativeCommand) {
  return template === "treat" &&
    command.command === "apply" &&
    command.action.type === "oppose" &&
    Array.isArray(command.action.targetId) &&
    command.action.targetId.length > 1
    ? command.action.effects
    : undefined;
}

export function treatmentNotes(
  treatment: TreatmentSnapshot,
  selected: readonly ChoiceOption[],
) {
  return [
    ...treatment.targets.map(
      ({ label, wounds }) =>
        `「${label}」の手当て対象は${wounds.map(({ text }) => `「${text}」`).join("、")}です。`,
    ),
    selected.length
      ? `選んだ根拠は${selected.map(({ label }) => `「${label}」`).join("、")}です。一度で全員に届き、傷ごとに効くかを送信後に照合します。`
      : "一度で全員に届く手段を示す技能・品・現在の準備を根拠に選んでください。",
    "対象を増やすほど成功しにくくなります",
  ];
}
