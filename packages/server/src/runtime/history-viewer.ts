import { ItemOutcome, type WorldEdge } from "@gestaloka/contracts";
import { z } from "zod";
import type { BotPlay, Entry } from "./bot-play.js";
import { notifiedTradeParty } from "./exchange-notice.js";
import { itemOutcomeMessage } from "./play-applications.js";
import {
  historyCreatedExchange,
  historyCreatedRecipient,
  historyExchangeHolders,
  historyExchangePairs,
  historyMoveEndpoints,
  historyPurchasesWithoutRequest,
  historyRoomApproved,
  historyRoomItems,
  historyTradeIds,
  historyTransferKey,
  possibleHistoryExchangeItems,
  recordedInstantTradeRecipient,
  recordedTradeReceipt,
  tradeHistoryView,
  type HistoryTrade,
} from "./trade-history.js";
import {
  firstTradeAssignment,
  readInstantPurchaseSeller,
  tradeApprovals,
  tradePartyStanding,
} from "./trade-party.js";
import {
  demandTradeReceived,
  settledTrades,
  tradeReceiptParty,
} from "./trade-receipt.js";

type Bot = Pick<BotPlay, "pool" | "store" | "world">;

export function entryVisible(entry: Entry, actor: string) {
  return (
    entry.recordedFor !== actor &&
    (!entry.speechWitnesses || entry.speechWitnesses.includes(actor))
  );
}

// 旧い申し出は利用者の発言ではなく、受領画面にシステムが追記した条件で判別する。公開交換の出品の印は、会話売買の申請を示さない。
export const storedTradeApplicantPredicate = `(
         (r.conversation_applicant_verified IS TRUE AND r.command IS DISTINCT FROM 'offer')
         OR a.share ? 'seriesExchange' OR a.share#>>'{trade,terms,paymentLabel}' IS NOT NULL
         OR (r.command='offer-exchange' AND r.result->>'applicationId'=r.id::text
           AND r.result->>'state' IN ('receiving','pending'))
         OR (r.command='demand' AND r.result->>'state'='receiving'
           AND r.result#>>'{receiving,applicationId}'=r.id::text
           AND r.result#>>'{receiving,senderId}'<>r.actor_id::text
           AND r.result#>'{receiving,recipients}' ? r.actor_id::text)
         OR (r.command='say' AND r.result->>'applicationId'=r.id::text
           AND r.result#>>'{receiving,applicationId}'=r.id::text
           AND split_part(r.result#>>'{receiving,text}',chr(10),-1)
             ~ '×[0-9]+を.+×[0-9]+で(お譲りします|買い取ります)。$')
)`;

