import Stripe from "stripe";
import type pg from "pg";
import { z } from "zod";
import { type CommerceDisclosure, CommercePlan } from "@gestaloka/contracts";
import { defineSchema } from "../schema.js";
import { serviceStartText } from "./legal.js";
import { AccessError } from "./access-error.js";

type Db = Pick<pg.Pool, "query">;
type SpSubject = string | { userId: string };
type Plan = z.infer<typeof CommercePlan>;
type Disclosure = z.infer<typeof CommerceDisclosure>;
type Setting = {
  version: number;
  accepting: boolean;
  world_ids: string[];
  configuration: Disclosure | null;
  disclosed: boolean;
};
export type BillingMember = {
  customer_id: string | null;
  status: string | null;
  daily_sp: number | null;
  paid_until: Date | null;
  ends_at: Date | null;
};

/** 販売条件・課金の対象・契約。日次SPの計算が読むため、プレイの側からも作成する。 */
export const setupBilling = (pool: pg.Pool) =>
  defineSchema(
    pool,
    `CREATE TABLE IF NOT EXISTS commerce_disclosure (
      singleton boolean PRIMARY KEY CHECK(singleton),configuration jsonb,
      disclosed boolean NOT NULL DEFAULT false CHECK(NOT disclosed OR configuration IS NOT NULL),
      version integer NOT NULL DEFAULT 1,updated_by uuid,updated_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO commerce_disclosure(singleton) VALUES(true) ON CONFLICT DO NOTHING;
      CREATE TABLE IF NOT EXISTS billing_setting (
      singleton boolean PRIMARY KEY CHECK(singleton),accepting boolean NOT NULL DEFAULT false,
      world_ids uuid[] NOT NULL DEFAULT '{}',
      version integer NOT NULL DEFAULT 1,updated_by uuid,updated_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO billing_setting(singleton) VALUES(true) ON CONFLICT DO NOTHING;
      CREATE TABLE IF NOT EXISTS billing_member (
      user_id uuid PRIMARY KEY,customer_id text UNIQUE,status text,
      daily_sp integer,paid_until timestamptz,ends_at timestamptz);
      CREATE TABLE IF NOT EXISTS billing_confirmation (
      user_id uuid NOT NULL REFERENCES billing_member(user_id) ON DELETE CASCADE,
      version integer NOT NULL, action text NOT NULL, confirmed_at timestamptz NOT NULL DEFAULT now());`,
  );

/** 自動更新の契約と支払い済みの利用期限は別に判定する。 */
export const contractEnded = (status: string | null) =>
  !status || status === "canceled" || status === "incomplete_expired";

const paidThrough = (contract: Stripe.Subscription) =>
  (contract.latest_invoice as Stripe.Invoice | null)?.status === "paid"
    ? contract.items.data[0]!.current_period_end
    : null;

const planKey = (plan: Plan) =>
  `gestaloka_${plan.monthlyPriceYen}yen_${plan.paidDailySp}sp`;
const checkoutMessage = (config: Disclosure, plan: Plan) => {
  const terms = config.checkoutTerms ?? config;
  return [
    `${config.serviceName} 1日${plan.paidDailySp} SP。初回・更新時ともに月額${plan.monthlyPriceYen.toLocaleString("ja-JP")}円（税込）。解約するまで1か月ごとに自動で更新します。`,
    `支払い: ${terms.paymentMethods} ${terms.paymentTiming}`,
    `利用開始: ${serviceStartText(terms.serviceStart)}`,
    `解約: ${terms.cancellation}`,
    `返金: ${terms.refunds}`,
    ...(config.offerPeriod
      ? [`募集期限・販売数量: ${config.offerPeriod}`]
      : []),
  ].join("\n");
};
const matchesPlan = (price: Stripe.Price, plan: Plan) =>
  price.currency === "jpy" &&
  price.unit_amount === plan.monthlyPriceYen &&
  price.recurring?.interval === "month" &&
  price.recurring.interval_count === 1 &&
  Number(price.metadata.dailySp) === plan.paidDailySp;

