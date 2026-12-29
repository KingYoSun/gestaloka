import { derivedId } from "../world/model.js";
import type { ChoiceOption } from "./choice-actions.js";

export const attemptAction = (text: string) =>
  text.length > 400 ? text.slice(0, 400) + "…" : text;

export const individualOutcomes = <T extends { proposals?: T[] }>(
  proposals: T[],
) => proposals.flatMap((p) => p.proposals ?? [p]);

type HistoryEntry = { actorId: string; input: string; result: unknown };
type Outcome = {
  text: string;
  success?: boolean;
  roll?: number;
  repeated?: boolean;
  proposals?: Outcome[];
};

export function recentExperienceCandidates(
  actor: string,
  entries: readonly HistoryEntry[],
) {
  const candidates = new Map<string, ChoiceOption>();
  // 過去の自称や他者の承認待ちを実演扱いしない。
  for (const entry of entries) {
    if (entry.actorId !== actor) continue;
    const { commitId, outcome, observation } =
      (entry.result as {
        commitId?: string;
        outcome?: Outcome;
        observation?: { id: string };
      } | null) ?? {};
    if (!commitId || !outcome) continue;
    let index = 0;
    for (const proposal of individualOutcomes(
      outcome.proposals ?? [{ ...outcome, text: entry.input }],
    )) {
      const position =
        outcome.proposals &&
        (proposal.roll !== undefined ||
          proposal.success === false ||
          "endEdges" in proposal)
          ? index++
          : undefined;
      if (!proposal.success || proposal.roll === undefined || proposal.repeated)
        continue;
      // その場の個体への作用は、出来事のIDの付け方が違う。どちらの記録かは照合で決まる。
      for (const id of observation
        ? [observation.id]
        : position === undefined
          ? [":experience", ":action"].map((suffix) =>
              derivedId(commitId + suffix),
            )
          : [derivedId(`${commitId}:proposal:${position}:experience`)])
        candidates.set(id, {
          id,
          label: "本人の実演",
          detail: attemptAction(proposal.text),
        });
    }
  }
  return candidates;
}
