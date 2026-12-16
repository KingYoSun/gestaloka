import type { WorldLaws, ExtensionLaw } from "@gestaloka/contracts";
import { lean } from "./lean.js";
import type { SavedOp } from "./gm-ops.js";

export async function checkDelegation(world: WorldLaws, law: ExtensionLaw) {
  return (await lean<boolean>({ kind: "delegate", world, law }))
    ? null
    : "世界が委任した行動、補正幅、成果の個数の範囲を確認してください。";
}

// 抽選は呼び出し側が行う。同じ出目に複数の判定条件がある場合も一度で判定する。
export function outcomes(roll: number, ...limits: number[]) {
  return lean<boolean[]>({ kind: "outcome", roll, limits });
}

export async function passed(roll: number, through: number) {
  return (await outcomes(roll, through))[0]!;
}

// 応答の添字から、審査済みの操作だけを元の順で取り出す。
export async function applicable(
  ops: readonly SavedOp[] | undefined,
  success: boolean,
) {
  if (!ops?.length) return [];
  const selected = await lean<number[]>({
    kind: "effects",
    success,
    used: ops.map((op) => "when" in op && op.when === "used"),
  });
  return selected.map((i) => ops[i]!);
}

export function balance(
  stock: number,
  count: number,
  credit = false,
  reserved = 0,
) {
  return lean<number | null>({
    kind: "balance",
    stock,
    reserved,
    count,
    credit,
  });
}
