// 検証専用。番号は今回関係する「所持者と品」の組。0個はその組の所持なし。
export type Op = { from: number | null; to: number; count: number };
export type Trial = {
  proposed: Op;
  // ここから下は世界側が申請と別に確定した証拠。null の許可は未承認。
  allowed: Op | null;
  needsReceipt: boolean;
  accepted: Op | null;
};
export type Scenario = { stock: number[]; reserved: number[]; steps: Trial[] };

const natural = (n: number) => Number.isSafeInteger(n) && n >= 0;
const same = (a: Op, b: Op | null) =>
  b !== null && a.from === b.from && a.to === b.to && a.count === b.count;

export function run({ stock, reserved, steps }: Scenario): number[] | null {
  if (
    stock.length !== reserved.length ||
    stock.some(
      (n, i) => !natural(n) || !natural(reserved[i]!) || n < reserved[i]!,
    )
  )
    return null;
  const next = stock.slice();
  for (const { proposed, allowed, needsReceipt, accepted } of steps) {
    if (
      !allowed ||
      !same(proposed, allowed) ||
      (needsReceipt && !same(allowed, accepted))
    )
      return null;
    const { from, to, count } = proposed;
    if (
      !natural(count) ||
      count === 0 ||
      !natural(to) ||
      to >= next.length ||
      !natural(next[to]! + count)
    )
      return null;
    if (from !== null) {
      if (
        !natural(from) ||
        from >= next.length ||
        from === to ||
        next[from]! - reserved[from]! < count
      )
        return null;
      next[from] = next[from]! - count;
    }
    next[to] = next[to]! + count;
  }
  return next;
}
