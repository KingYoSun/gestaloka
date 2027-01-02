import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { micromark } from "micromark";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import { ApiError, PlayerCliRelease } from "@gestaloka/contracts";
import { AccessError } from "@gestaloka/server/access";
import type { Operations } from "@gestaloka/server/operations";
import {
  legalContact,
  legalContactUrl,
  legalOperator,
} from "@gestaloka/server/legal";

const root = new URL("../../../artifacts/player-cli/", import.meta.url);
const referenceGuide = z.enum([
  "join.md",
  "from-v8.md",
  "first-turn.md",
  "player-guides.md",
  "setup.md",
  "runtimes.md",
  "standby-hook.md",
  "commands.md",
  "cli.md",
  "dice.md",
  "draw.md",
  "blueprints.md",
  "inventory.md",
  "sessions.md",
  "npcs.md",
  "vehicles.md",
  "health.md",
  "states.md",
  "needs.md",
  "stories.md",
  "troubleshooting.md",
]);
type BackupReader = Pick<Operations["backups"], "call">;
const operatorLine = /^<!-- 運営情報 -->.*$/m;
async function operatorNotice(backups?: BackupReader) {
  const literal = (text: string) =>
    text.replace(/[\\`*_{}[\]()<>#!|&~]/g, "\\$&");
  const contact = legalContactUrl
    ? `[${literal(legalContact)}](<${legalContactUrl.replace(/[<>\\\s]/g, encodeURIComponent)}>)`
    : literal(legalContact || "未設定");
  const origin = process.env.ORY_APP_URL?.replace(/\/$/, "") ?? "";
  const policy = z
    .object({
      configured: z.boolean(),
      configuration: z.object({ retentionDays: z.number().int().positive() }),
    })
    .safeParse(await backups?.call("read").catch(() => undefined));
  const days =
    policy.success && policy.data.configured
      ? policy.data.configuration.retentionDays
      : null;
  return [
    `運営者：${literal(legalOperator || "未設定")}。個人データの削除請求窓口：${contact}`,
    `登録前に[利用規約](${origin}/auth/terms)と[プライバシーポリシー](${origin}/auth/privacy)の全文を読めます。`,
    `[退会の申請](${origin}/auth/withdraw)はアカウントの持ち主が行います。` +
      (days !== null
        ? ` このサーバーのバックアップ保存期限は取得から${days}日以内です。退会者の削除対象データは、バックアップを含めて退会確定から最長${30 + days}日以内に消去します。`
        : policy.success
          ? " このサーバーにはバックアップの保存先が設定されていません。"
          : " バックアップの保持日数は現在取得できません。運営窓口にお問い合わせください。"),
  ].join("\n\n");
}
async function readGuide(name: string, backups?: BackupReader) {
  const source = await readFile(new URL(name, root), "utf8");
  if (name !== "join.md") return source;
  const notice = await operatorNotice(backups);
  return source.replace(operatorLine, () => notice);
}
const sendGuide = async (
  reply: FastifyReply,
  name: string,
  backups?: BackupReader,
) =>
  reply
    .type("text/markdown; charset=utf-8")
    .header("Cache-Control", "no-store")
    .header("Referrer-Policy", "no-referrer")
    .send(await readGuide(name, backups));
export async function playerCliRelease() {
  try {
    return PlayerCliRelease.parse(
      JSON.parse(await readFile(new URL("latest.json", root), "utf8")),
    );
  } catch {
    throw new AccessError(
      503,
      "PLAYER_CLI_UNAVAILABLE",
      "遊ぶための準備用ファイルをまだ公開していません",
    );
  }
}

export async function registerPlayerCliRelease(
  directory: string,
  release: z.infer<typeof PlayerCliRelease>,
  bytes: Buffer,
) {
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (hash !== release.sha256 || bytes.length !== release.sizeBytes)
    throw new Error(`CLI ${release.version} の配布物と公開情報が一致しません`);
  await mkdir(directory, { recursive: true });
  const receipt = join(
    directory,
    encodeURIComponent(release.version) + ".sha256",
  );
  const staged = join(directory, randomUUID() + ".tmp");
  await writeFile(staged, hash, { flag: "wx" });
  try {
    // Both API slots may start together. A complete receipt becomes visible once.
    await link(staged, receipt);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if ((await readFile(receipt, "utf8")) !== hash)
      throw new Error(
        `CLI ${release.version} は別の配布物で登録済みです。版番号を上げてください`,
        { cause: error },
      );
  } finally {
    await unlink(staged);
  }
}

async function publishedPackage(directory: string) {
  const release = await playerCliRelease();
  const bytes = await readFile(new URL(basename(release.downloadUrl), root));
  await registerPlayerCliRelease(directory, release, bytes);
  return { release, bytes };
}

export async function playerDistributionRoutes(
  instance: FastifyInstance,
  backups?: BackupReader,
) {
  const published = process.env.PLAYER_CLI_RELEASE_REGISTRY
    ? await publishedPackage(process.env.PLAYER_CLI_RELEASE_REGISTRY)
    : undefined;
  const latest = () => published?.release ?? playerCliRelease();
  const app = instance.withTypeProvider<ZodTypeProvider>();
  app.get(
    "/api/player-cli/",
    { schema: { hide: true } },
    async (_request, reply) =>
      reply.redirect(
        `${process.env.ORY_APP_URL?.replace(/\/$/, "") ?? ""}/docs/`,
        308,
      ),
  );
  // The docs site opens with the join guide; this server's operator fills it.
  app.get("/docs/", { schema: { hide: true } }, async (_request, reply) => {
    const [page, notice] = await Promise.all([
      readFile(new URL("../../docs/dist/index.html", import.meta.url), "utf8"),
      operatorNotice(backups),
    ]);
    return reply
      .type("text/html; charset=utf-8")
      .header("Cache-Control", "no-store")
      .header("Referrer-Policy", "no-referrer")
      .send(page.replace(operatorLine, () => micromark(notice)));
  });
  for (const file of [...referenceGuide.options, "SKILL.md"]) {
    for (const path of [basename(file, ".md"), file, `references/${file}`]) {
      app.get(
        `/api/player-cli/${path}`,
        { schema: { hide: true } },
        async (_request, reply) => sendGuide(reply, file, backups),
      );
    }
  }
  app.get(
    "/api/player-cli/docs/:version/:guide",
    {
      schema: {
        hide: true,
        params: z.object({
          version: z.string(),
          guide: referenceGuide,
        }),
      },
    },
    async (request, reply) => {
      const current = await latest();
      if (request.params.version !== current.version)
        return reply
          .header("Cache-Control", "no-store")
          .header("Referrer-Policy", "no-referrer")
          .redirect(
            `/api/player-cli/docs/${current.version}/${request.params.guide}${new URL(request.url, "http://localhost").search}`,
          );
      return sendGuide(reply, request.params.guide, backups);
    },
  );
  app.get(
    "/api/player-cli/latest",
    {
      schema: { response: { 200: PlayerCliRelease, 503: ApiError } },
    },
    async (_request, reply) => {
      reply.header("Cache-Control", "no-store");
      return latest();
    },
  );
  app.get<{ Params: { filename: string } }>(
    "/api/player-cli/download/:filename",
    {
      schema: { hide: true },
    },
    async (request, reply) => {
      const current = await latest();
      const filename = basename(current.downloadUrl);
      if (request.params.filename !== filename)
        throw new AccessError(
          404,
          "PLAYER_CLI_NOT_FOUND",
          "最新の案内から、もう一度準備してください",
        );
      return reply
        .type("application/gzip")
        .header("Content-Disposition", `attachment; filename="${filename}"`)
        .send(published?.bytes ?? (await readFile(new URL(filename, root))));
    },
  );
}
