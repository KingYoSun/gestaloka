import { Alert, AlertDescription, AlertTitle } from "./components/ui/alert.js";
import { Button } from "./components/ui/button.js";
import { errorMessage } from "./api.js";
import { WORLD_DAY_MS } from "@gestaloka/contracts";

export const worldTime = (at: number) =>
  `${new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 3 }).format(at / (at >= WORLD_DAY_MS ? WORLD_DAY_MS : 1000))}${at >= WORLD_DAY_MS ? "日" : "秒"}`;
// 世界生成の記録は世界内時間(T0からのミリ秒)、プレイ中の記録は現実の時刻(エポックミリ秒)を持つ。
export const recordTime = (at: number) =>
  at >= 1e12 ? createdDate(new Date(at).toISOString()) : `T + ${worldTime(at)}`;
export const createdDate = (date: string) =>
  new Intl.DateTimeFormat("ja-JP", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(date));
export function Problem({ error }: { error: unknown }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>処理を確認できませんでした</AlertTitle>
      <AlertDescription>{errorMessage(error)}</AlertDescription>
    </Alert>
  );
}
// 実演の取得が終わっていない一覧の件数。取得済みの分だけと分かるように示し、0件とは書かない。
export const foundCount = (count: number, missing: boolean) =>
  missing
    ? (count ? `取得済み${count.toLocaleString()}件・` : "") +
      "実演の取得は未完了"
    : count.toLocaleString() + "件";
export function MissingExperiences({
  reload,
  action = "読み直す",
  children = "実演の取得が完了しませんでした。取得済みの候補はこのまま使えます。",
}: {
  reload: () => void;
  action?: string;
  children?: React.ReactNode;
}) {
  return (
    <div role="status" className="notice grid justify-items-start gap-2">
      {children}
      <Button type="button" variant="outline" size="sm" onClick={reload}>
        {action}
      </Button>
    </div>
  );
}
export function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="notice">
      {children}
    </p>
  );
}