const isPlanPrice = (price: Stripe.Price) => {
  const plan = CommercePlan.safeParse({
    monthlyPriceYen: price.unit_amount,
    paidDailySp: Number(price.metadata.dailySp),
  }).data;
  return plan && price.lookup_key === planKey(plan) && matchesPlan(price, plan);
};

/** 契約の正本はStripe。署名を確認した通知のたびに現在の契約を読み直し、支払い済みの条件だけを保存する。 */
export class Billing {
  readonly #stripe?: Stripe;
  readonly #webhookSecret: string;
  constructor(
    readonly pool: pg.Pool,
    transport: typeof fetch,
    env = process.env,
  ) {
    this.#webhookSecret = env.STRIPE_WEBHOOK_SECRET ?? "";
    if (env.STRIPE_SECRET_KEY && this.#webhookSecret)
      this.#stripe = new Stripe(env.STRIPE_SECRET_KEY, {
        timeout: 15000,
        httpClient: Stripe.createFetchHttpClient(transport),
      });
  }
  #client() {
    if (!this.#stripe)
      throw new AccessError(
        503,
        "BILLING_NOT_CONFIGURED",
        "決済の設定が済んでいません",
      );
    return this.#stripe;
  }
  async setting(db: Db = this.pool) {
    const row = (
      await db.query<Setting>(
        "SELECT b.accepting,b.world_ids,d.configuration,d.disclosed,d.version FROM billing_setting b,commerce_disclosure d",
      )
    ).rows[0]!;
    const missing = this.missing(row);
    return { ...row, missing, open: row.accepting && !missing.length };
  }
  missing({
    disclosed,
    world_ids,
    configuration,
  }: Pick<Setting, "disclosed" | "world_ids" | "configuration">) {
    return [
      ...(this.#stripe
        ? []
        : ["Stripeの鍵（STRIPE_SECRET_KEYとSTRIPE_WEBHOOK_SECRET）"]),
      ...(configuration?.plans.some(
        (plan) => checkoutMessage(configuration, plan).length > 1200,
      )
        ? [
            "Stripeの申込画面の説明が1,200文字を超えます。特商法表記で決済用の短文を設定し、サービス名・募集期限を含めて短くしてください",
          ]
        : []),
      ...(disclosed ? [] : ["特商法表記の公開"]),
      ...(world_ids.length ? [] : ["課金の対象にする世界"]),
    ];
  }
  async member(userId: string, db: Db = this.pool) {
    return (
      await db.query<BillingMember>(
        "SELECT * FROM billing_member WHERE user_id=$1",
        [userId],
      )
    ).rows[0];
  }
  async #locked<T>(run: (db: pg.PoolClient) => Promise<T>) {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      const result = await run(db);
      await db.query("COMMIT");
      return result;
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }
  /** 表記のプランごとに商品と価格を一つ用意する。金額を変えた表記は別の価格になり、既存の契約は元の価格のまま続く。 */
  async #prices({ serviceName, plans }: z.infer<typeof CommerceDisclosure>) {
    const stripe = this.#client();
    const { data } = await stripe.prices.list({
      lookup_keys: plans.map(planKey),
      active: true,
    });
    return Promise.all(
      plans.map(async (plan) => {
        const key = planKey(plan);
        const price =
          data.find((p) => p.lookup_key === key) ??
          (await stripe.prices.create({
            currency: "jpy",
            unit_amount: plan.monthlyPriceYen,
            tax_behavior: "inclusive",
            recurring: { interval: "month" },
            lookup_key: key,
            metadata: { dailySp: plan.paidDailySp },
            product_data: { name: `${serviceName} 1日${plan.paidDailySp} SP` },
          }));
        if (!matchesPlan(price, plan) || price.tax_behavior !== "inclusive")
          throw new AccessError(
            503,
            "BILLING_PRICE_MISMATCH",
            "決済側の料金が販売条件と一致しません",
          );
        return price;
      }),
    );
  }
  async #requireEligible(db: Db, userId: string, worlds: string[]) {
    if (
      !(
        await db.query(
          `SELECT 1 FROM world_participation WHERE user_id=$1 AND construction_id=ANY($2::uuid[])
          UNION ALL SELECT 1 FROM world_access a JOIN world_subject s ON s.id=a.subject_id
          WHERE s.user_id=$1 AND s.active AND a.role='player' AND a.construction_id=ANY($2::uuid[]) LIMIT 1`,
          [userId, worlds],
        )
      ).rowCount
    )
      throw new AccessError(
        403,
        "WORLD_INVITATION_REQUIRED",
        "有料プランの対象の世界に参加してから申し込んでください",
      );
  }
  async paidSession(
    userId: string,
    key: string,
    page: string,
    version: number,
  ) {
    const setting = await this.setting();
    const { configuration } = setting;
    if (!setting.disclosed || !configuration || setting.version !== version)
      throw new AccessError(
        409,
        "SETTINGS_CHANGED",
        "販売条件が変わりました。もう一度確認してください",
      );
    const url =
      key === "change"
        ? await this.portal(userId, page, {
            configuration,
            world_ids: setting.world_ids,
          })
        : await this.#checkout(userId, key, page, setting);
    await this.pool.query(
      "INSERT INTO billing_confirmation(user_id,version,action) VALUES($1,$2,$3)",
      [userId, version, key],
    );
    return url;
  }
  async #checkout(
    userId: string,
    key: string,
    page: string,
    { open, configuration, world_ids }: Setting & { open: boolean },
  ) {
    const stripe = this.#client();
    const index = configuration?.plans.findIndex((p) => planKey(p) === key);
    if (!open || !configuration || index === undefined || index < 0)
      throw new AccessError(
        409,
        "BILLING_CLOSED",
        "このプランの申込みは受け付けていません",
      );
    await this.#requireEligible(this.pool, userId, world_ids);
    const price = (await this.#prices(configuration))[index]!;
    return this.#locked(async (db) => {
      await db.query(
        "INSERT INTO billing_member(user_id) VALUES($1) ON CONFLICT DO NOTHING",
        [userId],
      );
      const member = (
        await db.query<BillingMember>(
          "SELECT * FROM billing_member WHERE user_id=$1 FOR UPDATE",
          [userId],
        )
      ).rows[0]!;
      const customer =
        member.customer_id ??
        (
          await stripe.customers.create(
            { metadata: { userId } },
            { idempotencyKey: `gestaloka-customer-${userId}` },
          )
        ).id;
      await db.query(
        "UPDATE billing_member SET customer_id=$2 WHERE user_id=$1",
        [userId, customer],
      );
      const current = await this.#contract(customer);
      if (current && !contractEnded(current.status))
        throw new AccessError(
          409,
          "ALREADY_SUBSCRIBED",
          "すでに契約があります",
        );
      if (
        (member.paid_until && member.paid_until > new Date()) ||
        (current && (paidThrough(current) ?? 0) * 1000 > Date.now())
      )
        throw new AccessError(
          409,
          "PAID_PERIOD_REMAINS",
          "支払い済みの期間が終わってから再度お申し込みください",
        );
      const opened = await stripe.checkout.sessions.list({
        customer,
        status: "open",
      });
      for (const session of opened.data)
        await stripe.checkout.sessions.expire(session.id);
      return (
        await stripe.checkout.sessions.create({
          mode: "subscription",
          customer,
          locale: "ja",
          allowed_payment_method_types: ["card"],
          line_items: [{ price: price.id, quantity: 1 }],
          success_url: page,
          cancel_url: page,
          expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
          custom_text: {
            submit: {
              message: checkoutMessage(
                configuration,
                configuration.plans[index]!,
              ),
            },
          },
        })
      ).url!;
    });
  }
  async nextAttempt(customer: string) {
    const invoice = (await this.#contract(customer))?.latest_invoice;
    if (
      invoice &&
      typeof invoice !== "string" &&
      invoice.status === "open" &&
      invoice.next_payment_attempt &&
      invoice.next_payment_attempt * 1000 > Date.now()
    )
      return new Date(invoice.next_payment_attempt * 1000);
  }
  async portal(
    userId: string,
    page: string,
    target:
      "manage" | "payment" | { configuration: Disclosure; world_ids: string[] },
  ) {
    const stripe = this.#client();
    const member = await this.member(userId);
    if (!member?.customer_id || contractEnded(member.status))
      throw new AccessError(404, "NOT_FOUND", "契約がありません");
    const action = typeof target === "string" ? target : "change";
    let prices: Stripe.Price[] = [];
    if (typeof target !== "string") {
      await this.#requireEligible(this.pool, userId, target.world_ids);
      prices = await this.#prices(target.configuration);
    }
    const portal =
      action === "change"
        ? "change:" + prices.map((p) => p.id).join(",")
        : action;
    const { data } = await stripe.billingPortal.configurations.list({
      active: true,
      limit: 100,
    });
    const settings =
      data.find(
        ({ metadata, features: f }) =>
          metadata?.gestaloka === portal &&
          f.subscription_update.enabled === (action === "change") &&
          f.payment_method_update.enabled === (action !== "manage") &&
          f.invoice_history.enabled === (action === "payment") &&
          f.subscription_cancel.enabled === (action === "manage") &&
          (action !== "manage" ||
            (f.subscription_cancel.mode === "immediately" &&
              f.subscription_cancel.proration_behavior === "none")),
      ) ??
      (await stripe.billingPortal.configurations.create({
        metadata: { gestaloka: portal },
        features: {
          invoice_history: { enabled: action === "payment" },
          payment_method_update: { enabled: action !== "manage" },
          subscription_cancel: {
            enabled: action === "manage",
            mode: "immediately",
            proration_behavior: "none",
          },
          subscription_update:
            action !== "change"
              ? { enabled: false }
              : {
                  enabled: true,
                  default_allowed_updates: ["price"],
                  proration_behavior: "always_invoice",
                  schedule_at_period_end: {
                    conditions: [{ type: "decreasing_item_amount" }],
                  },
                  products: prices.map((p) => ({
                    product: p.product as string,
                    prices: [p.id],
                  })),
                },
        },
      }));
    return (
      await stripe.billingPortal.sessions.create({
        customer: member.customer_id,
        configuration: settings.id,
        locale: "ja",
        return_url: page,
      })
    ).url;
  }
  /** 退会した人の契約を終え、Stripeの顧客情報を消す。 */
  async close(userId: string) {
    await this.#locked(async (db) => {
      const member = (
        await db.query<BillingMember>(
          "DELETE FROM billing_member WHERE user_id=$1 RETURNING *",
          [userId],
        )
      ).rows[0];
      if (member?.customer_id)
        await this.#client().customers.del(member.customer_id);
    });
  }
  async #contract(customer: string) {
    return (
      await this.#client().subscriptions.list({
        customer,
        status: "all",
        limit: 1,
        expand: ["data.latest_invoice"],
      })
    ).data[0];
  }
  /** 通知の中身は契機にだけ使うため、重複・遅延・順序の逆転があっても同じ結果になる。 */
  async receive(body: Buffer, signature: string) {
    const stripe = this.#client();
    let event: Stripe.Event;
    try {
      event = stripe.webhooks.constructEvent(
        body,
        signature,
        this.#webhookSecret,
      );
    } catch {
      throw new AccessError(400, "INVALID_SIGNATURE", "署名を確認できません");
    }
    const { customer } = event.data.object as { customer?: unknown };
    if (typeof customer !== "string") return;
    await this.#locked(async (db) => {
      const known = await db.query(
        "SELECT 1 FROM billing_member WHERE customer_id=$1 FOR UPDATE",
        [customer],
      );
      if (!known.rowCount) return;
      const currentPlan = async () => {
        const sub = await this.#contract(customer);
        const price = sub?.items.data[0]?.price;
        return price && isPlanPrice(price) ? sub : undefined;
      };
      let contract = await currentPlan();
      const invoice = contract?.latest_invoice;
      // Stripeの自動決済まで有料枠が切れないよう、回収中の最新の更新請求だけを先に決済する。
      // 解約や回収停止の後にも作成通知は届く。失敗後の再試行はStripeに任せる。
      if (
        event.type === "invoice.created" &&
        contract?.status === "active" &&
        !contract.pause_collection &&
        invoice &&
        typeof invoice !== "string" &&
        invoice.id === event.data.object.id &&
        invoice.billing_reason === "subscription_cycle" &&
        invoice.collection_method === "charge_automatically" &&
        invoice.status === "draft" &&
        invoice.auto_advance
      ) {
        await stripe.invoices.pay(invoice.id).catch(() => {});
        contract = await currentPlan();
      }
      if (contract)
        await db.query(
          `UPDATE billing_member SET status=$2,ends_at=to_timestamp($3),
         daily_sp=coalesce($4,daily_sp),paid_until=coalesce(to_timestamp($5),paid_until)
         WHERE customer_id=$1`,
          [customer, ...this.#terms(contract)],
        );
    });
  }
  #terms(contract: Stripe.Subscription) {
    const item = contract.items.data[0]!;
    const until = paidThrough(contract);
    return [
      contract.status,
      contract.cancel_at,
      until ? Number(item.price.metadata.dailySp) : null,
      until,
    ];
  }
  /** 復旧時だけStripeを読み取る。顧客ごとに最新の契約を残し、別ページの重複も判定する。 */
  async reconcile() {
    const stripe = this.#client();
    return this.#locked(async (db) => {
      await db.query(`CREATE TEMP TABLE recovery_customer(
        customer text PRIMARY KEY, owner uuid, status text, ends_at timestamptz, daily_sp integer, paid_until timestamptz
      ) ON COMMIT DROP`);
      for await (const sub of stripe.subscriptions.list({
        status: "all",
        limit: 100,
        expand: ["data.customer", "data.latest_invoice"],
      })) {
        const price = sub.items.data[0]?.price;
        if (!price?.lookup_key?.startsWith("gestaloka_")) continue;
        const c = sub.customer;
        const user =
          typeof c === "string" || c.deleted ? undefined : c.metadata?.userId;
        const valid = isPlanPrice(price);
        await db.query(
          `INSERT INTO recovery_customer VALUES($1,$2,$3,to_timestamp($4),$5,to_timestamp($6))
          ON CONFLICT(customer) DO NOTHING`,
          [
            typeof c === "string" ? c : c.id,
            valid ? (z.uuid().safeParse(user).data ?? null) : null,
            ...(valid ? this.#terms(sub) : [null, null, null, null]),
          ],
        );
      }
      // 退会再適用で同意記録は削除される。既存の別人・別顧客の対応は上書きしない。
      const { rows } = await db.query<{ applied: number; review: string[] }>(`
        WITH candidates AS (
          SELECT *,count(*) OVER(PARTITION BY owner) AS matches FROM recovery_customer
        ), synced AS (
          INSERT INTO billing_member(user_id,customer_id,status,ends_at,daily_sp,paid_until)
          SELECT owner,customer,status,ends_at,daily_sp,paid_until FROM candidates c
          JOIN app_user u ON u.id=c.owner
          WHERE matches=1 AND EXISTS(SELECT 1 FROM app_legal_consent WHERE user_id=u.id)
          AND NOT EXISTS(SELECT 1 FROM billing_member WHERE customer_id=c.customer AND user_id<>c.owner)
          ON CONFLICT(user_id) DO UPDATE SET customer_id=excluded.customer_id,
            status=excluded.status,ends_at=excluded.ends_at,
            daily_sp=coalesce(excluded.daily_sp,billing_member.daily_sp),
            paid_until=coalesce(excluded.paid_until,billing_member.paid_until)
          WHERE billing_member.customer_id IS NULL OR billing_member.customer_id=excluded.customer_id
          RETURNING customer_id
        )
        SELECT count(customer_id)::int AS applied,
          coalesce(array_agg(customer ORDER BY customer) FILTER (WHERE customer_id IS NULL),'{}') AS review
        FROM candidates LEFT JOIN synced ON customer=customer_id`);
      return rows[0]!;
    });
  }
  plans(configuration: z.infer<typeof CommerceDisclosure>) {
    return configuration.plans.map((plan) => ({ ...plan, key: planKey(plan) }));
  }
}

