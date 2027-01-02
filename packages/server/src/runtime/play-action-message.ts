import type { PlayCommand } from "@gestaloka/contracts";
import type { z } from "zod";

export function actionMessage(
  input: z.infer<typeof PlayCommand> | { command: "observe" },
  result: Record<string, unknown>,
  continuing: boolean,
  owner: { actorId: string; name: string } | null,
  hasRefusalMessage: boolean,
) {
  switch (input.command) {
    case "start":
      if (input.reservationId) return "依頼を受注しました";
      return continuing
        ? "現在のセッションを継続します"
        : "単独プレイを開始しました";
    case "search":
      return "検索が完了しました";
    case "observe":
      return result.message ? String(result.message) : "周囲を観察しました";
    case "contact":
      return !result.joined
        ? "すでに同じセッションにいます"
        : owner?.actorId === (result.joined as { actorId: string }).actorId
          ? "セッションに合流しました。相手は離席中です。発言や行動は記録に残り、相手が戻ったときに読めます"
          : "セッションに合流しました";
    case "say":
      return (result.outcome as { success?: boolean })?.success === false
        ? "発言・行動を記録しました。その場の存在の登場は判定に失敗しました"
        : "発言・行動を記録しました";
    case "comment":
      return "コメントを受け付けました";
    case "end-turn":
      return "手番を終了しました";
    case "leave":
      return "セッションを分離し、単独プレイを続けます";
    case "finish":
      return "プレイを終了し、履歴を確定しました";
    case "receive": {
      const application = result.application as {
        state: string;
        pending?: number;
        code?: string;
        message?: string;
      };
      if (application.code && application.message) return application.message;
      if (!input.accept)
        return application.state === "rejected"
          ? "あなたの却下を受け付け、申請は却下されました"
          : "あなたの却下を受け付けました。あなたは移動しません";
      return application.state === "waiting"
        ? application.pending === undefined
          ? `あなたの承認を受け付けました。申請は${owner?.name ?? "次の受領者"}の判断待ちです`
          : `あなたの承認を受け付けました。あと${application.pending}人の回答を待っています`
        : "あなたの承認を受け付け、申請は確定しました";
    }
    case "promote-npc":
      if (result.state === "pending" && typeof result.reason === "string")
        return result.reason;
      return result.state === "approved"
        ? "NPCの昇格が承認されました"
        : "NPCの昇格申請を受け付けました。管理者の判断待ちです";
    case "memo":
      return "メモを確定しました";
    case "rename": {
      const outcome = result.outcome as
        { success?: boolean; reason?: string } | undefined;
      if (outcome?.success === false)
        return outcome.reason ?? "改名は認められませんでした";
      return result.state === "receiving"
        ? "改名の受領判断を待っています"
        : "呼び名を確認しました";
    }
    case "explore":
      if (hasRefusalMessage) return "";
      return (result.outcome as { success?: boolean })?.success === false
        ? "新しい場所は見つかりませんでした"
        : "新しい場所を記録しました。placeIdへ移動できます";
    case "vehicle-board":
      return result.departure === "blocked"
        ? "乗りました。状態によって、この乗り物は今は発進できません"
        : result.departure === "check-required"
          ? "乗りました。発進できるかは運行時に確認します"
          : "乗りました。降りるまで乗り物と一緒に移動します";
    case "vehicle-leave":
      return "乗り物から降りました";
    case "vehicle-travel":
      return "乗り物が目的地に到着しました";
    case "vehicle-request-control":
      return result.state === "receiving"
        ? "NPCの承認を待っています"
        : result.state === "rejected"
          ? "対抗判定に失敗しました"
          : "操縦権を確認しました";
    case "update":
      if (input.stealth && result.stealth) {
        const { place } = result.stealth as { place: string };
        return `${place}に到着しました。現在は隠密中です`;
      }
    // fall through
    case "create":
    case "create-batch": {
      const outcome = result.outcome as { success?: boolean } | undefined;
      if (hasRefusalMessage && !outcome?.success) return "";
      if (outcome?.success === false) return "新規作成の判定は失敗しました";
      return result.state === "receiving" || result.state === "pending"
        ? "申請を受け付けました。受領判断を待っています"
        : "申請した変更を確定しました";
    }
    case "offer":
      return "この場所に交換条件を公開しました";
    case "offer-exchange":
    case "exchange":
    case "draw":
      return String(result.message);
    case "draw-configure":
    case "draw-table-publish":
      return result.state === "rejected"
        ? String(result.reason)
        : result.state === "receiving"
          ? "抽選器の設定は受領判断待ちです"
          : "抽選器の設定を公開しました";
    case "oppose":
    case "npc-action": {
      const outcome = result.outcome as
        { success?: boolean; reason?: string } | undefined;
      const message =
        outcome?.success === false
          ? `判定は失敗しました${outcome.reason ? `（${outcome.reason}）` : ""}`
          : input.command === "npc-action" && !input.effect
            ? "NPCの行動を記録しました"
            : "行動の判定に成功しました";
      if (input.command === "npc-action" && input.departs)
        return message + "。NPCは退出しました";
      return message;
    }
  }
}
