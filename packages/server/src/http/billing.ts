import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import type pg from "pg";
import { z } from "zod";
import { type CommerceDisclosure, CommercePlan } from "@gestaloka/contracts";
import { defineSchema } from "../schema.js";
import { serviceStartText } from "./legal.js";
import { AccessError } from "./access-error.js";

type Db = Pick<pg.Pool, "query">;
type Plan = z.infer<typeof CommercePlan>;
type Disclosure = z.infer<typeof CommerceDisclosure>;
type Setting = {
  version: number;
  setting_version: number;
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
type Unit = Omit<BillingMember, "customer_id"> & {
  id: string;
  subscription_id: string;
  players: string[];
  next_players: string[] | null;
  switch_at: Date | null;
  capacity: number;
};
const activeUnit =
  "(paid_until>now() OR status NOT IN ('canceled','incomplete_expired'))";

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
      CREATE TABLE IF NOT EXISTS billing_checkout (
      id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES billing_member(user_id) ON DELETE CASCADE,
      session_id text UNIQUE NOT NULL, setting_version integer NOT NULL, state text NOT NULL,
      players uuid[] NOT NULL, next_players uuid[],switch_at timestamptz,capacity integer NOT NULL,
      subscription_id text UNIQUE,status text,daily_sp integer,paid_until timestamptz,ends_at timestamptz);
      CREATE INDEX IF NOT EXISTS billing_checkout_owner ON billing_checkout(user_id);
      CREATE INDEX IF NOT EXISTS billing_checkout_open ON billing_checkout(setting_version) WHERE state='open';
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
  `gestaloka_${plan.monthlyPriceYen}yen_${plan.paidDailySp}sp` +
  (plan.playersPerUnit > 1 ? `_${plan.playersPerUnit}players` : "");
const planText = (plan: Plan) =>
  `1日${plan.paidDailySp} SP（1口につき${plan.playersPerUnit ?? 1}人まで）`;
const checkoutMessage = (
  config: Disclosure,
  plan: Plan,
  additional = false,
) => {
  const terms = config.checkoutTerms ?? config;
  return [
    `${config.serviceName} ${planText(plan)}。${additional ? "初回は次回更新までの日割り、更新時は" : "初回・更新時ともに"}月額${plan.monthlyPriceYen.toLocaleString("ja-JP")}円（税込）。解約するまで1か月ごとに自動で更新します。`,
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
  Number(price.metadata.dailySp) === plan.paidDailySp &&
  Number(price.metadata.playersPerUnit ?? 1) === (plan.playersPerUnit ?? 1);

const isPlanPrice = (price: Stripe.Price) => {
  const plan = CommercePlan.safeParse({
    monthlyPriceYen: price.unit_amount,
    paidDailySp: Number(price.metadata.dailySp),
    playersPerUnit: Number(price.metadata.playersPerUnit ?? 1),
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
        "SELECT b.accepting,b.world_ids,b.version AS setting_version,d.configuration,d.disclosed,d.version FROM billing_setting b,commerce_disclosure d",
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
        (plan) => checkoutMessage(configuration, plan, true).length > 1200,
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
  async units(userId: string, db: Db = this.pool) {
    return (
      await db.query<Unit>(
        `
      SELECT id,subscription_id,status,daily_sp,paid_until,ends_at,switch_at,capacity,
        CASE WHEN switch_at<=now() THEN next_players ELSE players END AS players,
        CASE WHEN switch_at>now() THEN next_players END AS next_players
      FROM billing_checkout WHERE user_id=$1 AND ${activeUnit} ORDER BY id`,
        [userId],
      )
    ).rows;
  }
  async players(userId: string, db: Db = this.pool) {
    return (
      await db.query<{
        actor_id: string;
        construction_id: string;
        world_id: string;
        title: string;
      }>(
        `
      SELECT DISTINCT a.actor_id,c.id AS construction_id,c.world_id,coalesce(nullif(c.public_title,''),c.id::text) AS title
      FROM world_access a JOIN world_subject s ON s.id=a.subject_id
      JOIN world_construction c ON c.id=a.construction_id,billing_setting b
      WHERE s.user_id=$1 AND s.active AND a.role='player' AND NOT a.player_slot_released
        AND a.actor_id IS NOT NULL AND c.id=ANY(b.world_ids)
        AND NOT EXISTS(SELECT 1 FROM bot_npc n WHERE n.world_id=c.id AND n.actor_id=a.actor_id)
      ORDER BY title,a.actor_id`,
        [userId],
      )
    ).rows;
  }
  async summary(db: Db) {
    const {
      rows: [row],
    } = await db.query<{
      contracts: number;
      protectedWorldIds: string[];
      checkouts: Record<string, number>;
      reviewReferences: string[];
    }>(`
      WITH protected AS (
        SELECT user_id,unnest((CASE WHEN switch_at<=now() THEN '{}'::uuid[] ELSE players END)||next_players) AS actor
        FROM billing_checkout WHERE state IN ('open','complete') OR ${activeUnit}
        UNION ALL SELECT user_id,NULL::uuid FROM billing_member WHERE ${activeUnit}
      )
      SELECT ARRAY(SELECT DISTINCT a.construction_id FROM protected p JOIN world_subject s USING(user_id)
        JOIN world_access a ON a.subject_id=s.id,billing_setting b WHERE a.role='player'
        AND (p.actor IS NULL OR a.actor_id=p.actor) AND a.construction_id=ANY(b.world_ids)) AS "protectedWorldIds",
        (count(*) FILTER(WHERE paid_until>now())+(SELECT count(*) FROM billing_member WHERE paid_until>now()))::int AS contracts,
        coalesce(array_agg(id ORDER BY id) FILTER(WHERE state='complete'),'{}') AS "reviewReferences",
        jsonb_build_object('openCheckouts',count(*) FILTER(WHERE state='open'),
          'expiredCheckouts',count(*) FILTER(WHERE state='expired'),
          'invalidatedCheckouts',count(*) FILTER(WHERE state='invalidated'),
          'reviewCheckouts',count(*) FILTER(WHERE state='complete')) AS checkouts
      FROM billing_checkout`);
    return row!;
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
            metadata: {
              dailySp: plan.paidDailySp,
              playersPerUnit: plan.playersPerUnit ?? 1,
            },
            product_data: { name: `${serviceName} ${planText(plan)}` },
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
    players: string[] = [],
    unit?: string,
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
            unit,
          })
        : await this.#checkout(userId, key, page, setting, players);
    await this.pool.query(
      "INSERT INTO billing_confirmation(user_id,version,action) VALUES($1,$2,$3)",
      [userId, version, key],
    );
    return url;
  }
  async #validatePlayers(
    db: Db,
    userId: string,
    selected: string[],
    capacity: number,
    units: Unit[],
    except?: string,
  ) {
    const eligible = await this.players(userId, db);
    const occupied = new Set(
      units
        .filter((u) => u.id !== except)
        .flatMap((u) => [...u.players, ...(u.next_players ?? [])]),
    );
    if (
      !selected.length ||
      selected.length > capacity ||
      new Set(selected).size !== selected.length ||
      selected.some(
        (id) => occupied.has(id) || !eligible.some((p) => p.actor_id === id),
      )
    )
      throw new AccessError(
        409,
        "BILLING_PLAYER_UNAVAILABLE",
        "対象のプレイヤーを選び直してください。1人に複数口は適用できません。",
      );
    return eligible;
  }
  async reassign(userId: string, unitId: string, selected: string[]) {
    return this.#locked(async (db) => {
      await db.query(
        "SELECT 1 FROM billing_member WHERE user_id=$1 FOR UPDATE",
        [userId],
      );
      await db.query("SELECT 1 FROM billing_setting FOR SHARE");
      if (
        (
          await db.query(
            "SELECT 1 FROM billing_checkout WHERE user_id=$1 AND state IN ('open','complete') AND players && $2::uuid[]",
            [userId, z.array(z.uuid()).parse(selected)],
          )
        ).rowCount
      )
        throw new AccessError(
          409,
          "BILLING_PENDING",
          "決済手続き中のプレイヤーです",
        );
      const units = await this.units(userId, db);
      const unit = units.find((u) => u.id === unitId);
      if (!unit?.paid_until || unit.paid_until <= new Date())
        throw new AccessError(
          409,
          "BILLING_NOT_PAID",
          "支払い済みの契約を選んでください",
        );
      const eligible = await this.#validatePlayers(
        db,
        userId,
        selected,
        unit.capacity,
        units,
        unit.id,
      );
      const current =
        eligible.find((p) => unit.players.includes(p.actor_id)) ??
        eligible.find((p) => selected.includes(p.actor_id))!;
      const { resetsAt } = await dailySpUsage(
        db,
        current.construction_id,
        current.actor_id,
        new Date(),
      );
      await db.query(
        `UPDATE billing_checkout SET players=$2,next_players=$3,switch_at=$4 WHERE id=$1`,
        [unit.id, unit.players, selected, resetsAt],
      );
    });
  }
  async #checkout(
    userId: string,
    key: string,
    page: string,
    {
      open,
      configuration,
      world_ids,
      setting_version,
    }: Setting & { open: boolean },
    players: string[],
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
    const plan = configuration.plans[index]!;
    const capacity = plan.playersPerUnit ?? 1;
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
      const units = await this.units(userId, db);
      await this.#validatePlayers(db, userId, players, capacity, units);
      const price = (await this.#prices(configuration))[index]!;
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
      const previous = (
        await db.query<{ session_id: string }>(
          "SELECT session_id FROM billing_checkout WHERE user_id=$1 AND state IN ('open','complete')",
          [userId],
        )
      ).rows[0];
      if (previous) {
        const session = await stripe.checkout.sessions.retrieve(
          previous.session_id,
        );
        if (session.status === "complete")
          throw new AccessError(409, "BILLING_PENDING", "決済結果を確認中です");
        if (session.status === "open")
          await stripe.checkout.sessions.expire(session.id);
        await db.query("DELETE FROM billing_checkout WHERE session_id=$1", [
          session.id,
        ]);
      }
      const current = units.length ? undefined : await this.#contract(customer);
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
      const id = randomUUID();
      const anchor = units.find(
        (u) => u.paid_until && u.paid_until > new Date(),
      )?.paid_until;
      const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        client_reference_id: id,
        subscription_data: {
          metadata: { gestalokaUnit: id },
          ...(anchor
            ? {
                billing_cycle_anchor: Math.floor(anchor.getTime() / 1000),
                proration_behavior: "create_prorations" as const,
              }
            : {}),
        },
        customer,
        locale: "ja",
        allowed_payment_method_types: ["card"],
        line_items: [{ price: price.id, quantity: 1 }],
        success_url: page,
        cancel_url: page,
        expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
        custom_text: {
          submit: {
            message: checkoutMessage(configuration, plan, !!anchor),
          },
        },
      });
      // 発行中に停止が先に確定したら、決済画面を渡さない。停止が後なら発行記録も見える。
      if (
        !(
          await db.query(
            "SELECT 1 FROM billing_setting WHERE accepting AND version=$1 FOR SHARE",
            [setting_version],
          )
        ).rowCount
      ) {
        await stripe.checkout.sessions.expire(session.id).catch(() => {});
        throw new AccessError(
          409,
          "BILLING_CLOSED",
          "受付状態が変わりました。利用プランを再確認してください",
        );
      }
      await db.query(
        `INSERT INTO billing_checkout(user_id,session_id,setting_version,state,id,players,capacity)
         VALUES($1,$2,$3,'open',$4,$5,$6)`,
        [userId, session.id, setting_version, id, players, capacity],
      );
      return session.url!;
    });
  }
  /** 停止した版より前に自分で発行した画面だけを照合する。通信失敗は次回の照合対象に残す。 */
  async inspectCheckouts(version: number, expire: boolean) {
    const { rows } = await this.pool.query<{ session_id: string }>(
      `SELECT session_id FROM billing_checkout,billing_setting
       WHERE NOT accepting AND version=$1 AND state='open' AND setting_version<$1`,
      [version],
    );
    for (const { session_id: id } of rows) {
      let state;
      try {
        const sessions = this.#client().checkout.sessions;
        const session = await sessions.retrieve(id);
        state = session.status;
        if (state === "open" && expire) {
          try {
            await sessions.expire(id);
            state = "invalidated";
          } catch {
            // 決済が先に成立していれば、失効の失敗を未決済とみなさない。
            state = (await sessions.retrieve(id)).status;
          }
        }
      } catch {
        continue;
      }
      if (state && state !== "open")
        await this.pool.query(
          "UPDATE billing_checkout SET state=$2 WHERE session_id=$1 AND state='open'",
          [id, state],
        );
    }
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
      | "manage"
      | "payment"
      | {
          configuration: Disclosure;
          world_ids: string[];
          unit: string | undefined;
        },
  ) {
    const stripe = this.#client();
    const member = await this.member(userId);
    const units = (await this.units(userId)).filter(
      (u) => !contractEnded(u.status),
    );
    const selected =
      typeof target !== "string" && target.unit
        ? units.find((u) => u.id === target.unit)
        : undefined;
    if (
      !member?.customer_id ||
      (contractEnded(member.status) && !units.length) ||
      (typeof target !== "string" && units.length && !selected)
    )
      throw new AccessError(404, "NOT_FOUND", "契約がありません");
    const action = typeof target === "string" ? target : "change";
    let prices: Stripe.Price[] = [];
    if (typeof target !== "string") {
      await this.#requireEligible(this.pool, userId, target.world_ids);
      prices = (await this.#prices(target.configuration)).filter(
        (p) =>
          Number(p.metadata.playersPerUnit ?? 1) >=
          Math.max(
            selected?.players.length ?? 1,
            selected?.next_players?.length ?? 0,
          ),
      );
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
        ...(selected
          ? {
              flow_data: {
                type: "subscription_update" as const,
                subscription_update: { subscription: selected.subscription_id },
              },
            }
          : {}),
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
  #contracts(customer: string) {
    return this.#client().subscriptions.list({
      customer,
      status: "all",
      limit: 100,
      expand: ["data.latest_invoice"],
    });
  }
  async #contract(customer: string) {
    return (await this.#contracts(customer)).data[0];
  }
  async #syncUnit(db: Db, customer: string, sub: Stripe.Subscription) {
    const id = z.uuid().safeParse(sub.metadata.gestalokaUnit).data;
    if (!id) return false;
    const capacity = Number(
      sub.items.data[0]!.price.metadata.playersPerUnit ?? 1,
    );
    const { rowCount } = await db.query(
      `
      UPDATE billing_checkout c SET status=$2,ends_at=to_timestamp($3),
        daily_sp=coalesce($4,c.daily_sp),paid_until=coalesce(to_timestamp($5),c.paid_until),
        subscription_id=$6, capacity=CASE WHEN $4::int IS NULL THEN capacity ELSE $7 END,
        state=CASE WHEN $4::int IS NOT NULL OR state='applied' THEN 'applied'
          WHEN $2='incomplete_expired' THEN 'expired' ELSE 'complete' END
      FROM billing_member m WHERE m.customer_id=$1 AND m.user_id=c.user_id AND c.id=$8
        AND (c.subscription_id IS NULL OR c.subscription_id=$6)
        AND ($4::int IS NULL OR greatest(CASE WHEN c.switch_at<=now() THEN 0 ELSE cardinality(c.players) END,
          cardinality(c.next_players))<=$7)`,
      [customer, ...this.#terms(sub), sub.id, capacity, id],
    );
    return !!rowCount;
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
      // 解約・回収停止後の遅延通知では決済しない。口ごとに現在の更新請求と照合する。
      if (event.type === "invoice.created") {
        for await (const contract of this.#contracts(customer)) {
          const invoice = contract.latest_invoice;
          const price = contract.items.data[0]?.price;
          if (
            invoice &&
            typeof invoice !== "string" &&
            invoice.id === event.data.object.id &&
            price &&
            isPlanPrice(price) &&
            contract.status === "active" &&
            !contract.pause_collection &&
            invoice.billing_reason === "subscription_cycle" &&
            invoice.collection_method === "charge_automatically" &&
            invoice.status === "draft" &&
            invoice.auto_advance
          ) {
            await stripe.invoices.pay(invoice.id).catch(() => {});
            break;
          }
        }
      }
      let legacy = false;
      for await (const contract of this.#contracts(customer)) {
        const price = contract.items.data[0]?.price;
        if (!price || !isPlanPrice(price)) continue;
        if (contract.metadata?.gestalokaUnit) {
          await this.#syncUnit(db, customer, contract);
          continue;
        }
        if (legacy) continue;
        legacy = true;
        await db.query(
          `UPDATE billing_member SET status=$2,ends_at=to_timestamp($3),
         daily_sp=coalesce($4,daily_sp),paid_until=coalesce(to_timestamp($5),paid_until)
         WHERE customer_id=$1`,
          [customer, ...this.#terms(contract)],
        );
      }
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
  /** 配信先の障害でも見つけられるように、Stripe側の記録から照合する。 */
  async checkPayments(since: number, before: number) {
    const stripe = this.#client();
    const paid = new Set<string>();
    let pending = false,
      mismatch = false;
    for await (const event of stripe.events.list({
      created: { gte: since, lt: before },
      types: [
        "checkout.session.completed",
        "invoice.created",
        "invoice.paid",
        "invoice.payment_failed",
        "customer.subscription.updated",
        "customer.subscription.deleted",
      ],
      limit: 100,
    })) {
      if (!event.pending_webhooks && event.type !== "invoice.paid") continue;
      const { customer } = event.data.object as { customer?: string };
      if (!customer) continue;
      const member = (
        await this.pool.query<BillingMember>(
          "SELECT * FROM billing_member WHERE customer_id=$1",
          [customer],
        )
      ).rows[0];
      if (!member) continue;
      if (event.pending_webhooks) pending = true;
      if (event.type !== "invoice.paid" || paid.has(customer)) continue;
      paid.add(customer);
      let found = false;
      for await (const contract of this.#contracts(customer)) {
        if (!contract.items.data[0]?.price.lookup_key?.startsWith("gestaloka_"))
          continue;
        const until = paidThrough(contract);
        if (contractEnded(contract.status) && (until ?? 0) * 1000 < Date.now())
          continue;
        found = true;
        const saved = contract.metadata?.gestalokaUnit
          ? (
              await this.pool.query<BillingMember>(
                "SELECT c.* FROM billing_checkout c JOIN billing_member m USING(user_id) WHERE m.customer_id=$1 AND c.subscription_id=$2",
                [customer, contract.id],
              )
            ).rows[0]
          : member;
        if (
          !until ||
          saved?.status !== contract.status ||
          saved.paid_until?.getTime() !== until * 1000 ||
          saved.daily_sp !==
            Number(contract.items.data[0]!.price.metadata.dailySp)
        )
          mismatch = true;
      }
      if (!found) mismatch = true;
    }
    return { pending, mismatch };
  }
  /** 復旧時だけStripeを読み取る。顧客ごとに最新の契約を残し、別ページの重複も判定する。 */
  async reconcile() {
    const stripe = this.#client();
    return this.#locked(async (db) => {
      const units = new Set<string>(),
        review = new Set<string>();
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
        if (sub.metadata?.gestalokaUnit) {
          const customer = typeof c === "string" ? c : c.id;
          if (
            valid &&
            user &&
            (
              await db.query(
                "SELECT 1 FROM billing_member m JOIN app_legal_consent a USING(user_id) WHERE m.customer_id=$1 AND m.user_id::text=$2",
                [customer, user],
              )
            ).rowCount &&
            (await this.#syncUnit(db, customer, sub))
          )
            units.add(customer);
          else review.add(customer);
          continue;
        }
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
      const result = rows[0]!;
      for (const customer of review) units.delete(customer);
      return {
        applied: result.applied + units.size,
        review: [...new Set([...result.review, ...review])].sort(),
      };
    });
  }
  plans(configuration: z.infer<typeof CommerceDisclosure>) {
    return configuration.plans.map((plan) => ({ ...plan, key: planKey(plan) }));
  }
}

