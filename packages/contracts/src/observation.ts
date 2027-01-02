import { z } from "zod";

/**
 * 保存せずに毎回読み直す管理照会の共通部分。
 * completeness は読み取りが終わったかだけを示す。complete でも、項目の判定は unknown になり得る。
 */
export const MissingReason = z
  .enum(["not-recorded", "removed", "read-failed", "truncated", "changing"])
  .describe(
    "not-recorded=記録する前の版か記録されない経路、removed=処理の終了や保持期間で消えた、read-failed=読み取りに失敗した、truncated=今回の照会が上限で打ち切った、changing=処理中か読み取り中に変わった",
  );
export const Observation = z
  .object({
    observedAt: z.iso.datetime(),
    completeness: z.enum(["complete", "partial", "unavailable"]),
    missing: z.array(
      z.object({ item: z.string(), reason: MissingReason }).strict(),
    ),
  })
  .strict();
export const Verdict = z.enum([
  "match",
  "mismatch",
  "not-applicable",
  "unknown",
]);

const receipted = z.enum(["present", "absent", "pending", "unavailable"]);
const count = z.number().int().nonnegative();
const RequestState = z
  .enum([
    "completed",
    "receiving",
    "cancelled",
    "conflict",
    "recovered",
    "unfinished",
  ])
  .describe(
    "receiving=相手の承認待ちで結果を保存した、conflict=記録の競合で確定しなかった、recovered=手番の終了後に確定結果だけを回収した、unfinished=結果をまだ保存していない",
  );
/** 世界と要求IDから、申請・予約・進捗・SP・報酬を照合した結果。人物・本文・品名は含めない。 */
export const PlayRequestReport = Observation.extend({
  worldId: z.uuid(),
  requestId: z.uuid(),
  request: z.object({
    command: z.string().nullable(),
    receivedAt: z.iso.datetime().nullable(),
    state: RequestState,
    judgment: z
      .enum(["success", "failure", "none", "unknown"])
      .describe("none=品の提供など、判定のない申請"),
    trace: z
      .enum(["candidates", "none", "create", "unsearched", "missing"])
      .describe(
        "予約の候補の記録。candidates=候補あり、none=探して0件、create=候補を探さずに予約を作る申請（別の予約も進める申請は candidates）、unsearched=探さない申請、missing=この判定に使った候補を確認できない（0件とは限らない）",
      ),
    selected: count
      .nullable()
      .optional()
      .describe("照合で選んだ候補の番号。nullは該当なし、省略は記録なし"),
    world: receipted.describe(
      "この申請の世界の確定記録。設計図の段階を完成させた提供では、段階の確定記録",
    ),
  }),
  appearance: z
    .object({
      draw: z
        .enum(["stopped", "won", "lost", "reused", "not-applicable", "unknown"])
        .describe(
          "抽選の区分。stopped=抽選の前に止まった、won・lost=今回の抽選で成功・失敗、reused=過去の失敗の結果を使い、今回は抽選していない、not-applicable=登場を指定していない申請、unknown=記録がなく分からない",
        ),
      stop: z
        .string()
        .nullable()
        .describe(
          "止まった理由のコード。結果が未保存なら、選択式の申請が最後に断られた理由。nullは、止まっていないか記録がない（missingで分ける）",
        ),
      speech: z
        .enum([...receipted.options, "not-applicable", "unknown"])
        .describe("発言の、世界の確定記録"),
      entry: z
        .enum([...receipted.options, "not-applicable", "unknown"])
        .describe(
          "登場の、世界の確定記録。確定した発言の出来事から読み、今その場にいるかは示さない",
        ),
      sp: z
        .object({
          reported: count.nullable().describe("応答の消費SP。nullは記録なし"),
          charged: count.describe(
            "日次枠に計上したSP。結果が未保存なら、後で増減し得る",
          ),
        })
        .describe("一致するかはchecksのspで示す"),
    })
    .optional()
    .describe(
      "発言（say）で人物や生き物を登場させる申請の記録。照会でappearanceを指定したときだけ返す",
    ),
  consumption: z
    .object({
      consumed: count
        .nullable()
        .describe(
          "同じ要求の確定で減ったと確かめられた個数の合計。nullは不明か対象外で、0とは限らない",
        ),
      items: z
        .array(
          z.object({
            planned: count
              .nullable()
              .describe("判定に保存した消費予定。nullは個数の記録なし"),
            consumed: count
              .nullable()
              .describe("確定した消費数。失敗なら0。nullは不明"),
          }),
        )
        .nullable()
        .describe(
          "消費予定の品ごとの照合。空は使い切る品を選ばなかった申請、nullは予定の記録なしか対象外",
        ),
    })
    .optional()
    .describe(
      "選択式の手当て（treat）・置き換え（replace）で使い切る品の、予定と確定。照会でconsumptionを指定したときだけ返す",
    ),
  trade: z
    .object({
      approval: z.enum([
        "approved",
        "declined",
        "pending",
        "unknown",
        "not-applicable",
      ]),
      settlement: z.enum([
        "committed",
        "not-committed",
        "pending",
        "unknown",
        "not-applicable",
      ]),
      payment: z.enum([
        "transferred",
        "consumed",
        "not-applied",
        "unknown",
        "not-applicable",
      ]),
      destination: z.enum([
        "seller",
        "storage",
        "consumed",
        "unknown",
        "not-applicable",
      ]),
      basis: z.array(
        z.enum([
          "receipt-decision",
          "application-decision",
          "exchange-request",
          "world-receipt",
          "holding-change",
          "stack-increase",
          "consumption-change",
        ]),
      ),
    })
    .strict()
    .optional()
    .describe(
      "売買の承認・成立・代価・反映先と根拠の種類。照会でtradeを指定したときだけ返す。不明の理由はmissingに示す",
    ),
  payment: z
    .object({
      savedRun: z
        .enum([
          "created",
          "reused",
          "failed",
          "empty",
          "none",
          "same-commit",
          "unrecorded",
        ])
        .describe(
          "申請結果を保存した回の支払い処理。same-commit=品の提供と同じ確定で払った",
        ),
      receipt: z
        .enum([...receipted.options, "not-separate"])
        .describe(
          "同じ要求の世界側の支払いの控え。not-separate=品の提供など、別の控えを作らない申請で、未払いを意味しない",
        ),
      from: z.uuid().nullable().describe("直接の記録がある支払い元の予約"),
    })
    .describe(
      "3つは別の事実で、savedRunがfailedでもreceiptはpresentになり得る",
    ),
  reservations: z.array(
    z.object({
      reservationId: z.uuid(),
      roles: z
        .array(z.enum(["created", "target", "counted", "specified"]))
        .describe("specified=提供先など、申請で指定した予約"),
      state: z
        .enum([
          "active",
          "advanced",
          "fulfilled",
          "released",
          "ended",
          "unknown",
        ])
        .describe("advanced=次の段の予約（currentId）へ進んだ"),
      currentId: z.uuid().nullable(),
      requirements: z.array(z.object({ count, provided: count })),
      reward: z
        .object({ each: count, remaining: count, held: count.nullable() })
        .nullable(),
    }),
  ),
  checks: z.array(
    z.object({
      item: z.enum([
        "result",
        "sp",
        "counted",
        "progress",
        "payment",
        "payer",
        "reservation",
        "escrow",
        "provision",
        "appearance",
        "consumption",
      ]),
      reservationId: z.uuid().optional(),
      verdict: Verdict,
      reason: MissingReason.optional(),
      basis: z.string(),
    }),
  ),
}).strict();

