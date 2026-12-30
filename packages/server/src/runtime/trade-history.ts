import { z } from "zod";

type Fields = Record<string, unknown>;
export type HistoryTrade = "receipt" | "purchase";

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
            (!instant &&
              holding?.fromId === actor &&
              typeof holding.toId === "string")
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

export function recordedInstantTradeRecipient(id: string, entries: unknown[]) {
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
      matchesTradeTerms(items, recipient, terms, entry.actorId)
    )
      return recipient;
  }
}

// 要求が消えた場合は成立の行に結び付いた承認の移転だけで判別する。
export function recordedTradeReceipt(
  id: string,
  message: string | null,
  approval: unknown,
  parties?: readonly [sender: string, recipient: string],
) {
  if (
    !parties &&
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
  if (parties) {
    const [sender, recipient] = parties;
    const outbound = moves.filter(
      ({ from, to }) => from === sender && to === recipient,
    );
    const inbound = moves.filter(
      ({ from, to }) => from === recipient && to === sender,
    );
    return (
      sender !== recipient &&
      outbound.length > 0 &&
      inbound.length > 0 &&
      outbound.length + inbound.length === moves.length
    );
  }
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
      if (id && hidden.has(id)) {
        const receipt = object(payload.receiptResult)!;
        out.receiptResult = {
          applicationId: id,
          outcome: receipt.outcome,
          turn: receipt.turn,
          at: receipt.at,
          message: "売買が成立しました",
        };
      }
      if (Array.isArray(payload.entries))
        out.entries = payload.entries.map((value: unknown) => {
          const entry = object(value);
          const id = entry && resultId(entry);
          const trade = id && hidden.get(id);
          if (!entry || !trade) return value;
          const result = object(entry.result);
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
              ...(trade === "receipt" && result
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
