import { embed, semanticConfig } from "../world/judgment-semantic.js";
import type { NpcTaskRow } from "./npc-orchestrator.js";

export type TaskStatement = { speaker: string; text: string; ref?: string };
export type ConversationTask = {
  row: NpcTaskRow;
  ref: string | undefined;
  match: "reference" | "name" | "similar";
  wording: string;
};

const passages = (text: string) =>
  text
    .split(/[。！？\r\n]+|(?:あわせて|それと|それから|あと)[、,]/u)
    .map((part) => part.trim().slice(0, 320))
    .filter(Boolean)
    .slice(0, 8);

export async function matchConversationTasks(
  dialogue: TaskStatement[],
  rows: NpcTaskRow[],
): Promise<ConversationTask[]> {
  const seen = new Set<string>();
  const lines = dialogue
    .slice()
    .reverse()
    .flatMap((statement, i) => {
      if (seen.has(statement.speaker)) return [];
      seen.add(statement.speaker);
      const refersBack = /その件|あの件|さっきの|先ほどの/.test(statement.text);
      return [
        statement,
        ...(refersBack
          ? dialogue
              .slice(0, dialogue.length - i - 1)
              .filter((line) => line.speaker === statement.speaker)
              .slice(-1)
              .reverse()
          : []),
      ];
    });
  const pieces = lines
    .flatMap((line) =>
      passages(line.text).map((wording) => ({
        line,
        wording,
        candidates: rows.filter((row) => row.counterpart_id === line.speaker),
      })),
    )
    .filter((piece) => piece.candidates.length)
    .slice(0, 16);
  const exact: (ConversationTask & { position: number })[][] = pieces.map(
    ({ line, wording, candidates }) =>
      candidates
        .flatMap((row) => {
          const ref =
            wording.includes(row.id) ||
            (!!row.order_record &&
              wording.includes(row.order_record.request?.ref));
          const name = [
            row.purpose,
            row.proof?.kind === "item" ? row.proof.label : "",
          ]
            .filter(Boolean)
            .map((text) => wording.indexOf(text))
            .filter((index) => index >= 0);
          return ref || name.length
            ? [
                {
                  row,
                  ref: line.ref,
                  match: ref ? ("reference" as const) : ("name" as const),
                  wording,
                  position: ref ? -1 : Math.min(...name),
                },
              ]
            : [];
        })
        .sort((a, b) => a.position - b.position),
  );
  const missing = pieces.flatMap((piece, i) => {
    if (exact[i]!.length) return [];
    const candidates =
      piece.candidates.length > 1
        ? piece.candidates
        : piece.candidates.filter((row) => row.proof?.kind === "item");
    return candidates.length ? [{ ...piece, candidates, i }] : [];
  });
  const config = semanticConfig();
  if (config && missing.length) {
    const candidates = [
      ...new Map(
        missing.flatMap((piece) =>
          piece.candidates.map((row) => [row.id, row] as const),
        ),
      ).values(),
    ];
    const vectors = await embed(config, [
      ...missing.map((piece) => "query: " + piece.wording),
      ...candidates.map(
        (row) =>
          "passage: " +
          [
            row.purpose,
            row.proof?.kind === "item" ? row.proof.label : "",
            row.terms?.slice(0, 200),
          ]
            .filter(Boolean)
            .join(" "),
      ),
    ]).catch(() => undefined);
    if (vectors)
      for (const [j, piece] of missing.entries()) {
        const ranked = piece.candidates
          .map((row) => ({
            row,
            score: vectors[j]!.reduce(
              (score, x, k) =>
                score +
                x * vectors[missing.length + candidates.indexOf(row)]![k]!,
              0,
            ),
          }))
          .sort(
            (a, b) => b.score - a.score || a.row.id.localeCompare(b.row.id),
          );
        for (const { row, score } of ranked.slice(0, 2))
          if (score >= 0.78 && ranked[0]!.score - score <= 0.015)
            exact[piece.i]!.push({
              row,
              ref: piece.line.ref,
              match: "similar",
              wording: piece.wording,
              position: 0,
            });
      }
  }
  // Preserve mention order, but prefer an exact reference as the evidence for a repeated match.
  const matches = new Map<string, ConversationTask>();
  for (const candidate of exact.flat()) {
    const prior = matches.get(candidate.row.id);
    if (prior && (prior.match !== "similar" || candidate.match === "similar"))
      continue;
    if (prior) matches.delete(candidate.row.id);
    matches.set(candidate.row.id, {
      row: candidate.row,
      ref: candidate.ref,
      match: candidate.match,
      wording: candidate.wording,
    });
  }
  return [...matches.values()].slice(0, 8);
}