/** 申告に紐づく取引1件の照合。値は、同じ要求IDを trade 付きで照合した結果と同じ。 */
export const ReportTradeReport = Observation.extend({
  worldId: z.uuid(),
  reportId: z.uuid(),
  tradeId: z.uuid(),
  trade: PlayRequestReport.shape.trade.unwrap(),
}).strict();

// 期間の判定はミリ秒で行う。細かい指定を丸めると、違う期間を同じ期間とみなすので断る。
const Millisecond = z.iso
  .datetime({ offset: true })
  .refine((v) => !/\.\d{4}/.test(v), {
    message: "秒の小数は3桁（ミリ秒）までで指定してください",
  })
  .describe("秒の小数は3桁（ミリ秒）まで");
export const PlayActivityQuery = z
  .object({
    worldId: z.uuid(),
    actorId: z.uuid(),
    from: Millisecond,
    to: Millisecond,
    // 前の応答の next。ほかの項目は変えずに渡す。
    after: z.string().max(400).optional(),
  })
  .strict()
  .refine(
    (v) => {
      const span = Date.parse(v.to) - Date.parse(v.from);
      return span > 0 && span <= 86400000;
    },
    { message: "期間の終了は開始より後の24時間以内にしてください" },
  );
/** 人物1人の、期間内に受け付けた申請・作成した通知と、照会時点の在席。本文・接続・利用者は含めない。 */
export const PlayActivityReport = Observation.extend({
  worldId: z.uuid(),
  actorId: z.uuid(),
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  requests: z
    .array(
      z.object({
        requestId: z.uuid(),
        attributed: z
          .boolean()
          .describe(
            "利用者の記録があるか。falseは、設計図の出品などサーバーの処理が作った行を含み、本人の申請とは数えない。trueでも本人の操作とは限らない",
          ),
        command: z.string().nullable(),
        template: z
          .enum(["consume", "travel", "direct", "other"])
          .nullable()
          .describe(
            "候補から選んだ申請の種類。consume=飲食などの使用、travel=移動、direct=直接の操作（複数の移動を含み得る）、other=ほか、null=記録なし。断られた申請にも残り、成立は示さない",
          ),
        receivedAt: z.iso.datetime(),
        state: RequestState,
        world: z
          .enum(["present", "absent", "unavailable"])
          .describe(
            "この申請の世界の確定記録。absentは記録がないことだけを示し、会話や接触による合流など世界の記録を変えない申請も含む",
          ),
        committedAt: z.iso
          .datetime()
          .nullable()
          .describe("世界に確定した時刻。期間の外でもそのまま返す"),
      }),
    )
    .describe("期間内に受け付けた申請。受付の早い順"),
  commitsInPeriod: z
    .literal("not-exhaustive")
    .describe(
      "期間内の確定をすべては示さない。期間前に受け付けた申請と、追従・乗り物・予約などこの人物の申請にない確定は含まない",
    ),
  presence: z
    .array(
      z.object({
        active: z.boolean(),
        lastSeen: z.iso
          .datetime()
          .describe(
            "待受・状態の確認・操作で最後に更新した時刻。activeがfalseでも解除した時刻とは限らない",
          ),
        present: z
          .boolean()
          .describe("照会時点で在席とみなすか。activeで、最終確認が10分以内"),
      }),
    )
    .describe("接続ごとの現在の行。期間とは関係なく、過去の在席は示さない"),
  notices: z
    .array(
      z.object({
        createdAt: z.iso.datetime(),
        read: z
          .boolean()
          .describe(
            "照会時点の既読の印。通知一覧の応答に載せたことを示し、本人が読んだ証明ではない",
          ),
      }),
    )
    .describe("期間内に作成した通知。作成の早い順"),
  next: z
    .string()
    .nullable()
    .describe(
      "申請か通知に続きがあるときの位置。nullでなければ、この応答の件数は一部だけ",
    ),
}).strict();