/** 課金の対象の世界では、その日のSPの上限を契約と無料枠で決め、使用量を本人の全人物で数える。担当NPCと対象外の世界は世界の設定に従う。 */
export async function spAllowance(
  db: Db,
  world: string,
  subject: SpSubject,
  now: Date,
) {
  return (
    await db.query<{ limit: number; reset: number; actors: string[] }>(
      `WITH owner AS (
        SELECT coalesce($4::uuid, (
          SELECT s.user_id FROM world_access a JOIN world_subject s ON s.id=a.subject_id
          WHERE a.construction_id=$1 AND a.actor_id=$2 AND a.role='player' AND s.user_id IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2) LIMIT 1
        )) AS user_id WHERE EXISTS(SELECT 1 FROM billing_setting WHERE $1=ANY(world_ids)))
      SELECT extract(epoch FROM daily_sp_reset)::int/60 AS reset,
        coalesce((SELECT daily_sp FROM billing_member JOIN owner USING(user_id) WHERE paid_until>$3),
          (SELECT (configuration->>'freeDailySp')::int FROM commerce_disclosure,owner WHERE owner.user_id IS NOT NULL),daily_sp_limit) AS "limit",
        array_remove($2::uuid||ARRAY(SELECT a.actor_id FROM owner JOIN world_subject s USING(user_id) JOIN world_access a ON a.subject_id=s.id
          WHERE a.construction_id=$1 AND a.role='player' AND a.actor_id IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM bot_npc n WHERE n.world_id=$1 AND n.actor_id=a.actor_id)),NULL) AS actors
      FROM world_construction WHERE id=$1`,
      [
        world,
        typeof subject === "string" ? subject : null,
        now,
        typeof subject === "string" ? null : subject.userId,
      ],
    )
  ).rows[0];
}

