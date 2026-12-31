import type { Change } from "@gestaloka/contracts";
import { changeScope } from "../world/change-scope.js";
import { atTime } from "../world/model.js";
import {
  WorldConflict,
  type WorldContext,
  type WorldStore,
} from "../world/store.js";
import { lean } from "./lean.js";

export type DirectChangeScope = string;
export class PlayScopeConflict extends WorldConflict {
  constructor() {
    super("確定する変更が許可された申請の範囲と一致しません");
  }
}

export function directChangeScope(changes: Change): DirectChangeScope {
  // 受領後は成立時点だけを動かせる。状態の期間の長さは照合に含める。
  return changeScope(atTime(changes, 0, true));
}

export function assertDirectChanges(scope: DirectChangeScope, changes: Change) {
  if (scope !== directChangeScope(changes)) throw new PlayScopeConflict();
}

export type ReceiptReply = {
  actor: string;
  accept: boolean;
  instant?: boolean;
  // 承認の要求と、それを実行している利用者。
  approval?: { source: string; user: string };
};

// 同席、時間差ともに、受領者と発行時の範囲はサーバーの保存記録から取る。
export function receiptDecision(
  r: {
    recipients: string[];
    decided: string[];
    declined?: string[] | undefined;
    perRecipient?: boolean | undefined;
    locates?: { subjectId: string }[] | undefined;
    parallel?: { departAloneOnTimeout: boolean } | undefined;
    directScope?: string | undefined;
    changes: Change;
  },
  reply: ReceiptReply | undefined,
  extra?: [string, unknown],
) {
  const actual = directChangeScope(r.changes);
  // 旧記録に範囲がない場合は保存した差分を使う。
  const scopes = [[r.directScope ?? actual, actual]];
  if (extra) scopes.push([extra[0], changeScope(extra[1])]);
  return lean<{
    state: "waiting" | "rejected" | "expired" | "changed" | "ready";
    decided: string[];
    declined: string[];
    unanswered: string[];
  }>({
    kind: "receipt",
    recipients: r.recipients,
    decided: r.decided,
    declined: r.declined ?? [],
    actor: reply?.actor ?? null,
    accept: reply?.accept ?? false,
    instant: reply?.instant ?? false,
    perRecipient: r.perRecipient ?? false,
    locates: r.locates?.map((op) => op.subjectId) ?? null,
    departAlone: r.parallel?.departAloneOnTimeout ?? false,
    scopes,
  });
}

export function commitPlayChange(
  store: WorldStore,
  lease: Parameters<WorldStore["commit"]>[0],
  context: WorldContext,
  input: Parameters<WorldStore["commit"]>[2] & { changes: Change },
  scope: DirectChangeScope,
  fromBelongingOperations?: boolean,
  reservations?: Parameters<WorldStore["commit"]>[4],
  write?: Parameters<WorldStore["commit"]>[5],
) {
  assertDirectChanges(scope, input.changes);
  return store.commit(
    lease,
    context,
    input,
    fromBelongingOperations,
    reservations,
    write,
  );
}
