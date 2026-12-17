#!/usr/bin/env node
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { cliVersion, update } from "./update.js";
import { fileURLToPath } from "node:url";
import { PlayerReferences, localTime, utcTime } from "./references.js";
import { playerWelcome } from "./welcome.js";
import {
  BlockingState,
  describeBlockingStates,
  PlayerDeviceCode,
  PlayerPlayCommand,
  PlayQuote,
  PlayRequestResult,
  WorldApplication,
  applicationSp,
  stateDuration,
  locatedIssues,
  PlayerDeviceStatus,
  SceneRecordPage,
  JoinWorld,
  PlayerIconInput,
  WorldPlayerPage,
  PlayerReportInput,
  PlayerReportStatus,
  PlayerNotices,
  FriendCommand,
  AppointmentCommand,
  Appointments,
  InventoryContents,
  InventoryContentsQuery,
  InventoryBundleCommand,
  ViewersInput,
  WaitingContextStatus,
  WaitingEvent,
  WaitingStatus,
  StoryList,
  StoryListQuery,
  StoryCharacterQuery,
  StoryCharacters,
  StoryPost,
  StoryEdit,
  StoryDelete,
  StoryBookmark,
  StoryRead,
  StoryReadQuery,
  playActionMessage,
} from "@gestaloka/contracts";

import { playerHelp, playerOptions } from "./help.js";

const Profile = z.object({
  server: z.url(),
  worldId: z.uuid(),
  deviceId: z.uuid(),
  secret: z.string(),
  lastRequestId: z.uuid().optional(),
  joinIconRequestId: z.uuid().optional(),
  waitingEnded: z.boolean().optional(),
});
const Request = z.object({
  id: z.uuid(),
  path: z.string(),
  body: z.record(z.string(), z.unknown()),
  authenticated: z.boolean(),
  method: z.enum(["POST", "PUT"]).default("POST"),
  submittedAt: z.number().optional(),
  compact: z.boolean().optional(),
  searchOwner: z.string().optional(),
});
const SceneMembers = z.array(
  z.object({ actorId: z.uuid(), sceneId: z.uuid() }),
);
type Profile = z.infer<typeof Profile>;
const parse = () =>
  parseArgs({
    args: process.argv
      .slice(2)
      .map((arg, i, args) =>
        arg === "--template" && (!args[i + 1] || args[i + 1]!.startsWith("--"))
          ? "--template=list"
          : arg,
      ),
    allowPositionals: true,
    tokens: true,
    options: playerOptions,
  });
let values: ReturnType<typeof parse>["values"] = {};
let profilePath: string, journal: string;
let requestId: string | undefined;
let references: PlayerReferences | undefined;
let pendingStatus: Parameters<PlayerReferences["advanceStatus"]> | undefined;
const welcomePending = "1",
  welcomePrinted = "2";
let welcomeShown = false;
let readingHistory = false;
const render = (value: unknown) =>
  JSON.stringify(
    !references || values["full-ids"] ? value : references.convert(value),
    localTime,
  );
async function save(path: string, data: unknown) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(data) + "\n", { mode: 0o600 });
  await rename(temporary, path);
}
async function load() {
  return Profile.parse(JSON.parse(await readFile(profilePath, "utf8")));
}
function ownerConsent(profile: Profile) {
  const consentUrl = new URL("/auth/legal", profile.server).href;
  return {
    consentUrl,
    message: `アカウントの持ち主に ${consentUrl} を渡してください。持ち主がブラウザーで最新版に同意するとプレイを再開できます。接続と通知の読み取りは引き続き利用できます。`,
  };
}
const statusScope = ({ server, worldId, deviceId }: Profile) =>
  JSON.stringify([new URL(server).origin, worldId, deviceId]);
async function lawPage(profile: Profile, filter: Record<string, string>) {
  const query = new URLSearchParams({ laws: "1", ...filter });
  const result = PlayerReportStatus.parse(
    await http(profile, `/api/worlds/${profile.worldId}/reports?${query}`),
  );
  if (!result.laws) throw new Error("この接続先では法則を照会できません");
  references!.rememberLaws(statusScope(profile), result.laws.items);
  return result;
}
const statusCursor = z
  .string()
  .regex(/^\d{1,19}$/)
  .refine((value) => BigInt(value) <= 9_223_372_036_854_775_807n);
