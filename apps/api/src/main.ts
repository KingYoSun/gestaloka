import { connectDatabases } from "@gestaloka/server";
import { createApp } from "./app.js";
import { LlmClient } from "@gestaloka/server/llm";
import { WorldAgent } from "@gestaloka/server/agent";
import { WorldBuilder } from "@gestaloka/server/build";
import { WorldConstruction } from "@gestaloka/server/construction";
import { WorldAccess } from "@gestaloka/server/access";
import { OryIdentity } from "@gestaloka/server/identity";
import { Operations } from "@gestaloka/server/operations";
import { copyLegacyImages, images } from "@gestaloka/server/images";
import {
  beginRuntimeLog,
  recordRuntimeError,
  stopRuntimeLog,
} from "../../../infra/production/monitor/runtime-log-client.mjs";

beginRuntimeLog("api");
const databases = connectDatabases();
let app: Awaited<ReturnType<typeof createApp>> | undefined;
databases.queue.on("error", (error) => {
  recordRuntimeError("queue", "internal_error");
  console.error(error);
});
try {
  await databases.verify();
  const identity = process.env.ORY_KRATOS_PUBLIC_URL
    ? new OryIdentity(
        databases.postgres,
        process.env.ORY_KRATOS_PUBLIC_URL,
        fetch,
        process.env.ORY_KRATOS_INTERNAL_URL ??
          process.env.ORY_KRATOS_PUBLIC_URL,
      )
    : undefined;
  await identity?.setup();
  const operations =
    identity && process.env.OPERATIONS_TOKEN_SECRET
      ? new Operations(databases.postgres, process.env.OPERATIONS_TOKEN_SECRET)
      : undefined;
  await operations?.setup();
  let access: WorldAccess | undefined;
  if (operations) {
    // ADR-173: 画像の保存先の設定が無ければ起動しない。
    images();
    await databases.queue.start();
    const model = await LlmClient.create(databases.postgres);
    access = new WorldAccess(
      new WorldConstruction(
        new WorldBuilder(
          databases.postgres,
          databases.graph,
          databases.checkpointer,
          model,
        ),
        new WorldAgent(
          databases.postgres,
          databases.graph,
          databases.checkpointer,
          model,
        ),
        databases.queue,
      ),
    );
    await access.setup();
  }
  app = await createApp(
    access,
    identity,
    process.env.ORY_HYDRA_ADMIN_URL,
    operations,
    process.env.TRUST_PROXY === "1",
  );
  await app.listen({
    host: process.env.HOST ?? "127.0.0.1",
    port: Number(process.env.PORT ?? 3000),
  });
  console.log("API ready");
  if (access)
    void copyLegacyImages(databases.postgres).catch((error: unknown) => {
      recordRuntimeError("copy_legacy_images", "internal_error");
      console.error("旧版の画像の移行を中断しました", error);
    });
} catch (error) {
  await app?.close();
  await databases.queue.stop();
  await databases.close();
  throw error;
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void (async () => {
      await app?.close();
      await databases.queue.stop();
      await databases.close();
      await stopRuntimeLog();
    })();
  });
}
