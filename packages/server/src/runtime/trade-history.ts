import { z } from "zod";
import type { WorldEdge } from "@gestaloka/contracts";
import { derivedId } from "../world/model.js";
import type { WorldContext } from "../world/store.js";

type Fields = Record<string, unknown>;
export type HistoryTrade =
  "receipt" | "purchase" | { items: ReadonlySet<string>; message: string };

const object = (value: unknown): Fields | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const uuid = z.uuid();
const validId = (value: unknown) =>
  typeof value === "string" && uuid.safeParse(value).success
    ? value
    : undefined;

function receiptId(payload: Fields) {
  const receipt = object(payload.receiptResult);
  if (receipt?.outcome === "accepted") return validId(receipt.applicationId);
}

function resultId(entry: Fields) {
  const result = object(entry.result);
  const application = object(result?.application);
  if (
    result?.state !== "accepted" &&
    result?.state !== "confirmed" &&
    application?.state !== "confirmed"
  )
    return;
  const applicationId = validId(
    entry.applicationId ?? result?.applicationId ?? application?.applicationId,
  );
  if (applicationId) return applicationId;
  // 即時購入には申請欄がなく、システムの追記と確定IDが残る。
  const message = object(result?.action)?.message;
  if (
    object(result?.outcome)?.success !== false &&
    typeof message === "string" &&
    message.endsWith("でお譲りします。")
  )
    return validId(result?.commitId);
}

function records(archive: Fields) {
  return [...list(archive.entries), ...list(archive.legacy)].flatMap((row) => {
    const payload = object(object(row)?.payload);
    return payload ? [payload] : [];
  });
}

function historyPayloads(value: unknown) {
  const archive = object(value);
  return archive
    ? [...records(archive), ...records(object(archive.result) ?? {})]
    : [];
}

// 退会などで要求が消えても、成立時に書かれた品・代価と追記がすべて合う購入は伏せる。
export function historyPurchasesWithoutRequest(value: unknown) {
  const ids = new Set<string>();
  for (const payload of historyPayloads(value))
    for (const raw of list(payload.entries)) {
      const entry = object(raw);
      const result = object(entry?.result);
      const id = validId(result?.commitId);
      const actor = entry?.actorId;
      const message = object(result?.action)?.message;
      if (
        !id ||
        typeof actor !== "string" ||
        result?.state !== "accepted" ||
        object(result.outcome)?.success !== true ||
        typeof message !== "string" ||
        typeof entry?.input !== "string" ||
        !entry.input.endsWith("\n" + message)
      )
        continue;
      if (matchesTradeTerms(result.items, actor, message)) ids.add(id);
    }
  return ids;
}

function matchesTradeTerms(
  items: unknown,
  actor: string,
  message: string,
  instant?: string,
  instantAtReceipt = false,
) {
  const goods = new Map<string, number>();
  const price = new Map<string, number>();
  for (const rawItem of list(items)) {
    const item = object(rawItem);
    const holding = object(item?.holding);
    const label = item?.label;
    const count = item?.count ?? 1;
    if (
      typeof label !== "string" ||
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 1
    )
      continue;
    const amounts =
      holding?.toId === actor &&
      (!instant ||
        holding.fromId === instant ||
        (holding.fromId === null && item?.created === true))
        ? goods
        : item?.consumed === true ||
            (holding?.fromId === actor &&
              (instant
                ? instantAtReceipt && holding.toId === instant
                : typeof holding.toId === "string"))
          ? price
          : undefined;
    if (amounts) amounts.set(label, (amounts.get(label) ?? 0) + count);
  }
  if (goods.size !== 1 || price.size !== 1) return false;
  const [[item, count]] = [...goods] as [[string, number]];
  const [[payment, cost]] = [...price] as [[string, number]];
  return (
    message === `${item}×${count}を${payment}×${cost}でお譲りします。` ||
    (!!instant &&
      message === `${payment}×${cost}を${item}×${count}で買い取ります。`)
  );
}

export const instantTurnRequestId = (
  session: string,
  actor: string,
  turn: number,
) => derivedId(["instant", session, actor, turn].join(":"));