const statusEntries = z.array(
  z.looseObject({
    id: z.union([statusCursor, z.int().nonnegative()]),
    payload: z.unknown(),
  }),
);
async function http(
  profile: Profile,
  path: string,
  body?: unknown,
  authenticated = true,
  method = "POST",
) {
  // Every write reaching this helper is journaled or an idempotent presence update.
  const attempt = async () => {
    const url = new URL(path, profile.server);
    const response = await fetch(url, {
      method: body === undefined ? "GET" : method,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        "x-gestaloka-cli-version": cliVersion,
        ...(authenticated ? { authorization: `Bearer ${profile.secret}` } : {}),
        ...(body === undefined
          ? {}
          : { "content-type": "application/json", "x-gestaloka-request": "1" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json().catch((error: unknown) => {
      if (!(error instanceof SyntaxError)) throw error;
      const details = [`HTTP ${response.status}`];
      const contentType = response.headers.get("content-type");
      const ray = response.headers.get("cf-ray");
      if (contentType) details.push(`Content-Type ${contentType}`);
      if (ray) details.push(`cf-ray ${ray}`);
      throw Object.assign(
        new Error(
          `サーバーの応答をJSONとして読み取れませんでした（${details.join("、")}）`,
        ),
        { code: "HTTP_ERROR" },
      );
    });
    if (!response.ok && data.code === "LEGAL_CONSENT_REQUIRED") {
      const handoff = ownerConsent(profile);
      throw Object.assign(new Error(handoff.message), {
        code: data.code,
        consentUrl: handoff.consentUrl,
      });
    }
    if (!response.ok)
      throw Object.assign(
        new Error(data.message ?? `HTTP ${response.status}`),
        {
          code: data.code ?? "HTTP_ERROR",
          callsUsed: data.callsUsed,
          capacity: data.capacity,
          item: data.item,
          blockingStates: data.blockingStates,
        },
      );
    if (url.pathname === `/api/worlds/${profile.worldId}/session`) {
      delete data.creationCriteria;
      delete data.skillCriteria;
      delete data.exploreCriteria;
      delete data.fumbleCriteria;
    }
    return data;
  };
  // 判定はサーバーで続くので、同じ要求のまま3分まで応答を待ち直す。
  for (const until = Date.now() + 180000; ;)
    try {
      return await attempt();
    } catch (error) {
      if (
        !(error instanceof DOMException) ||
        error.name !== "TimeoutError" ||
        Date.now() >= until
      )
        throw error;
    }
}
const deviceStatus = async (profile: Profile, welcome = false) =>
  PlayerDeviceStatus.parse(
    await http(
      profile,
      welcome ? "/api/player-device?welcome=1" : "/api/player-device",
    ),
  );
async function playerActor(profile: Profile, operation: string) {
  const device = await deviceStatus(profile);
  if (
    device.state !== "ready" ||
    !device.actorId ||
    device.id !== profile.deviceId ||
    device.worldId !== profile.worldId
  )
    throw new Error(`${operation}の担当人物を確認できません`);
  return device.actorId;
}
const searchOwner = async (profile: Profile) =>
  JSON.stringify([statusScope(profile), await playerActor(profile, "検索")]);
async function status(
  profile: Profile,
  after?: string,
  view?: "wait" | "joins" | "device",
) {
  const { welcome, ...device } = await deviceStatus(
    profile,
    references!.cursor("welcome") === welcomePending,
  );
  if (device.legalConsentRequired)
    return { state: "consent_required", device, ...ownerConsent(profile) };
  if (device.state !== "ready") return { state: device.state, device };
  delete device.character;
  const query = new URLSearchParams();
  if (values.scene) query.set("sceneId", z.uuid().parse(values.scene));
  if (after !== undefined) query.set("after", after);
  if (view && view !== "device") query.set("view", view);
  readingHistory = !view;
  const session =
    view === "device"
      ? {}
      : await http(profile, `/api/worlds/${profile.worldId}/session?${query}`);
  const historyMessage =
    session.historyState === "no-new-records"
      ? "新しい記録は0件です。現在の履歴は status --after 0 で読み直せます。"
      : session.historyState === "empty"
        ? "この人物のプレイ履歴はまだ0件です。"
        : undefined;
  const archived = session.result as
    | Partial<Record<"entries" | "legacy", { id: string | number }[]>>
    | undefined;
  if (archived) {
    for (const key of ["entries", "legacy"] as const) {
      const saved = archived[key];
      const current = session[key];
      if (
        Array.isArray(saved) &&
        Array.isArray(current) &&
        saved.length === current.length &&
        saved.every(
          (entry, index) =>
            entry?.id !== undefined && entry.id === current[index]?.id,
        )
      )
        delete archived[key];
    }
    if (!Object.keys(archived).length) delete session.result;
  }
  welcomeShown = !!welcome;
  return {
    state: "ready",
    ...(view ? {} : { device }),
    ...session,
    ...(historyMessage ? { historyMessage } : {}),
    ...(welcome
      ? { welcome: playerWelcome(welcome, device.worldId, profile.server) }
      : {}),
  };
}
const WaitingControl = z.object({ enabled: z.boolean() });
async function waitingControl(profile: Profile) {
  try {
    return WaitingControl.parse(
      JSON.parse(await readFile(join(journal, "waiting.json"), "utf8")),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { enabled: !profile.waitingEnded };
    throw error;
  }
}
async function standby(
  profile: Profile,
  resume = false,
  includeContext = false,
) {
  if (resume) await save(join(journal, "waiting.json"), { enabled: true });
  const control = await waitingControl(profile),
    path = `/api/worlds/${profile.worldId}/waiting${includeContext ? "?context=1" : ""}`;
  const frame = WaitingContextStatus.parse(
    await http(profile, path, { active: control.enabled }),
  );
  if (control.enabled && !(await waitingControl(profile)).enabled)
    return WaitingStatus.parse(await http(profile, path, { active: false }));
  return frame;
}
function waitingNotice(
  frame: z.infer<typeof WaitingEvent>,
  lastWake: string | null = null,
) {
  const progress = frame.progress;
  if (
    progress?.waitingForReturn &&
    progress.waitingForReturn.message === progress.message
  )
    delete progress.message;
  const name = frame.context?.name ?? frame.progress?.name;
  const actionMessage = playActionMessage(
    frame.actionable,
    frame.state === "receiving",
    name,
  );
  return {
    ...frame,
    actionMessage,
    ...(frame.noticeKey
      ? { noticeMessage: "未読の通知があります。notices で読めます" }
      : {}),
    ...(frame.progress?.receiptResults?.length ||
    (frame.progress?.updates.length &&
      (!frame.actionable ||
        frame.wakeKey === lastWake ||
        frame.progress.updates.every(
          ({ transition }) =>
            transition.type === "session-joined" ||
            transition.type === "session-left",
        )))
      ? { notificationMessage: "この通知への操作は不要です" }
      : {}),
  };
}
async function listen(profile: Profile) {
  const registered = await standby(profile, !!values.resume);
  if (!registered.active) return waitingNotice(registered);
  let last = "",
    lastWake: string | null = values["after-wake"] ?? null,
    retry = 1000,
    after = references!.cursor();
  for (;;) {
    if (!(await waitingControl(profile)).enabled)
      return waitingNotice(await standby(profile));
    try {
      const url = new URL(
        `/api/worlds/${profile.worldId}/waiting/events`,
        profile.server,
      );
      url.searchParams.set("context", "1");
      if (!values.once) url.searchParams.set("after", after);
      const response = await fetch(url, {
        redirect: "error",
        headers: {
          authorization: `Bearer ${profile.secret}`,
          accept: "text/event-stream",
          "x-gestaloka-cli-version": cliVersion,
        },
        signal: AbortSignal.timeout(300000),
      });
      if (!response.ok) {
        if (response.status === 426) {
          const error = await response.json();
          throw Object.assign(new Error(error.message), { code: error.code });
        }
        if (response.status < 500)
          throw Object.assign(
            new Error(`待受に接続できません（HTTP ${response.status}）`),
            { code: "WAITING_STREAM_DENIED" },
          );
        await response.body?.cancel();
      } else {
        if (
          !response.body ||
          !response.headers.get("content-type")?.startsWith("text/event-stream")
        )
          throw new Error("手番の通知ストリームを確認できません");
        let buffer = "",
          event = "",
          data = "";
        for await (const chunk of response.body.pipeThrough(
          new TextDecoderStream(),
        )) {
          buffer += chunk;
          let end: number;
          while ((end = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, end).replace(/\r$/, "");
            buffer = buffer.slice(end + 1);
            if (line.startsWith("event:")) event = line.slice(6).trimStart();
            else if (line.startsWith("data:"))
              data += line.slice(5).trimStart() + "\n";
            else if (line === "") {
              if (event === "waiting" && data) {
                const frame = WaitingEvent.parse(JSON.parse(data));
                if (frame.viewerId !== registered.viewerId)
                  throw new Error("待受の人物が一致しません");
                if (!frame.active || frame.state === "inactive")
                  return waitingNotice(frame, lastWake);
                const progress = frame.progress;
                const key = JSON.stringify([
                  frame.state,
                  frame.wakeKey,
                  frame.noticeKey,
                  ...(progress
                    ? [
                        frame.sessionId,
                        frame.turn,
                        progress.actorId,
                        progress.waitingForReturn?.deadline,
                        progress.cursor,
                      ]
                    : []),
                ]);
                if (
                  values.once &&
                  ((frame.actionable &&
                    frame.wakeKey !== values["after-wake"]) ||
                    (frame.noticeKey &&
                      frame.noticeKey !== values["after-notice"]))
                )
                  return waitingNotice(frame, lastWake);
                if (!values.once && key !== last) {
                  console.log(render(waitingNotice(frame, lastWake)));
                  last = key;
                  if (frame.actionable) lastWake = frame.wakeKey;
                  if (progress) after = progress.cursor;
                }
                retry = 1000;
              }
              event = "";
              data = "";
            }
          }
        }
      }
    } catch (error) {
      if (
        !(error instanceof TypeError) &&
        !(
          error instanceof DOMException &&
          ["TimeoutError", "AbortError"].includes(error.name)
        )
      )
        throw error;
    }
    await delay(retry);
    retry = Math.min(30000, retry * 2);
  }
}
function itemDescription(profile: Profile, itemId: string, after?: string) {
  const query = new URLSearchParams({ itemId });
  if (after) query.set("after", after);
  return http(
    profile,
    `/api/worlds/${profile.worldId}/inventory/description?${query}`,
  );
}

async function send(
  profile: Profile,
  saved: z.infer<typeof Request>,
): Promise<Record<string, unknown>> {
  requestId = saved.id;
  let result = await http(
    profile,
    saved.path,
    saved.body,
    saved.authenticated,
    saved.method,
  );
  const icon = saved.path.endsWith("/icon");
  if (icon) result = { hasIcon: result.image !== null };
  if (saved.body.command === "blueprint-list") {
    for (const view of result.quests) {
      const { id, phase, template, plan, buildingId, productId } = view.quest;
      view.quest = {
        id,
        phase,
        name: plan.product?.label ?? plan.building?.label ?? template.name,
        buildingId,
        productId,
      };
      delete view.requirements;
    }
  }
  await save(join(journal, `${saved.id}.json`), { ...saved, result });
  if (saved.compact && saved.body.command === "finish" && result.result) {
    const summary = { ...result.result };
    delete summary.entries;
    delete summary.legacy;
    result = { ...result, result: summary };
  }
  if (saved.searchOwner && Array.isArray(result.dependencies)) {
    result = { ...result, dependencyRequestId: saved.id };
    delete result.dependencies;
  }
  if (
    saved.body.command === "search" &&
    (saved.body.query as { kind?: string } | undefined)?.kind === "subject" &&
    result.material?.node?.kind === "existence"
  ) {
    const description = await itemDescription(
      profile,
      result.material.node.id,
    ).catch((error: unknown) => {
      const code = (error as { code?: string }).code;
      // 文面のない品と区別できるよう、持っていないので読めないことを結果に残す。
      if (code === "ITEM_NOT_HELD")
        result.material.descriptionUnavailable = {
          code,
          message:
            "この品はあなたが持っておらず、今いる場所にも置かれていないので、文面は読めません。読むには、品が置かれた場所へ行くか、持ち主から渡してもらう（move）か、memo で共有してもらってください。",
        };
      else if (code !== "PLAYER_DEVICE_SCOPE") throw error;
    });
    if (description) result.material.description = description;
  }
  if (
    saved.body.command === "say" &&
    saved.submittedAt !== undefined &&
    result.state === "accepted"
  ) {
    const device = await deviceStatus(profile);
    const scene = SceneMembers.safeParse(result.members).data?.find(
      ({ actorId }) => actorId === device.actorId,
    );
    if (scene)
      references!.recordSpeech(
        device.id,
        scene.sceneId,
        saved.id,
        saved.submittedAt,
      );
  }
  const joiningWithIcon = profile.joinIconRequestId === saved.id;
  if (joiningWithIcon) {
    delete profile.joinIconRequestId;
    await save(profilePath, profile);
  }
  if (!saved.authenticated) {
    const { id, userCode, verificationPath } = PlayerDeviceCode.parse(result);
    const connection = await status(profile);
    return {
      ...connection,
      ...(connection.device && {
        device: { ...connection.device, id: undefined },
      }),
      id,
      userCode,
      verificationUrl: new URL(verificationPath, profile.server).href,
    };
  }
  if (
    saved.body.command &&
    (saved.body.command as { operation?: string }).operation ===
      "worlds.join" &&
    profile.joinIconRequestId
  ) {
    profile.lastRequestId = profile.joinIconRequestId;
    await save(profilePath, profile);
    return {
      joinRequestId: saved.id,
      ...(await send(
        profile,
        Request.parse(
          JSON.parse(
            await readFile(
              join(journal, `${profile.joinIconRequestId}.json`),
              "utf8",
            ),
          ),
        ),
      )),
    };
  }
  return {
    ...(saved.path === "/api/operations" || joiningWithIcon
      ? await status(profile)
      : saved.path.endsWith("/reports")
        ? { state: "report" }
        : saved.path.endsWith("/viewers")
          ? { state: "ready" }
          : icon
            ? await status(profile, undefined, "device")
            : {}),
    ...(saved.body.command === "finish"
      ? { state: "finished", sceneId: result.sceneId }
      : {}),
    requestId,
    result,
  };
}
async function submit(
  profile: Profile,
  path: string,
  body: Record<string, unknown>,
  authenticated = true,
  id: string = randomUUID(),
  method: "POST" | "PUT" = "POST",
) {
  requestId = id;
  const saved = {
    id,
    path,
    body: method === "PUT" ? body : { ...body, requestId: id },
    authenticated,
    method,
    ...(body.command === "say" ? { submittedAt: Date.now() } : {}),
    ...(values.view === "compact" && body.command === "finish"
      ? { compact: true }
      : {}),
    ...(values.view === "compact" && body.command === "search"
      ? { searchOwner: await searchOwner(profile) }
      : {}),
  };
  await save(join(journal, `${id}.json`), saved);
  // 判定中に並行して使う照会で、recover の既定の対象を元の操作から変えない。
  if (
    body.command !== "applications" &&
    !(
      body.command === "search" &&
      (body.query as { kind?: string }).kind === "self"
    )
  )
    await save(profilePath, { ...profile, lastRequestId: id });
  return send(profile, saved);
}
function idAndText(entry: string) {
  const [id, ...words] = entry.split("=");
  return { id: id!, text: words.length ? words.join("=") : undefined };
}
function aidOptions() {
  const aids = (["used", "success"] as const).flatMap((when) =>
    (values[`aid-${when}`] ?? []).map((entry) => ({
      ...idAndText(entry),
      when,
    })),
  );
  return aids.length ? aids : undefined;
}
function explorationProposal() {
  const { route, description, exit, series, link, "part-of": partOf } = values;
  if (
    [route, description, exit, series, partOf, link].every(
      (v) => v === undefined,
    )
  )
    return;
  return {
    route,
    description,
    exit,
    series,
    partOf,
    links: link?.map((entry) => {
      const { id, text } = idAndText(entry);
      return { targetId: references!.expand(id), text };
    }),
  };
}
const craftTemplates = ["craft", "craft-leaves", "craft-fumble"];
function materialOptions(tokens: ReturnType<typeof parse>["tokens"]) {
  // parseArgs の values は同名の指定を上書きする。材料の境界は入力順で読む。
  type Options = Pick<
    typeof values,
    "material" | "material-count" | "purpose" | "leaves"
  >;
  const groups: Options[] = [];
  let current: Options = {};
  let leading = false;
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    const key = token.name;
    if (key === "material") {
      if (leading && groups.length)
        throw new Error(
          "材料が複数あるときは、個数・用途・残品を各 --material の後に指定してください",
        );
      if (groups.length) current = {};
      groups.push(current);
    } else {
      if (key !== "material-count" && key !== "purpose" && key !== "leaves")
        continue;
      if (!groups.length) leading = true;
      if (current[key] !== undefined)
        throw new Error(`材料ごとに --${key} は1回だけ指定してください`);
    }
    current[key] = token.value;
  }
  if (!groups.length) {
    if (leading)
      throw new Error(
        "材料の数や用途、残る品を指定するときは --material が必要です",
      );
    return;
  }
  return groups.map(
    ({ material: id, "material-count": count, purpose, leaves }) => {
      if (purpose === "source" && leaves)
        throw new Error("生産元の品は消費しません。--leaves は外してください");
      return {
        id,
        count: count === undefined ? undefined : Number(count),
        purpose,
        leaves: purpose === "source" ? undefined : (leaves ?? null),
      };
    },
  );
}
async function playTemplate(
  template: string,
  tokens: ReturnType<typeof parse>["tokens"],
) {
  const {
    text,
    label,
    skill,
    basis,
    leaves,
    fumble,
    minutes,
    release,
    when,
    "when-condition": condition,
    stages,
  } = values;
  if (
    (when || condition) &&
    (stages || !["state", "learn"].includes(template) || !when || !condition)
  )
    throw new Error(
      "--when と --when-condition は state または learn に一緒に指定してください。--stages とは併用できません",
    );
  if (stages && !["state", "learn", "craft"].includes(template))
    throw new Error("--stages は state、learn、craft のいずれかで使えます");
  const reservation = stages
    ? { growth: true, stages: JSON.parse(await readFile(stages, "utf8")) }
    : condition
      ? { when, whenCondition: JSON.parse(condition) }
      : {};
  const amount = (v?: string) => (v === undefined ? undefined : Number(v));
  const carrySlots = amount(values["carry-slots"]);
  if (template === "attach") {
    if (!values.id) throw new Error("身に付ける品の --id を指定してください");
    return () => ({
      command: "apply",
      dependencies: [],
      action: { type: "attach", itemId: values.id, carrySlots },
    });
  }
  const {
    buff,
    turns,
    "use-leaves": useLeaves,
    "no-effect": noEffect,
  } = values;
  if (!!buff !== !!turns)
    throw new Error("--buff と --turns は一緒に指定してください");
  if (noEffect && (buff || values.restore || useLeaves))
    throw new Error("--no-effect は効果や残品の指定と併用できません");
  const restore = Object.fromEntries(
    (values.restore ?? []).map((entry) => {
      const { id, text } = idAndText(entry);
      return [id, Number(text)];
    }),
  );
  const use =
    noEffect || values.restore || buff || useLeaves
      ? {
          satisfies: Object.keys(restore),
          restore: values.restore && restore,
          buff: buff ? { text: buff, turns: amount(turns) } : undefined,
          leaves: useLeaves,
        }
      : undefined;
  const count = amount(values.count);
  if (template === "consume") {
    if (!values.id || !text)
      throw new Error("消費には --id と --text が必要です");
    if (leaves)
      throw new Error("消費後の残品は --use-leaves に指定してください");
    return () => ({
      command: "apply",
      dependencies: [],
      action: {
        type: "direct",
        text,
        operations: [
          {
            type: "consume",
            id: values.id,
            count,
            onSelf: values["on-self"],
            use,
          },
        ],
      },
    });
  }
  if (["state", "treat", "replace", "end", "oppose"].includes(template)) {
    const { description, performed, target, restrict } = values;
    const endStateIds = values["state-id"];
    if (!text) throw new Error("--text に今回の行為を書いてください");
    if (template === "oppose" && !target)
      throw new Error("対抗する相手を --target で指定してください");
    if ((template === "end" || template === "replace") && !endStateIds?.length)
      throw new Error("--state-id に終える状態の関係IDを指定してください");
    if (
      template !== "end" &&
      !description &&
      !(template === "treat" && performed)
    )
      throw new Error(
        "--description に残る状態を指定してください。手当てだけなら --performed に実際の行為を書いてください",
      );
    return (actor: string) => {
      const targetId = target ?? actor;
      const state = {
        text: description,
        minutes: amount(minutes) ?? null,
        release,
        commandRestrictions: restrict,
      };
      const effects =
        template === "state" &&
        !performed &&
        !release &&
        !restrict &&
        !endStateIds &&
        !minutes
          ? undefined
          : [{ targetId, states: description ? [state] : [], endStateIds }];
      return {
        command: "apply",
        dependencies: [],
        action:
          template === "end"
            ? { type: "state", operation: "end", targetId, text, endStateIds }
            : {
                type: template === "oppose" ? "oppose" : "state",
                targetId,
                text,
                description: description ?? performed,
                performed,
                effects,
                ...reservation,
                ...(template === "oppose"
                  ? { failed: values.failed, anonymous: values.anonymous }
                  : { minutes: amount(minutes) }),
              },
      };
    };
  }
  const learn = template === "learn",
    increase = template === "increase-count",
    craft = craftTemplates.includes(template);
  if (!craft && !learn && !increase)
    throw new Error("gestaloka play --template で申請の種類を確認してください");
  const materials = materialOptions(tokens);
  if (values.summons && (use || carrySlots !== undefined))
    throw new Error("召喚石には使用効果や携行枠を指定できません");
  if (learn && (!text || !skill || !basis))
    throw new Error("習得には --text、--skill、--basis を指定してください");
  if (!learn && (skill || values["consume-skill"]))
    throw new Error("--skill と --consume-skill は learn で指定してください");
  if (increase && (!values.id || !values.count || !text))
    throw new Error("個数の増加には --id、--count、--text を指定してください");
  if (craft && (!text || !label || !basis))
    throw new Error("製作には --text、--label、--basis を指定してください");
  if (
    craft &&
    !materials &&
    !stages &&
    (!values.intent || template === "craft-leaves")
  )
    throw new Error(
      "製作には --material が必要です。材料を使わないときは craft か craft-fumble で --intent を指定してください",
    );
  if (template === "craft-leaves" && !leaves)
    throw new Error("--leaves に加工後に残る品の名前を指定してください");
  if (template === "craft" && leaves !== undefined)
    throw new Error(
      "--leaves は craft-leaves か craft-fumble で指定してください",
    );
  if (
    (craft && (template === "craft-fumble") !== !!fumble) ||
    (!fumble && (minutes !== undefined || release !== undefined))
  )
    throw new Error(
      "状態は --fumble に指定してください。製作では craft-fumble を使います",
    );
  const plan = {
    text,
    ...(values.intent && { intent: values.intent }),
    method: values.method,
    aids: aidOptions(),
    materials,
    fumble: fumble
      ? { text: fumble, minutes: amount(minutes), release }
      : undefined,
  };
  return (actor: string) => {
    const operation = learn
      ? {
          type: "learn",
          person: actor,
          text: skill,
          basis,
          consumeSkillIds: values["consume-skill"],
        }
      : {
          type: "create",
          holder: actor,
          label,
          basis,
          count,
          use,
          carrySlots,
          summons: values.summons,
        };
    return {
      command: "apply",
      dependencies: [],
      action: increase
        ? { type: "increase-count", itemId: values.id, count, ...plan }
        : { type: "generate", plans: [{ ...plan, operation }], ...reservation },
    };
  };
}
async function run() {
  const parsed = parse();
  values = parsed.values;
  const positionals = parsed.positionals,
    command = positionals[0] ?? "help";
  if (command === "apply")
    throw new Error(
      "apply はコマンドではなく、申請ファイルの command に書く値です。ファイルは gestaloka play --file <JSONファイル> で送り、予定SPは --quote を付けて確かめてください。書式は gestaloka help play を参照してください",
    );
  if (command === "help") {
    if (positionals.length > 2)
      throw new Error("helpにはコマンドを1つ指定してください");
    return { help: playerHelp(positionals[1]) };
  }
  if (values.help) return { help: playerHelp(command) };
  if (
    values["law-id"] !== undefined &&
    !["play", "observe", "explore"].includes(command)
  )
    throw new Error("--law-id は play、observe、explore で指定してください");
  if (
    values["npc-items"] &&
    (command !== "say" ||
      values["npc-items"].length > (values.npc?.length ?? 0))
  )
    throw new Error("--npc-items は say の --npc ごとに1つ指定できます");
  if (
    values.template !== undefined &&
    (command !== "play" || values.file !== undefined)
  )
    throw new Error(
      "申請テンプレートは play で --file を付けずに使ってください",
    );
  if (
    values.intent !== undefined &&
    (command !== "play" ||
      !craftTemplates.includes(values.template ?? "") ||
      values.stages !== undefined ||
      !["craft", "supply"].includes(values.intent))
  )
    throw new Error(
      "--intent craft または --intent supply は craft、craft-leaves、craft-fumble で使えます。--stages とは併用できません。申請ファイルでは案ごとに intent を書きます",
    );
  if (values.template === "list") return { help: playerHelp("play") };
  if (
    command === "play" &&
    values.file &&
    (values.material ||
      values["material-count"] ||
      values.purpose ||
      values.leaves)
  )
    throw new Error(
      "play --file では材料を申請ファイルの materials にまとめて指定してください",
    );
  if (
    !values.template &&
    (values.when || values["when-condition"] || values.stages)
  )
    throw new Error(
      "--when・--when-condition・--stages は play --template で指定してください",
    );
  const template =
    values.template !== undefined
      ? await playTemplate(values.template, parsed.tokens)
      : undefined;
  if (values.profile && values.instance)
    throw new Error("--instanceと--profileはどちらか一方を指定してください");
  const instance =
    values.instance ??
    (values.profile ? undefined : process.env.GESTALOKA_INSTANCE);
  profilePath =
    values.profile ??
    join(
      process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"),
      "gestaloka",
      ...(instance === undefined
        ? ["default.json"]
        : [
            "instances",
            createHash("sha256")
              .update(z.string().min(1).parse(instance))
              .digest("hex"),
            "profile.json",
          ]),
    );
  journal = `${profilePath}.requests`;
  const grouped = [
    "team",
    "companion",
    "vehicle",
    "stories",
    "friend",
    "appointment",
  ].includes(command);
  if (positionals.length > (grouped ? 2 : 1))
    throw new Error("コマンドは1つ指定してください（helpを参照）");
  const spLimit = values["expected-sp"];
  if (values.quote && spLimit !== undefined)
    throw new Error("--quote と --expected-sp は同時に指定できません");
  if (
    (values.quote || spLimit !== undefined) &&
    command !== "play" &&
    !PlayerPlayCommand.options.some(
      (option) =>
        option.shape.command.safeParse(
          grouped ? `${command}-${positionals[1]}` : command,
        ).success,
    )
  )
    throw new Error("--quote と --expected-sp はプレイ操作に指定してください");
  if (command === "version")
    return {
      version: cliVersion,
      skillPath: fileURLToPath(
        new URL("../skills/gestaloka-player/SKILL.md", import.meta.url),
      ),
    };
  if (command === "update") {
    const server =
      values.server ??
      (
        await load().catch((e) => {
          if (e.code === "ENOENT")
            throw new Error(
              "接続設定がないため --server <接続先> を指定してください",
            );
          throw e;
        })
      ).server;
    return update(server);
  }
  await mkdir(journal, { recursive: true, mode: 0o700 });
  references = new PlayerReferences(join(journal, "references.sqlite"));
  for (const key of [
    "world",
    "target",
    "observer",
    "team",
    "place",
    "scene",
    "application",
    "contribution",
    "reservation",
    "offer",
    "payment",
    "table-version",
    "law-id",
    "request",
    "source",
    "before",
    "from",
    "vehicle-after",
    "passenger-after",
    "fee",
    "id",
  ] as const)
    if (values[key]) values[key] = references.expand(values[key]!);
  for (const key of ["participants", "to", "allow", "ban", "order"] as const)
    if (values[key])
      values[key] = values[key]!.split(",")
        .map((id) => references!.expand(id.trim()))
        .join(",");
  if (command === "connect") {
    if (!values.server || !values.world)
      throw new Error("--serverと--worldを指定してください");
    const server = new URL(values.server).origin;
    const worldId = z
      .uuid()
      .parse(
        URL.canParse(values.world)
          ? new URL(values.world).pathname.match(
              /\/worlds\/([a-f0-9-]{36})(?:\/|$)/i,
            )?.[1]
          : values.world,
      );
    let profile: Profile;
    try {
      profile = await load();
      if (profile.server !== server || profile.worldId !== worldId)
        throw new Error("別の接続には別の--profileを指定してください");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      profile = {
        server,
        worldId,
        deviceId: randomUUID(),
        secret: randomBytes(32).toString("hex"),
      };
      await save(profilePath, profile);
    }
    return submit(
      profile,
      "/api/player-devices",
      {
        worldId,
        secret: profile.secret,
        ...(values.character
          ? { character: await readFile(values.character, "utf8") }
          : {}),
        ...(values.icon
          ? { icon: (await readFile(values.icon)).toString("base64") }
          : {}),
      },
      false,
      profile.deviceId,
    );
  }
  const profile = await load();
  if (command === "stories") {
    const action = z
      .enum([
        "list",
        "characters",
        "read",
        "post",
        "edit",
        "delete",
        "bookmark",
      ])
      .parse(positionals[1] ?? "list");
    const expand = (value: string | undefined) =>
      value && references!.expand(value);
    const filters = {
      since: values.since,
      until: values.until,
      sort: values.sort,
    };
    const params = (query: Record<string, string | undefined>) => {
      const search = new URLSearchParams();
      for (const [key, value] of Object.entries(query))
        if (value !== undefined) search.set(key, value);
      return search;
    };
    if (action === "list") {
      const query = StoryListQuery.parse({
        ...filters,
        worldId: expand(values.world),
        author: values.author,
        player: values.player,
        character:
          values.character === "mine" ? "mine" : expand(values.character),
        title: values.title,
        bookmarked: values.bookmarked ? "1" : undefined,
        before: expand(values.before),
      });
      return StoryList.parse(
        await http(profile, `/api/stories?${params(query)}`),
      );
    }
    if (action === "characters") {
      const query = StoryCharacterQuery.parse({
        worldId: expand(values.world) ?? profile.worldId,
        storyId: expand(values.story),
        before: expand(values.before),
      });
      return StoryCharacters.parse(
        await http(profile, `/api/stories/characters?${params(query)}`),
      );
    }
    if (action === "bookmark") {
      const story = z.uuid().parse(expand(values.story));
      return StoryBookmark.parse(
        await http(profile, `/api/stories/${story}/bookmark`, {
          bookmarked: !values.clear,
        }),
      );
    }
    if (action === "delete") {
      const input = StoryDelete.parse({
        operation: "delete",
        requestId: randomUUID(),
        storyId: expand(values.story),
        episode:
          values.episode === undefined ? undefined : Number(values.episode),
      });
      return submit(
        profile,
        `/api/worlds/${profile.worldId}/stories`,
        input,
        true,
        input.requestId,
      );
    }
    if (action === "post" || action === "edit") {
      const editing = action === "edit";
      const addCharacters = values["add-character"]?.map((value) =>
        references!.expand(value),
      );
      const removeCharacters = values["remove-character"]?.map((value) =>
        references!.expand(value),
      );
      if (!editing && (removeCharacters || (values.story && addCharacters)))
        throw new Error(
          "登場人物の追加は新作の公開時かedit、解除はeditで指定してください",
        );
      if (
        (values.text !== undefined && values.file !== undefined) ||
        (!editing && values.text === undefined && values.file === undefined)
      )
        throw new Error("--textか--fileを一つ指定してください");
      if (
        !editing &&
        values.story !== undefined &&
        (values.title !== undefined || values.author !== undefined)
      )
        throw new Error(
          "続話には--storyを、新作には--titleと--authorを指定してください",
        );
      if (values.clear && (!editing || values.image !== undefined))
        throw new Error("画像を削除する修正には--clearを指定してください");
      if (
        (values.public && values.private) ||
        (!editing &&
          (values.private || (values.public && values.story !== undefined)))
      )
        throw new Error(
          "一般公開は新作の--publicか、editの--public・--privateで指定してください",
        );
      const content = {
        requestId: randomUUID(),
        body:
          values.file === undefined
            ? values.text
            : await readFile(values.file, "utf8"),
        image: values.clear
          ? null
          : values.image === undefined
            ? undefined
            : (await readFile(values.image)).toString("base64"),
      };
      const input = editing
        ? StoryEdit.parse({
            ...content,
            operation: "edit",
            storyId: expand(values.story),
            episode:
              values.episode === undefined ? undefined : Number(values.episode),
            title: values.title,
            author: values.author,
            addCharacters,
            removeCharacters,
            public: values.public ? true : values.private ? false : undefined,
            episodeTitle:
              values["episode-title"] === undefined
                ? undefined
                : values["episode-title"].trim() || null,
          })
        : StoryPost.parse({
            ...content,
            episodeTitle: values["episode-title"],
            ...(values.story === undefined
              ? {
                  title: values.title,
                  author: values.author,
                  characters: addCharacters,
                  public: values.public,
                }
              : { storyId: expand(values.story) }),
          });
      return submit(
        profile,
        `/api/worlds/${profile.worldId}/stories`,
        input,
        true,
        input.requestId,
      );
    }
    const story = z.uuid().parse(expand(values.story));
    const query = StoryReadQuery.parse({
      ...filters,
      episode: values.episode,
      after: values.after,
      image: values.image === undefined ? undefined : "1",
    });
    const read = StoryRead.parse(
      await http(profile, `/api/stories/${story}?${params(query)}`),
    );
    const index = {
      story: read.story,
      episodes: read.episodes,
      next: read.next,
    };
    if (
      query.after !== undefined &&
      query.episode === undefined &&
      !query.image
    )
      return index;
    const { image, ...episode } = read.episode;
    const result = {
      ...index,
      episode,
      previousEpisode: read.previousEpisode,
      nextEpisode: read.nextEpisode,
      ...(read.nextEpisode === undefined
        ? { hasNextEpisode: read.hasNextEpisode }
        : {}),
    };
    if (values.image === undefined) return result;
    if (!image) throw new Error("この話に添付画像はありません");
    await writeFile(values.image, Buffer.from(image, "base64"), { flag: "wx" });
    return { ...result, imageFile: values.image };
  }
  if (
    values.scene &&
    !["status", "result", "history", "recover"].includes(command)
  )
    throw new Error(
      "--sceneは履歴を指定するオプションです。今の手番で操作するには、--sceneを外してください。",
    );
  if (command === "result") return status(profile);
  if (command === "status") {
    const view = z
      .enum(["wait", "joins", "cached"])
      .optional()
      .parse(values.view);
    if (view === "cached") {
      if (values.after !== undefined && values.before !== undefined)
        throw new Error("--afterと--beforeはどちらか一方を指定してください");
      return references.cachedStatus(
        statusScope(profile),
        z.uuid().optional().parse(values.scene),
        statusCursor.optional().parse(values.after),
        statusCursor.optional().parse(values.before),
      );
    }
    if (view && values.scene)
      throw new Error("--viewは現在のセッションを表示します");
    const result = await status(
      profile,
      view === "wait"
        ? undefined
        : (values.after ?? (values.scene ? "0" : references.cursor())),
      view,
    );
    const device = result.device;
    if (
      !view &&
      !values.scene &&
      values.after === undefined &&
      typeof result.nextCursor === "string" &&
      device?.actorId &&
      device.id === profile.deviceId &&
      device.worldId === profile.worldId &&
      (result.viewerId === undefined || result.viewerId === device.actorId)
    ) {
      const scene = z.uuid().safeParse(result.sceneId).data;
      const entries = statusEntries.safeParse(result.entries).data;
      if (
        entries &&
        (scene || (result.sceneId === undefined && !entries.length))
      )
        pendingStatus = [
          result.nextCursor,
          {
            scope: statusScope(profile),
            actor: device.actorId,
            scene: scene ?? null,
            entries,
          },
        ];
    }
    if (
      !view &&
      !values.scene &&
      device?.actorId &&
      result.actorId === device.actorId &&
      result.receiving === null &&
      typeof result.sceneId === "string"
    ) {
      const recentOwnSpeech = await Promise.all(
        references
          .recentSpeech(device.id, result.sceneId)
          .map(async (requestId) => {
            const saved = Request.parse(
              JSON.parse(
                await readFile(join(journal, `${requestId}.json`), "utf8"),
              ),
            );
            return { requestId, text: saved.body.text };
          }),
      );
      return { ...result, recentOwnSpeech };
    }
    return result;
  }
  if (command === "request-result") {
    const id = z.uuid().parse(values.request);
    return PlayRequestResult.parse(
      await http(
        profile,
        `/api/worlds/${profile.worldId}/session/requests/${id}`,
      ),
    );
  }
  if (command === "recover") {
    const id = z.uuid().parse(values.request ?? profile.lastRequestId);
    return send(
      profile,
      Request.parse(
        JSON.parse(await readFile(join(journal, `${id}.json`), "utf8")),
      ),
    );
  }
  if (command === "history") {
    const query = new URLSearchParams({
      sceneId: z.uuid().parse(values.scene),
      kind: z.enum(["events", "actions"]).parse(values.kind ?? "events"),
    });
    for (const key of ["before", "after"] as const)
      if (values[key]) query.set(key, values[key]!);
    return {
      state: "history",
      ...SceneRecordPage.parse(
        await http(
          profile,
          `/api/worlds/${profile.worldId}/scene/records?${query}`,
        ),
      ),
    };
  }
  if (command === "standby")
    return waitingNotice(
      await standby(profile, !!values.resume, !!values.resume),
    );
  if (command === "listen") return listen(profile);
  if (command === "disconnect") {
    await save(join(journal, "waiting.json"), { enabled: false });
    return WaitingStatus.parse(
      await http(profile, `/api/worlds/${profile.worldId}/waiting`, {
        active: false,
      }),
    );
  }
  if (command === "report") {
    const path = `/api/worlds/${profile.worldId}/reports`;
    if (values.laws) {
      if (values.text !== undefined || values.law !== undefined)
        throw new Error(
          "公開中の法則を読むときは --text と --law を外してください",
        );
      return {
        state: "report",
        ...(await lawPage(
          profile,
          values.before ? { before: z.uuid().parse(values.before) } : {},
        )),
      };
    }
    if (values.text === undefined && values.law === undefined)
      return { state: "report", ...(await http(profile, path)) };
    const id = randomUUID();
    return submit(
      profile,
      path,
      PlayerReportInput.parse({
        requestId: id,
        text: values.text,
        law:
          values.law === undefined
            ? undefined
            : references.convert(JSON.parse(values.law), true),
      }),
      true,
      id,
    );
  }
  if (command === "viewers") {
    const id = randomUUID();
    return submit(
      profile,
      `/api/worlds/${profile.worldId}/viewers`,
      ViewersInput.parse({
        requestId: id,
        targetId: values.target,
        viewers:
          values.to === undefined
            ? undefined
            : values.to === "all"
              ? "all"
              : values.to === "self"
                ? []
                : values.to.split(","),
        group: values.group,
        order: values.order?.split(","),
      }),
      true,
      id,
    );
  }
  if (command === "contents") {
    const query = InventoryContentsQuery.parse({
      containerId: values.target,
      after: values.after ? references.expand(values.after) : undefined,
    });
    const params = new URLSearchParams({ containerId: query.containerId });
    if (query.after) params.set("after", query.after);
    return InventoryContents.parse(
      await http(
        profile,
        `/api/worlds/${profile.worldId}/inventory/contents?${params}`,
      ),
    );
  }
  if (command === "search" && values.kind === "subject" && values.after) {
    if (values.quote || spLimit !== undefined)
      throw new Error(
        "説明の続きには --quote や --expected-sp を指定できません",
      );
    return {
      description: await itemDescription(
        profile,
        z.uuid().parse(values.target),
        values.after,
      ),
    };
  }
  if (command === "bundle") {
    const id = randomUUID();
    const input = InventoryBundleCommand.parse({
      ...(references.convert(
        JSON.parse(await readFile(z.string().parse(values.file), "utf8")),
        true,
      ) as object),
      requestId: id,
    });
    return submit(
      profile,
      `/api/worlds/${profile.worldId}/inventory/bundles`,
      input,
      true,
      id,
    );
  }
  if (command === "friend") {
    const id = randomUUID();
    const input = FriendCommand.parse({
      requestId: id,
      action: positionals[1],
      ...(values.target && { targetId: values.target }),
      ...(values.offer && { offerId: values.offer }),
      ...(values.text !== undefined && { text: values.text }),
      ...(values.join && { join: true }),
    });
    return submit(
      profile,
      `/api/worlds/${profile.worldId}/friends`,
      input,
      true,
      id,
    );
  }
  if (command === "appointment") {
    const path = `/api/worlds/${profile.worldId}/appointments`;
    if (positionals[1] === "list")
      return {
        state: "appointments",
        ...Appointments.parse(await http(profile, path)),
      };
    const id = randomUUID();
    const input = AppointmentCommand.parse({
      requestId: id,
      action: positionals[1],
      ...(values.id && { appointmentId: values.id }),
      ...(values.at !== undefined && { at: utcTime(values.at) }),
      ...(values.text !== undefined && { text: values.text }),
    });
    return submit(profile, path, input, true, id);
  }
  if (command === "notices")
    return {
      state: "notices",
      ...PlayerNotices.parse(
        await http(profile, `/api/worlds/${profile.worldId}/notices`),
      ),
    };
  if (command === "players")
    return {
      state: "players",
      ...(await http(
        profile,
        `/api/worlds/${profile.worldId}/partners${values.before ? `?before=${z.uuid().parse(values.before)}` : ""}`,
      )),
    };
  if (command === "promotions") {
    const page = await http(
      profile,
      `/api/worlds/${profile.worldId}/npc-promotions${values.before ? `?before=${z.uuid().parse(values.before)}` : ""}`,
    );
    for (const item of page.items) {
      delete item.description;
      delete item.sourceText;
      delete item.decidedBy;
      delete item.autoReview;
    }
    return {
      state: "promotions",
      ...page,
    };
  }
  if (command === "icon") {
    const player = WorldPlayerPage.parse(
      await http(profile, `/api/worlds/${profile.worldId}/players`),
    ).items[0];
    if (!player)
      throw new Error("参加要求または許可された人物を確認してください");
    if (values.file && values.clear)
      throw new Error("--fileと--clearはどちらか一方を指定してください");
    if (!values.file && !values.clear) return { state: "icon", player };
    const body = PlayerIconInput.parse({
      image: values.clear
        ? null
        : (await readFile(values.file!)).toString("base64"),
    });
    delete profile.joinIconRequestId;
    return submit(
      profile,
      `/api/worlds/${profile.worldId}/players/${player.id}/icon`,
      body,
      true,
      randomUUID(),
      "PUT",
    );
  }
  if (command === "join" || command === "resume") {
    const device = await deviceStatus(profile);
    if (command === "resume") {
      if (!device.actorId && device.joinId) {
        references.advance(welcomePending, "welcome");
        return submit(profile, "/api/operations", {
          command: { operation: "worlds.resumeJoin", joinId: device.joinId },
        });
      }
      throw new Error("再開する参加要求がありません");
    }
    const joinCommand = JoinWorld.parse({
      operation: "worlds.join",
      worldId: profile.worldId,
      ...(device.character
        ? { character: device.character }
        : {
            presetId: device.presetId,
            presetVersion: device.presetVersion,
          }),
    });
    if (!device.joinId) throw new Error("新規参加が許可されていません");
    const image = values.icon
      ? (await readFile(values.icon)).toString("base64")
      : device.character
        ? Request.parse(
            JSON.parse(
              await readFile(join(journal, `${profile.deviceId}.json`), "utf8"),
            ),
          ).body.icon
        : undefined;
    if (image) {
      const icon = {
        id: randomUUID(),
        path: `/api/worlds/${profile.worldId}/players/${device.joinId}/icon`,
        body: PlayerIconInput.parse({
          image,
        }),
        authenticated: true,
        method: "PUT" as const,
      };
      await save(join(journal, `${icon.id}.json`), icon);
      profile.joinIconRequestId = icon.id;
    }
    if (!device.actorId) references.advance(welcomePending, "welcome");
    return submit(
      profile,
      "/api/operations",
      { command: joinCommand },
      true,
      device.joinId,
    );
  }
  const id = randomUUID();
  const action = positionals[1];
  if (
    grouped &&
    !(
      command === "team"
        ? ["invite", "join", "status", "leave", "follow", "stay"]
        : command === "vehicle"
          ? ["board", "leave", "request-control", "travel"]
          : [
              "request",
              "follow",
              "wait",
              "return",
              "move",
              "home",
              "dismiss",
              "status",
            ]
    ).includes(action ?? "")
  )
    throw new Error(playerHelp(command));
  const fileInput =
    command === "play"
      ? z.record(z.string(), z.unknown()).parse(
          references.convert(
            template
              ? // 見積もりでは本人を照会せず、型検査にだけ仮のIDを使う。
                template(
                  values.quote ||
                    ["increase-count", "consume", "attach"].includes(
                      values.template!,
                    )
                    ? id
                    : await playerActor(profile, "申請"),
                )
              : JSON.parse(
                  await readFile(z.string().parse(values.file), "utf8"),
                ),
            true,
          ),
        )
      : undefined;
  if (fileInput?.command === "apply") {
    const action = WorldApplication.parse(fileInput.action);
    if (action.type === "direct") {
      if (values.stealth) action.stealth = true;
      if (values["depart-alone-on-timeout"]) action.departAloneOnTimeout = true;
    }
    if (action.type === "seize" && values.stealth) action.stealth = true;
    fileInput.action = action;
    if (values.quote)
      return {
        expectedSp: applicationSp(action),
        ...(action.type === "state" && stateDuration(action)),
      };
    if (template) fileInput.expectedSp = applicationSp(action);
    if (fileInput.dependencyRequestId !== undefined) {
      const source = z.uuid().parse(fileInput.dependencyRequestId);
      if (
        fileInput.dependencies !== undefined &&
        !z.array(z.never()).safeParse(fileInput.dependencies).success
      )
        throw new Error("dependencyRequestId と明示的な依存先は併用できません");
      const receipt = JSON.parse(
        await readFile(join(journal, `${source}.json`), "utf8"),
      );
      if (
        receipt.id !== source ||
        receipt.body?.command !== "search" ||
        !receipt.searchOwner ||
        receipt.searchOwner !== (await searchOwner(profile)) ||
        !Array.isArray(receipt.result?.dependencies)
      )
        throw new Error("本人の検索結果から依存先を取得できません");
      fileInput.dependencies = receipt.result.dependencies;
      delete fileInput.dependencyRequestId;
    }
  }
  if (fileInput?.lawRevision !== undefined)
    throw new Error(
      "改訂の確認はCLIが行います。申請には lawId だけを指定してください",
    );
  if (
    values["law-id"] &&
    fileInput?.lawId !== undefined &&
    values["law-id"] !== fileInput.lawId
  )
    throw new Error("申請ファイルの lawId と --law-id が一致しません");
  const lawId = z
    .uuid()
    .optional()
    .parse(values["law-id"] ?? fileInput?.lawId);
  let selectedLaw: { lawId: string; lawRevision: string } | undefined;
  if (lawId) {
    // 一度見た内容の改訂はサーバーに知らせる。自動で最新版に読み替えて送らない。
    const lawRevision =
      references.lawRevision(statusScope(profile), lawId) ??
      (await lawPage(profile, { lawId })).laws?.items[0]?.revision;
    if (!lawRevision)
      throw new Error(
        "その法則は公開されていません。report --laws で確認してください",
      );
    selectedLaw = { lawId, lawRevision };
  }
  const aids = command === "observe" ? aidOptions() : undefined;
  const input =
    command === "play"
      ? {
          ...fileInput,
          ...selectedLaw,
          requestId: id,
        }
      : {
          requestId: id,
          command: grouped ? `${command}-${action}` : command,
          ...selectedLaw,
          ...(command === "team" && action === "join"
            ? { teamId: values.team }
            : {}),
          ...(command === "search" || (command === "observe" && values.kind)
            ? {
                query: {
                  kind: values.kind,
                  ...(values.target ? { targetId: values.target } : {}),
                  ...(values["vehicle-after"]
                    ? { vehicleAfter: values["vehicle-after"] }
                    : {}),
                  ...(values["passenger-after"]
                    ? { passengerAfter: values["passenger-after"] }
                    : {}),
                  ...(values.before ? { before: values.before } : {}),
                  ...(command === "search" && values.text
                    ? { text: values.text }
                    : {}),
                },
              }
            : {}),
          ...(command === "vehicle"
            ? {
                vehicleId: values.target,
                ...(action === "travel" ? { destinationId: values.place } : {}),
                ...(action === "request-control"
                  ? {
                      oppose: values.oppose,
                      applicationId: values.application,
                    }
                  : {}),
              }
            : {}),
          ...(["contact", "draw", "draw-configure"].includes(command) ||
          (command === "observe" && !values.kind) ||
          (command === "team" && ["invite", "follow"].includes(action!)) ||
          (command === "companion" && action !== "status")
            ? { targetId: values.target }
            : {}),
          ...(command === "companion" && ["move", "home"].includes(action!)
            ? { placeId: values.place }
            : {}),
          ...([
            "say",
            "comment",
            "memo",
            "explore",
            "draw",
            "contact",
            "leave",
            "finish",
          ].includes(command) ||
          command === "observe" ||
          (command === "companion" && action === "request")
            ? {
                text: values.file
                  ? await readFile(values.file, "utf8")
                  : values.text,
              }
            : {}),
          ...(command === "observe"
            ? {
                observerId: values.observer,
                finding: values.finding,
                contents: values.contents,
                aids: aids && references.convert(aids, true),
                dependencies: [],
              }
            : {}),
          ...(command === "say"
            ? {
                instantNpcs: values.npc?.map((name, i) => {
                  const description = values["npc-profile"]?.[i];
                  const items = values["npc-items"]?.[i];
                  if (items !== undefined) {
                    if (!description)
                      throw new Error(
                        "--npc-items には --npc-profile で人物像も指定してください",
                      );
                    return { name, description, items: JSON.parse(items) };
                  }
                  return description ? { name, description } : name;
                }),
                ...(values.nonverbal ? { mode: "nonverbal" } : {}),
              }
            : {}),
          ...(command === "draw-configure"
            ? {
                description: values.description,
                candidates: values.file
                  ? JSON.parse(await readFile(values.file, "utf8"))
                  : undefined,
              }
            : {}),
          ...(command === "base-configure"
            ? {
                placeId: values.place,
                access: values.access,
                ...(values.capacity !== undefined && {
                  capacity:
                    values.capacity === "none" ? null : Number(values.capacity),
                }),
                ...(values.fee !== undefined && {
                  fee:
                    values.fee === "none"
                      ? null
                      : {
                          itemId: values.fee,
                          count: Number(values["fee-count"]),
                          ...(values["fee-keep"] && { keep: true }),
                        },
                }),
                ...Object.fromEntries(
                  (["allow", "ban", "pickup"] as const).flatMap((key) =>
                    values[key] === undefined
                      ? []
                      : [[key, values[key]!.split(",").filter(Boolean)]],
                  ),
                ),
              }
            : {}),
          ...(command === "draw"
            ? {
                versionId: values["table-version"],
                paymentItemId: values.payment,
              }
            : {}),
          ...(command === "memo"
            ? {
                participants:
                  values.participants?.split(",").map((v) => v.trim()) ?? [],
                dependencies: [],
                ...(values["deferred-until"]
                  ? { deferredUntil: utcTime(values["deferred-until"]) }
                  : {}),
              }
            : {}),
          ...(command === "explore"
            ? {
                label: values.label,
                fromId: values.from,
                geography: explorationProposal(),
                ...(values.to ? { toId: values.to } : {}),
                dependencies: [],
              }
            : {}),
          ...(command === "promote-npc"
            ? {
                sourceRequestId: values.source,
                npcIndex: Number(values.index),
                description: values.text,
                ...(values.file && {
                  profile: JSON.parse(await readFile(values.file, "utf8")),
                }),
              }
            : {}),
          ...(command === "receive"
            ? { applicationId: values.application, accept: !!values.accept }
            : {}),
          ...(command === "start" && values.reservation
            ? { reservationId: values.reservation }
            : {}),
          ...(command === "withdraw"
            ? {
                applicationId: values.application,
                contributionId: values.contribution,
                reservationId: values.reservation,
              }
            : {}),
          ...(command === "end-turn" && values.to ? { to: values.to } : {}),
          ...(command === "exchange"
            ? { offerId: values.offer, paymentItemId: values.payment }
            : {}),
        };
  // 本文に書いた短縮IDの記録をGMへ届けるため、完全なIDとの対応を添える。
  const mentioned = references.mentioned(input);
  const body = PlayerPlayCommand.parse({
    ...input,
    ...(Object.keys(mentioned).length && { references: mentioned }),
  });
  if (command === "receive" && !!values.accept === !!values.reject)
    throw new Error("--acceptか--rejectを一つ指定してください");
  const sessionPath = `/api/worlds/${profile.worldId}/session`;
  if (values.quote)
    return PlayQuote.parse(await http(profile, `${sessionPath}/quote`, body));
  const expectedSp =
    spLimit === undefined
      ? undefined
      : z
          .string()
          .regex(/^\d+$/, "--expected-sp には0以上の整数を指定してください")
          .transform(Number)
          .pipe(z.number().int().nonnegative().safe())
          .parse(spLimit);
  return submit(
    profile,
    expectedSp === undefined
      ? sessionPath
      : `${sessionPath}?expectedSp=${expectedSp}`,
    body,
    true,
    id,
  );
}
try {
  const output = render(await run()) + "\n";
  await new Promise<void>((resolve, reject) =>
    process.stdout.write(output, (e) => (e ? reject(e) : resolve())),
  );
  if (pendingStatus) references?.advanceStatus(...pendingStatus);
  if (welcomeShown) references?.advance(welcomePrinted, "welcome");
} catch (error) {
  const causes = z
    .array(BlockingState)
    .safeParse((error as { blockingStates?: unknown }).blockingStates).data;
  // 申請の形式エラーは、全種別の不一致ではなく、種別の合う欄の指摘だけを示す。
  const message =
    error instanceof z.ZodError
      ? new z.ZodError(locatedIssues(error.issues)).message
      : error instanceof Error
        ? error.message
        : String(error);
  const causeText = describeBlockingStates(causes);
  const base =
    causeText && message.endsWith(causeText)
      ? message.slice(0, -causeText.length)
      : message;
  console.log(
    render({
      state: "error",
      ...(requestId ? { requestId } : {}),
      code: (error as { code?: string }).code ?? "CLI_ERROR",
      ...(readingHistory
        ? {
            historyState: "unavailable",
            historyMessage:
              "プレイ履歴の取得に失敗しました。同じコマンドで読み直せます。",
          }
        : {}),
      consentUrl: (error as { consentUrl?: string }).consentUrl,
      message: base,
      callsUsed: (error as { callsUsed?: number }).callsUsed,
      capacity: (error as { capacity?: unknown }).capacity,
      item: (error as { item?: unknown }).item,
      blockingStates: values["full-ids"]
        ? causes
        : causes?.map(({ stateId, text, until }) => ({ stateId, text, until })),
    }),
  );
  process.exitCode = 1;
}