// 履歴の正本・終了時の写しはそのまま残し、利用者に返す写しだけを絞る。
export async function historyForViewer<T>(
  bot: Bot,
  world: string,
  actor: string,
  user: string | undefined,
  archive: T,
): Promise<T> {
  const ids = historyTradeIds(archive);
  if (!ids.size) return archive;
  const hidden = new Map<string, HistoryTrade>();
  const visible = new Map<string, HistoryTrade>();
  const orphanPurchases = historyPurchasesWithoutRequest(archive);
  const allIds = [...ids];
  const [trades, sources] = await Promise.all([
    settledTrades(bot.pool, world, allIds),
    historyTradeSources(bot, world, allIds),
  ]);
  const unresolved: string[] = [];
  const manual = new Map<
    string,
    {
      sender?: string;
      recordedSender?: string;
      createdRecipients?: string[];
      recipients: string[];
      opened: Date | null;
      items: unknown[];
    }
  >();
  const candidates: {
    id: string;
    kind: HistoryTrade;
    direct: boolean;
    applicant: boolean;
    instantSeller?: boolean;
  }[] = [];
  for (const id of ids) {
    const trade = trades.get(id);
    const stored = sources.get(id);
    if (stored?.excluded || trade?.row.share || trade?.row.offer) continue;
    const purchase =
      stored?.purchase === true ||
      (trade?.row.command === "demand" &&
        trade.row.result?.state === "accepted");
    const source =
      trade?.row.actor_id ??
      (stored?.transferRecipients?.length ? undefined : stored?.actor_id);
    if (!source) {
      if (orphanPurchases.has(id)) hidden.set(id, "purchase");
      else unresolved.push(id);
      continue;
    }
    const kind = purchase ? "purchase" : "receipt";
    if (
      !user ||
      (trade && actor !== trade.buyer && actor !== trade.seller) ||
      (!trade && purchase && actor !== source)
    ) {
      hidden.set(id, kind);
      continue;
    }
    const direct =
      source === actor &&
      !stored?.recipient &&
      !(trade && demandTradeReceived(trade.row, id));
    candidates.push({
      id,
      kind,
      direct,
      applicant: direct && !purchase,
      instantSeller:
        purchase &&
        trade?.seller === actor &&
        trade.row.hasInstantPurchaseSeller === true,
    });
  }

  if (unresolved.length) {
    const { rows } = await bot.pool.query<{
      id: string;
      message: string | null;
      entries: {
        actorId?: string;
        applicationId?: string;
        input?: string;
        instantSceneAtReceipt?: boolean;
        historySession?: string;
        historyTurn?: number;
        result?: unknown;
      }[];
    }>(
      `SELECT c.payload->'receiptResult'->>'applicationId' AS id,
           c.payload->'receiptResult'->>'message' AS message,
           COALESCE(jsonb_agg(evidence.entry || jsonb_build_object('instantSceneAtReceipt',
             appearance.id IS NOT NULL AND CASE
               WHEN promotion.through IS NOT NULL THEN c.id <= promotion.through
               ELSE NOT EXISTS (SELECT 1 FROM bot_npc npc
                 WHERE npc.world_id=s.world_id AND npc.actor_id=appearance.actor_id)
             END
           )) FILTER (WHERE evidence.entry IS NOT NULL),'[]'::jsonb) AS entries
         FROM bot_chat c JOIN bot_session s ON s.id=c.session_id
         LEFT JOIN LATERAL (
           SELECT e.entry || jsonb_build_object('historySession', n.session_id, 'historyTurn', n.payload->'turn') AS entry
           FROM bot_chat n
           CROSS JOIN LATERAL jsonb_array_elements(n.payload->'entries') e(entry)
           WHERE n.session_id=c.session_id
             AND jsonb_path_query_array(n.payload,'$.entries[*].result.applicationId')
                 @> jsonb_build_array(c.payload->'receiptResult'->>'applicationId')
             AND e.entry#>>'{result,applicationId}'=c.payload->'receiptResult'->>'applicationId'
           UNION ALL
           SELECT e.entry FROM jsonb_array_elements(s.data->'entries') e(entry)
           WHERE e.entry#>>'{result,applicationId}'=c.payload->'receiptResult'->>'applicationId'
         ) evidence ON true
         LEFT JOIN LATERAL (
           SELECT CASE WHEN evidence.entry->>'applicationId'=c.payload->'receiptResult'->>'applicationId'
             AND evidence.entry->>'actorId' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
             THEN (evidence.entry->>'actorId')::uuid END AS id
         ) applicant ON true
         LEFT JOIN bot_scene appearance ON appearance.world_id=s.world_id
           AND appearance.id=applicant.id AND appearance.actor_id=applicant.id
         LEFT JOIN LATERAL (
           SELECT min(COALESCE(p.profile_chat_id,0)) AS through
           FROM npc_promotion p WHERE p.world_id=s.world_id AND p.npc_id=appearance.actor_id
             AND p.state='approved'
         ) promotion ON appearance.id IS NOT NULL
         WHERE s.world_id=$1 AND c.payload ? 'receiptResult'
           AND c.payload->'receiptResult'->>'applicationId'=ANY($2::text[])
           AND c.payload->'receiptResult'->>'outcome'='accepted'
         GROUP BY c.id`,
      [world, unresolved],
    );
    const parties = new Map<string, { sender?: string; recipient: string }>();
    for (const { id, message, entries } of rows) {
      const stored = sources.get(id);
      const sender = stored?.actor_id;
      const recipients = stored?.transferRecipients;
      if (sender && recipients?.length) {
        for (const { actorId, result } of entries) {
          if (!actorId || !recipients.includes(actorId)) continue;
          const items = historyRoomItems(id, result);
          if (items.length > (manual.get(id)?.items.length ?? 0)) {
            manual.set(id, {
              sender,
              recipients,
              opened: stored.receivedAt,
              items,
            });
          }
        }
        // 別人の承認行だけが残れば、明細を本人向けに復元できない。
        if (manual.has(id)) continue;
      }
      const instantRecipient = recordedInstantTradeRecipient(id, entries);
      if (instantRecipient) {
        parties.set(id, { recipient: instantRecipient });
        continue;
      }
      if (recordedInstantTradeRecipient(id, entries, false)) {
        hidden.set(id, "receipt");
        continue;
      }
      // 要求が消えても、同じ申請の会話に残る成立済みの品を照合する。
      if (!stored) {
        const applicants = new Set(
          entries.flatMap((entry) =>
            entry.applicationId === id && entry.actorId ? [entry.actorId] : [],
          ),
        );
        const recordedSender =
          applicants.size === 1 ? [...applicants][0] : undefined;
        const recipients = [
          ...new Set(
            entries.flatMap((entry) => (entry.actorId ? [entry.actorId] : [])),
          ),
        ];
        const approvals = entries.filter((entry) =>
          historyRoomApproved(id, entry),
        );
        const items = approvals
          .map((entry) => historyRoomItems(id, entry.result))
          .reduce(
            (largest, next) => (next.length > largest.length ? next : largest),
            [],
          );
        const createdRecipients = approvals.flatMap((entry) =>
          entry.actorId ? [entry.actorId] : [],
        );
        if (
          items.length > 1 &&
          ((applicants.size && recipients.length > 1) ||
            items.some(historyCreatedRecipient))
        ) {
          manual.set(id, {
            recipients,
            createdRecipients,
            ...(recordedSender && { recordedSender }),
            opened: null,
            items,
          });
          continue;
        }
      }
      if (
        recordedTradeReceipt(id, message, undefined) ||
        entries.some(({ result }) => recordedTradeReceipt(id, null, result))
      )
        hidden.set(id, "receipt");
    }
    for (const [id, { sender, recipient }] of parties) {
      if (user && (actor === sender || actor === recipient) && !hidden.has(id))
        candidates.push({
          id,
          kind: "receipt",
          direct: actor === sender,
          applicant: false,
        });
      else hidden.set(id, "receipt");
    }
  }
  const bagIds = new Set<string>();
  const receiptIds = new Set<string>();
  for (const [id, { items, sender, recipients }] of manual) {
    const parties = new Set(sender ? [sender, ...recipients] : recipients);
    if (parties.size < 2) continue;
    const moves = items.flatMap((item) => {
      const move = historyMoveEndpoints(item);
      return move && move.from !== move.to ? [move] : [];
    });
    const reciprocal =
      new Set(moves.map(({ from }) => from)).size > 1 &&
      new Set(moves.map(({ to }) => to)).size > 1;
    const created = new Set(items.map(historyCreatedRecipient));
    const pay = moves.filter(({ from }) => created.has(from));
    if (!reciprocal && !pay.length) continue;
    // 人物だけで逆向きの移転が否定できる申請は所持を読まない。
    const party = (id: string) => (parties.has(id) ? id : undefined);
    const direct = { from: party, to: party, before: (id: string) => id };
    const unverified = moves.some(({ from, to }) => !party(from) || !party(to));
    if (
      pay.some(({ to }) => !party(to)) ||
      (reciprocal &&
        unverified &&
        possibleHistoryExchangeItems(items, direct).size)
    ) {
      bagIds.add(id);
      receiptIds.add(id);
    } else if (
      user &&
      sender &&
      (historyExchangePairs(items, direct).length ||
        historyCreatedExchange(items, sender, recipients, direct).pairs.length)
    )
      receiptIds.add(id);
  }
  if (user) for (const { id } of candidates) receiptIds.add(id);
  const graph = receiptIds.size
    ? (await bot.world(world).catch(() => undefined))?.id
    : undefined;
  const context = graph && manual.size ? bot.store.context(graph) : undefined;
  const receipts = graph
    ? await bot.store.receipts(graph, [...receiptIds]).catch(() => [])
    : [];
  const byId = new Map(receipts.map((receipt) => [receipt.commitId, receipt]));
  if (user && candidates.length) {
    const committed = new Map(
      receipts
        .filter(({ committedAt }) => Number.isFinite(Date.parse(committedAt)))
        .map(({ commitId, committedAt }) => [commitId, committedAt]),
    );
    // 承認と担当の確認は既存の判定を使い、同時に調べる件数を限る。
    const batchSize = 8;
    for (let i = 0; i < candidates.length; i += batchSize)
      await Promise.all(
        candidates
          .slice(i, i + batchSize)
          .map(async ({ id, kind, direct, applicant, instantSeller }) => {
            const committedAt = committed.get(id);
            const scope = { world, actor, user, id };
            if (
              committedAt &&
              ((instantSeller &&
                (await readInstantPurchaseSeller(bot.pool, scope))) ||
                (await tradeReceiptParty(
                  bot.pool,
                  scope,
                  committedAt,
                  direct ? id : undefined,
                  applicant,
                )))
            )
              visible.set(id, kind);
            else hidden.set(id, kind);
          }),
      );
  }
  const endIds = new Set(
    [...bagIds].flatMap((id) => byId.get(id)?.changes?.endEdges ?? []),
  );
  const historicalEdges =
    graph && endIds.size
      ? await bot.store.edges(graph, [...endIds]).catch(() => undefined)
      : new Map<string, WorldEdge>();
  let firstAssignment: Promise<boolean> | undefined;
  const historyExchangeParty = async (
    id: string,
    sender: string,
    opened: Date | null,
    committedAt: string,
    user: string,
  ) => {
    const direct = actor === sender ? id : undefined;
    let source = direct;
    if (!direct) {
      const approvals = tradeApprovals(
        "$1",
        "$2",
        "$3",
        "$4",
        opened ? "$5" : undefined,
      );
      // 承認の一致と、別人の結果が未保存かどうかを同じ時点で調べる。
      const query = `SELECT approval.id, EXISTS (
               SELECT 1 FROM bot_request pending
               WHERE pending.world_id=$2 AND pending.actor_id=$3 AND pending.command='receive'
                 AND pending.received_at BETWEEN
                   COALESCE($5::timestamptz,$4::timestamptz-interval '1 hour') AND $4::timestamptz
                 AND pending.user_id IS DISTINCT FROM $6::uuid AND pending.result IS NULL
             ) AS "pendingOther"
             FROM (VALUES (1)) AS scope
             LEFT JOIN LATERAL (${approvals}) approval ON TRUE`;
      const {
        rows: [approval],
      } = await bot.pool.query<{
        id: string | null;
        pendingOther?: boolean;
      }>(query, [id, world, actor, committedAt, opened, user]);
      if (approval?.pendingOther) return false;
      source = approval?.id ?? undefined;
    }
    const party = source
      ? await tradePartyStanding(bot.pool, world, actor, source)
      : undefined;
    if (
      (party?.userId === user && party.proven) ||
      (await notifiedTradeParty(bot.pool, { world, actor, user, id }, direct))
    )
      return true;
    return !!(
      (direct || opened) &&
      party?.userId === user &&
      party.current &&
      party.assigned &&
      (await (firstAssignment ??= firstTradeAssignment(
        bot.pool,
        world,
        actor,
        user,
      )))
    );
  };
  const exchangeView = new Map<
    string,
    {
      items: unknown[];
      all: Set<string>;
      allowed: Set<string>;
      uncertain: Set<string>;
    }
  >();
  for (const [
    id,
    { sender, recordedSender, createdRecipients, recipients, opened, items },
  ] of manual) {
    const receipt = byId.get(id);
    const people = sender ? [sender, ...recipients] : recipients;
    const endEdges = receipt?.changes?.endEdges ?? [];
    const needsHoldings = bagIds.has(id);
    const lookupFailed =
      needsHoldings &&
      (!receipt ||
        !context ||
        endEdges.some((edge) => !historicalEdges?.has(edge)));
    const historicalHolders =
      !needsHoldings || lookupFailed
        ? undefined
        : await historyExchangeHolders(
            context,
            receipt?.at,
            items,
            people,
            endEdges.flatMap((id) => {
              const edge = historicalEdges?.get(id);
              return edge ? [edge] : [];
            }),
            receipt?.changes?.edges,
          ).catch(() => undefined);
    const holders =
      historicalHolders ??
      (await historyExchangeHolders(undefined, undefined, items, people));
    const created = historyCreatedExchange(
      items,
      sender ?? recordedSender,
      createdRecipients ?? recipients,
      holders,
    );
    const pairs = [...historyExchangePairs(items, holders), ...created.pairs];
    const uncertain = needsHoldings
      ? possibleHistoryExchangeItems(items, holders)
      : new Set<string>();
    for (const key of created.uncertain) uncertain.add(key);
    const all = new Set([...pairs.flatMap((pair) => pair.items), ...uncertain]);
    if (!all.size) continue;
    const allowed = new Set<string>();
    if (
      user &&
      sender &&
      receipt &&
      Number.isFinite(Date.parse(receipt.committedAt)) &&
      pairs.some((pair) => pair.parties.includes(actor)) &&
      (await historyExchangeParty(
        id,
        sender,
        opened,
        receipt.committedAt,
        user,
      ))
    ) {
      for (const pair of pairs)
        if (pair.parties.includes(actor))
          for (const key of pair.items) allowed.add(key);
    }
    exchangeView.set(id, { items, all, allowed, uncertain });
  }
  let grant = false;
  if (
    visible.size ||
    [...exchangeView.values()].some((view) => view.allowed.size)
  ) {
    const access = await bot.pool.query(
      `SELECT 1 FROM world_access a JOIN world_subject s ON s.id=a.subject_id
         JOIN app_user u ON u.id=s.user_id
         WHERE a.construction_id=$1 AND a.actor_id=$2 AND a.role='player'
           AND s.user_id=$3 AND s.active AND NOT u.banned
           AND NOT EXISTS (SELECT 1 FROM bot_npc n WHERE n.world_id=$1 AND n.actor_id=$2
             AND (n.controller='bot' AND n.user_id=$3) IS NOT TRUE)`,
      [world, actor, user],
    );
    grant = !!access.rowCount;
    if (!grant) for (const [id, kind] of visible) hidden.set(id, kind);
  }
  for (const [id, { items, all, allowed, uncertain }] of exchangeView) {
    const omit = new Set([...all].filter((key) => !grant || !allowed.has(key)));
    if (!omit.size) continue;
    const remaining =
      z
        .array(ItemOutcome)
        .safeParse(items.filter((item) => !omit.has(historyTransferKey(item))))
        .data ?? [];
    const fallback = remaining
      .filter((item) => item.holding)
      .map((item) => `「${item.label}」を受け渡しました。`)
      .join("");
    const message =
      context && remaining.length
        ? await itemOutcomeMessage(context, remaining).catch(() => fallback)
        : fallback;
    hidden.set(id, {
      items: omit,
      message:
        ([...omit].some((key) => uncertain.has(key))
          ? "受領が成立しました。"
          : "売買が成立しました。") + message,
    });
  }
  return tradeHistoryView(archive, hidden);
}