export function recordedInstantTradeRecipient(
  id: string,
  entries: unknown[],
  requireInstant = true,
) {
  const instantOffers = new Set<string>();
  for (const value of entries) {
    const entry = object(value);
    const result = object(entry?.result);
    if (
      entry?.applicationId === id &&
      result?.applicationId === id &&
      result.state === "receiving" &&
      entry.instantSceneAtReceipt === true &&
      typeof entry.actorId === "string" &&
      typeof entry.historySession === "string" &&
      typeof entry.historyTurn === "number" &&
      Number.isSafeInteger(entry.historyTurn) &&
      entry.historyTurn >= 0 &&
      instantTurnRequestId(
        entry.historySession,
        entry.actorId,
        entry.historyTurn,
      ) === id
    )
      instantOffers.add(entry.actorId);
  }
  for (const value of entries) {
    const entry = object(value);
    const result = object(entry?.result);
    if (
      entry?.applicationId !== id ||
      result?.state !== "accepted" ||
      typeof entry.input !== "string" ||
      typeof entry.actorId !== "string"
    )
      continue;
    if (requireInstant && !instantOffers.has(entry.actorId)) continue;
    const terms = entry.input.slice(entry.input.lastIndexOf("\n") + 1);
    const items = list(result.items);
    const recipient = items
      .map((item) => object(object(item)?.holding))
      .find(
        (holding) =>
          holding &&
          (holding.fromId === null || holding.fromId === entry.actorId) &&
          typeof holding.toId === "string",
      )?.toId;
    if (
      typeof recipient === "string" &&
      recipient !== entry.actorId &&
      matchesTradeTerms(
        items,
        recipient,
        terms,
        entry.actorId,
        instantOffers.has(entry.actorId),
      )
    )
      return recipient;
  }
}

// 要求が消えた場合は成立の行に結び付いた承認の移転だけで判別する。
export function recordedTradeReceipt(
  id: string,
  message: string | null,
  approval: unknown,
) {
  if (
    message?.startsWith("交換が成立しました。「") &&
    message.endsWith("が同時に移りました。")
  )
    return true;
  const result = object(approval);
  if (result?.applicationId !== id || result.state !== "accepted") return false;
  const moves = list(result.items).flatMap((item) => {
    const holding = object(object(item)?.holding);
    return typeof holding?.toId === "string" &&
      (typeof holding.fromId === "string" || holding.fromId === null)
      ? [{ from: holding.fromId, to: holding.toId }]
      : [];
  });
  const buyer = moves[0]?.to;
  const seller = moves.find(
    ({ from, to }) => from === buyer && to !== buyer,
  )?.to;
  return (
    !!buyer &&
    !!seller &&
    moves.every(
      ({ from, to }) =>
        (to === buyer && (from === seller || from === null)) ||
        (to === seller && from === buyer),
    )
  );
}

export function historyTransferKey(value: unknown) {
  const item = object(value);
  const holding = object(item?.holding);
  return JSON.stringify([item?.itemId, holding?.fromId, holding?.toId]);
}

export function historyRoomApproved(id: string, value: unknown) {
  const entry = object(value);
  const result = object(entry?.result);
  return (
    result?.applicationId === id &&
    (result.state === "accepted" ||
      (result.state === "receiving" && entry?.input === "受領を承認する"))
  );
}

export function historyRoomItems(id: string, approval: unknown) {
  const result = object(approval);
  return result?.applicationId === id && result.state === "accepted"
    ? list(result.items)
    : [];
}

export function historyMoveEndpoints(item: unknown) {
  const holding = object(object(item)?.holding);
  if (typeof holding?.fromId === "string" && typeof holding.toId === "string")
    return { from: holding.fromId, to: holding.toId };
}

