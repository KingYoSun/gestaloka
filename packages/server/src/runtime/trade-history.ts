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
  if (typeof object(result?.action)?.message === "string")
    return validId(result?.commitId);
}

function records(archive: Fields) {
  return [...list(archive.entries), ...list(archive.legacy)].flatMap((row) => {
    const payload = object(object(row)?.payload);
    return payload ? [payload] : [];
  });
}

export function historyTradeIds(value: unknown) {
  const archive = object(value);
  const ids = new Set<string>();
  if (!archive) return ids;
  for (const payload of [
    ...records(archive),
    ...records(object(archive.result) ?? {}),
  ]) {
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