async function historyTradeSources(bot: Bot, world: string, ids: string[]) {
  const { rows } = await bot.pool.query<{
    id: string;
    actor_id: string;
    excluded: boolean;
    purchase: boolean | null;
    recipient: boolean | null;
    transferRecipients: string[] | null;
    receivedAt: Date | null;
  }>(
    `SELECT c.id,c.actor_id,c.excluded,c.purchase,c.recipient,
           CASE WHEN c.applicant IS NOT TRUE THEN c.transfer_recipients END AS "transferRecipients",
           c.received_at AS "receivedAt"
         FROM (
         SELECT r.id, r.actor_id, r.received_at,
           (r.command='exchange' OR a.id IS NOT NULL) AS excluded,
           ${storedTradeApplicantPredicate} AS applicant,
           CASE WHEN r.command='update' AND r.result->>'state'='receiving'
             AND r.result->>'applicationId'=r.id::text
             AND r.result#>>'{receiving,applicationId}'=r.id::text
             AND r.result#>>'{receiving,senderId}'=r.actor_id::text
             AND jsonb_typeof(r.result#>'{receiving,recipients}')='array'
             THEN r.result#>'{receiving,recipients}'
           END AS transfer_recipients,
           (r.command='demand' AND r.result->>'state'='receiving') AS recipient,
           -- 出現個体は代価を持たない。品が届き、代価が消費された要求を確かめる。
           (r.command='demand' AND r.result->>'state'='accepted' AND r.result#>>'{outcome,success}'='true'
            AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(r.result->'items')='array' THEN r.result->'items' END
              ) i WHERE i#>>'{holding,toId}'=r.actor_id::text
            ) AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(r.result->'items')='array' THEN r.result->'items' END
              ) i WHERE i->>'consumed'='true'
            )) AS purchase
         FROM bot_request r
         LEFT JOIN play_application a ON a.id=r.id AND a.world_id=r.world_id AND a.sender=r.actor_id
         WHERE r.world_id=$1 AND r.id=ANY($2::uuid[])
       ) c WHERE c.excluded OR c.applicant OR c.purchase OR c.transfer_recipients IS NOT NULL`,
    [world, ids],
  );
  return new Map(rows.map((row) => [row.id, row]));
}