// 取引開始時と決着時の両方を確認し、袋を移した同じ確定の関係だけを例外にする。
export async function historyExchangeHolders(
  context: Pick<WorldContext, "outgoingRelations"> | undefined,
  at: number | undefined,
  items: unknown[],
  parties: string[],
  ended: readonly WorldEdge[] = [],
  started: readonly WorldEdge[] = [],
) {
  const people = new Set(parties);
  const endpoints = new Set(
    items.flatMap((item) => {
      const move = historyMoveEndpoints(item);
      return move ? [move.from, move.to] : [];
    }),
  );
  const previous = new Map<string, string>();
  const next = new Map<string, string>();
  const read = new Set(people);
  let frontier = [...endpoints].filter((id) => !read.has(id));
  while (frontier.length) {
    for (const id of frontier) read.add(id);
    const active =
      context && at !== undefined && at > 0
        ? await context.outgoingRelations(
            frontier,
            "has",
            at - 1,
            at,
            false,
            "in",
          )
        : new Map<string, WorldEdge[]>();
    const parents = new Set<string>();
    for (const id of frontier) {
      const held = (active.get(id) ?? []).filter(
        (edge: WorldEdge) => !edge.role,
      );
      const [stable] = held;
      if (
        held.length === 1 &&
        stable &&
        at !== undefined &&
        stable.period.from < at &&
        (stable.period.until === undefined || stable.period.until > at)
      ) {
        previous.set(id, stable.source);
        next.set(id, stable.source);
        parents.add(stable.source);
        continue;
      }
      const before = ended.filter(
        (edge) =>
          edge.kind === "has" &&
          !edge.role &&
          edge.target === id &&
          edge.period.until === at,
      );
      const after = started.filter(
        (edge) =>
          edge.kind === "has" &&
          !edge.role &&
          edge.target === id &&
          edge.period.from === at,
      );
      if (before.length === 1) {
        previous.set(id, before[0]!.source);
        parents.add(before[0]!.source);
      }
      if (before.length === 1 && after.length === 1) {
        next.set(id, after[0]!.source);
        parents.add(after[0]!.source);
      }
    }
    frontier = [...parents].filter((id) => !read.has(id));
  }
  const terminal = (id: string, parents: ReadonlyMap<string, string>) => {
    const seen = new Set<string>();
    let holder: string | undefined = id;
    while (holder && !seen.has(holder)) {
      if (people.has(holder)) return holder;
      seen.add(holder);
      const parent = parents.get(holder);
      if (!parent) return holder;
      holder = parent;
    }
  };
  const resolved = (id: string, parents: ReadonlyMap<string, string>) => {
    const holder = terminal(id, parents);
    return holder && people.has(holder) ? holder : undefined;
  };
  return {
    from: (id: string) => resolved(id, previous),
    to: (id: string) => resolved(id, next),
    before: (id: string) => terminal(id, previous) ?? id,
  };
}

export function historyCreatedRecipient(value: unknown) {
  const item = object(value);
  const holding = object(item?.holding);
  if (
    typeof holding?.toId === "string" &&
    (holding.fromId === null ||
      (holding.fromId === undefined && item?.created === true))
  )
    return holding.toId;
}

export function historyCreatedExchange(
  items: unknown[],
  applicant: string | undefined,
  buyers: string[],
  holders: Awaited<ReturnType<typeof historyExchangeHolders>>,
) {
  const uncertain = new Set<string>();
  const pairs = [...new Set(buyers)].flatMap((buyer) => {
    const seller = applicant !== buyer ? applicant : undefined;
    const goods = items
      .filter((item) => historyCreatedRecipient(item) === buyer)
      .map(historyTransferKey);
    if (!goods.length) return [];
    const payments = items.flatMap((item) => {
      const move = historyMoveEndpoints(item);
      if (!move || move.from !== buyer || move.to === buyer) return [];
      const to = holders.to(move.to);
      const key = historyTransferKey(item);
      if (!to && seller && (holders.from(move.to) ?? seller) === seller) {
        for (const good of goods) uncertain.add(good);
        uncertain.add(key);
        return [];
      }
      const counterpart = to ?? (!seller ? move.to : undefined);
      return counterpart &&
        counterpart !== buyer &&
        (!seller || seller === counterpart)
        ? [{ to: counterpart, key }]
        : [];
    });
    const counterparts = new Set(payments.map(({ to }) => to));
    return counterparts.size === 1
      ? [
          {
            parties: [buyer, payments[0]!.to],
            items: [...goods, ...payments.map(({ key }) => key)],
          },
        ]
      : [];
  });
  return { pairs, uncertain };
}

export function historyExchangePairs(
  items: unknown[],
  holders: Awaited<ReturnType<typeof historyExchangeHolders>>,
) {
  const directions = new Map<
    string,
    { from: string; to: string; items: string[] }
  >();
  for (const item of items) {
    const move = historyMoveEndpoints(item);
    if (!move) continue;
    const from = holders.from(move.from),
      to = holders.to(move.to);
    if (!from || !to || from === to) continue;
    const key = JSON.stringify([from, to]);
    const existing = directions.get(key);
    if (existing) existing.items.push(historyTransferKey(item));
    else directions.set(key, { from, to, items: [historyTransferKey(item)] });
  }
  return [...directions.values()].flatMap(({ from, to, items }) => {
    if (from > to) return [];
    const reverse = directions.get(JSON.stringify([to, from]));
    return reverse
      ? [{ parties: [from, to], items: [...items, ...reverse.items] }]
      : [];
  });
}