export async function dailySpUsage(
  db: Db,
  world: string,
  subject: SpSubject,
  now: Date,
  request?: string,
  confirmed = false,
) {
  const { limit, reset, actors } = (await spAllowance(
    db,
    world,
    subject,
    now,
  )) ?? {
    limit: 100,
    reset: 540,
    actors: typeof subject === "string" ? [subject] : [],
  };
  // 世界で決めた日本時間の時刻の次の到来。残量照会と消費で同じ期間を使う。
  const shift = (540 - reset) * 60000;
  const resetsAt = new Date(
    (Math.floor((now.getTime() + shift) / 86400000) + 1) * 86400000 - shift,
  ).toISOString();
  const { rows } = await db.query<{ used: string }>(
    `SELECT
    (SELECT coalesce(sum(sp_amount),0) FROM bot_request WHERE world_id=$1 AND actor_id=ANY($2::uuid[]) AND sp_reset=$3 AND NOT ($5 AND id=$4))
    + (SELECT coalesce(sum(greatest(a.sp_amount-coalesce(r.sp_amount,0),0)),0)
       FROM bot_adjudication a
       LEFT JOIN bot_request r ON r.id=a.request_id AND r.actor_id=a.actor_id AND r.sp_reset=a.sp_reset
       WHERE a.world_id=$1 AND a.actor_id=ANY($2::uuid[]) AND a.sp_reset=$3 AND a.request_id IS DISTINCT FROM $4 AND a.expires_at>clock_timestamp())
    - (SELECT coalesce(sum(amount),0) FROM daily_sp_grant WHERE world_id=$1 AND actor_id=ANY($2::uuid[]) AND sp_reset=$3) AS used`,
    [world, actors, resetsAt, request ?? null, confirmed],
  );
  return { limit, used: Number(rows[0]!.used), resetsAt };
}
