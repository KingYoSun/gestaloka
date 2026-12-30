import { AccessError } from "../http/access-error.js";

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
