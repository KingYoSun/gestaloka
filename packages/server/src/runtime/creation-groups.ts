import type { BelongingOp, PlayCommand } from "@gestaloka/contracts";
import type { z } from "zod";
import { AccessError } from "../http/access-error.js";
import { canonical } from "../llm/prompt.js";
import { BelongingRejected } from "../world/belongings.js";

type Input = z.infer<typeof PlayCommand> | { command: "observe" };
type CreationProposal = Extract<
  Input,
  { command: "create-batch" }
>["proposals"][number];
const ownWork = (actor: string, ops: BelongingOp[]) =>
  ops.every((op) =>
    op.type === "create"
      ? op.holder === actor
      : op.type === "learn" && op.person === actor,
  );
export function creationGroups(input: Input, actor: string) {
  let originals: CreationProposal[];
  if (input.command === "create-batch") {
    originals = input.proposals;
    if (
      new Set(originals.map((p) => canonical({ ...p, intent: undefined })))
        .size !== originals.length
    )
      throw new AccessError(
        409,
        "DUPLICATE_PROPOSAL",
        "同じ案が重複しています",
      );
  } else if (
    input.command === "update" &&
    !input.waitMinutes &&
    input.operations &&
    !ownWork(actor, input.operations)
  ) {
    originals = [
      {
        text: input.text,
        operations: input.operations,
        materials: input.materials,
      },
    ];
  } else return;
  const learnCount = originals.reduce(
    (n, p) =>
      n +
      ("operations" in p
        ? p.operations.filter((op) => op.type === "learn").length
        : 0),
    0,
  );
  if (input.command === "update" && learnCount < 2) return;
  type Group = {
    proposal: CreationProposal;
    parent: number;
    split?: true;
    person?: string;
  };
  const groups = originals.flatMap((proposal, parent): Group[] => {
    if (
      learnCount < 2 ||
      !("operations" in proposal) ||
      proposal.operations.length === 1 ||
      ownWork(actor, proposal.operations)
    )
      return [{ proposal, parent }];
    const skills = proposal.operations.filter((op) => op.type === "learn");
    if (!skills.length) return [{ proposal, parent }];
    const consumed = skills.flatMap((op) => op.consumeSkillIds ?? []);
    if (new Set(consumed).size !== consumed.length)
      throw new BelongingRejected(
        "消費する元技能には、本人が現在習得している別々の技能を指定してください",
      );

    const parts: Group[] = skills.map((op) => ({
      parent,
      split: true,
      person: op.person,
      proposal: { text: op.text, operations: [op] },
    }));
    const other = proposal.operations.filter((op) => op.type !== "learn");
    if (other.length)
      parts.push({
        parent,
        split: true,
        proposal: { text: proposal.text, operations: other },
      });
    return parts;
  });
  return { originals, groups };
}