// 所持先の不明な袋には、逆向きの二つの移転で同じ持ち主を割り当てる。
export function possibleHistoryExchangeItems(
  items: unknown[],
  holders: Awaited<ReturnType<typeof historyExchangeHolders>>,
) {
  const moves = items.flatMap((item) => {
    const move = historyMoveEndpoints(item);
    if (!move || move.from === move.to) return [];
    const from = holders.from(move.from);
    const to = holders.to(move.to);
    return [
      {
        from: { id: holders.before(move.from), owner: from },
        to: { id: holders.before(move.to), owner: to ?? holders.from(move.to) },
        resolved: !!from && !!to,
        key: historyTransferKey(item),
      },
    ];
  });
  const omitted = new Set<string>();
  for (const [i, left] of moves.entries())
    for (const right of moves.slice(i + 1)) {
      if (left.resolved && right.resolved) continue;
      const first = left.from.owner ?? right.to.owner;
      const second = left.to.owner ?? right.from.owner;
      if (
        (left.from.owner &&
          right.to.owner &&
          left.from.owner !== right.to.owner) ||
        (left.to.owner &&
          right.from.owner &&
          left.to.owner !== right.from.owner) ||
        (first && first === second)
      )
        continue;
      const unresolvedFirst = [left.from, right.to].filter(
        ({ owner }) => !owner,
      );
      const unresolvedSecond = [left.to, right.from].filter(
        ({ owner }) => !owner,
      );
      if (
        unresolvedFirst.some(({ id }) =>
          unresolvedSecond.some((endpoint) => endpoint.id === id),
        )
      )
        continue;
      omitted.add(left.key);
      omitted.add(right.key);
    }
  return omitted;
}

export function historyTradeIds(value: unknown) {
  const ids = new Set<string>();
  for (const payload of historyPayloads(value)) {
    const receipt = receiptId(payload);
    if (receipt) ids.add(receipt);
    for (const value of list(payload.entries)) {
      const entry = object(value);
      const id = entry && resultId(entry);
      if (id) ids.add(id);
    }
  }
  return ids;
}

export function tradeHistoryView<T>(
  value: T,
  hidden: ReadonlyMap<string, HistoryTrade>,
): T {
  if (!hidden.size) return value;
  const archive = object(value);
  if (!archive) return value;
  const view = (archive: Fields): Fields => {
    const redact = (value: unknown) => {
      const row = object(value);
      const payload = object(row?.payload);
      if (!row || !payload) return value;
      const out = { ...payload };
      const id = receiptId(payload);
      const receiptRestriction = id && hidden.get(id);
      if (receiptRestriction) {
        const receipt = object(payload.receiptResult)!;
        out.receiptResult = {
          applicationId: id,
          outcome: receipt.outcome,
          turn: receipt.turn,
          at: receipt.at,
          message:
            typeof receiptRestriction === "object"
              ? receiptRestriction.message
              : "売買が成立しました",
        };
      }
      if (Array.isArray(payload.entries))
        out.entries = payload.entries.map((value: unknown) => {
          const entry = object(value);
          const id = entry && resultId(entry);
          const trade = id && hidden.get(id);
          if (!entry || !trade) return value;
          const result = object(entry.result);
          const remaining =
            typeof trade === "object" && Array.isArray(result?.items)
              ? result.items.filter(
                  (item) => !trade.items.has(historyTransferKey(item)),
                )
              : undefined;
          const action = object(result?.action);
          const message = action?.message;
          const input =
            trade === "purchase" &&
            typeof entry.input === "string" &&
            typeof message === "string" &&
            message &&
            entry.input.endsWith("\n" + message)
              ? entry.input.slice(0, -message.length - 1)
              : entry.input;
          return {
            ...entry,
            input,
            result: {
              ...((trade === "receipt" || typeof trade === "object") && result
                ? Object.fromEntries(
                    [
                      "dice",
                      "thresholdReasons",
                      "diceReasons",
                      "learningReasons",
                    ]
                      .filter((key) => result[key] !== undefined)
                      .map((key) => [key, result[key]]),
                  )
                : {}),
              ...(remaining?.length ? { items: remaining } : {}),
              ...(result?.state === undefined ? {} : { state: result.state }),
              ...(result?.applicationId === undefined
                ? {}
                : { applicationId: result.applicationId }),
            },
          };
        });
      return { ...row, payload: out };
    };
    return {
      ...archive,
      ...(Array.isArray(archive.entries) && {
        entries: archive.entries.map(redact),
      }),
      ...(Array.isArray(archive.legacy) && {
        legacy: archive.legacy.map(redact),
      }),
    };
  };
  const saved = object(archive.result);
  return { ...view(archive), ...(saved && { result: view(saved) }) } as T;
}