/** 各口の上限と使用量は適用先ごとに決める。従来のアカウント契約は満了まで従来の範囲を保つ。 */
export async function spAllowance(
  db: Db,
  world: string,
  subject: string,
  now: Date,
) {
  return (
    await db.query<{ limit: number; reset: number; actors: string[] }>(
      `WITH owner AS (
          SELECT s.user_id FROM world_access a JOIN world_subject s ON s.id=a.subject_id
          WHERE a.construction_id=$1 AND a.actor_id=$2 AND a.role='player' AND s.user_id IS NOT NULL
          AND EXISTS(SELECT 1 FROM billing_setting WHERE $1=ANY(world_ids))
          AND NOT EXISTS(SELECT 1 FROM bot_npc WHERE world_id=$1 AND actor_id=$2) LIMIT 1),
      assigned AS (
        SELECT daily_sp,CASE WHEN switch_at<=$3 THEN next_players ELSE players END AS targets
        FROM billing_checkout JOIN owner USING(user_id) WHERE paid_until>$3)
      SELECT extract(epoch FROM daily_sp_reset)::int/60 AS reset,
        coalesce((SELECT daily_sp FROM assigned WHERE $2=ANY(targets)),
          (SELECT daily_sp FROM billing_member JOIN owner USING(user_id) WHERE paid_until>$3),
          (SELECT (configuration->>'freeDailySp')::int FROM commerce_disclosure,owner WHERE owner.user_id IS NOT NULL),daily_sp_limit) AS "limit",
        array_remove($2::uuid||ARRAY(SELECT a.actor_id FROM owner JOIN world_subject s USING(user_id) JOIN world_access a ON a.subject_id=s.id
          WHERE a.construction_id=$1 AND a.role='player' AND a.actor_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM assigned)
          AND NOT EXISTS(SELECT 1 FROM bot_npc n WHERE n.world_id=$1 AND n.actor_id=a.actor_id)),NULL) AS actors
      FROM world_construction WHERE id=$1`,
      [world, subject, now],
    )
  ).rows[0];
}

export async function dailySpUsage(
  db: Db,
  world: string,
  subject: string,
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
    actors: [subject],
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
