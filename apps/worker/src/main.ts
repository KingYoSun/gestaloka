import {
  RuntimeMonitor,
  InspectionWorker,
  JudgmentExcerptWorker,
  connectDatabases,
} from "@gestaloka/server";
import { LlmClient } from "@gestaloka/server/llm";
import { WorldBuilder } from "@gestaloka/server/build";
import { WorldAgent } from "@gestaloka/server/agent";
import { WorldConstruction } from "@gestaloka/server/construction";
import { BotPlay } from "@gestaloka/server/play";
import { WorldScenes } from "@gestaloka/server/scene";
import { WorldPlayers } from "@gestaloka/server/players";
import { startPlayLoop } from "./play-loop.js";

const databases = connectDatabases();
databases.queue.on("error", (error) => console.error(error));
let monitor: RuntimeMonitor | undefined;
let stopPlay: (() => Promise<void>) | undefined;
try {
  await databases.verify();
  await databases.checkpointer.setup();
  await databases.queue.start();
  const model = await LlmClient.create(databases.postgres, {
    ...process.env,
    LLM_MAX_OUTPUT_TOKENS: process.env.LLM_MAX_OUTPUT_TOKENS ?? "65536",
  });
  const construction = new WorldConstruction(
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
  );
  await construction.setup();
  const scenes = new WorldScenes(construction);
  await scenes.setup();
  const play = new BotPlay(construction);
  await play.setup();
  const players = new WorldPlayers(construction);
  await players.setup();
  const inspection = new InspectionWorker(
    databases.postgres,
    databases.queue,
    process.env.OPERATIONS_TOKEN_SECRET!,
  );
  await inspection.setup();
  const workers = [construction, players, inspection].map((worker) => ({
    start: () => worker.work(),
    stop: () => databases.queue.offWork(worker.queueName, { wait: true }),
  }));
  await Promise.all(workers.map(({ start }) => start()));
  await RuntimeMonitor.setup(databases.postgres);
  monitor = new RuntimeMonitor(
    databases.postgres,
    databases.graph,
    process.env.OPERATIONS_TOKEN_SECRET!,
  );
  monitor.start();
  const excerpts = new JudgmentExcerptWorker(construction.agent.store, model);
  const operatorWebhook = process.env.NPC_OPERATOR_WEBHOOK_URL
    ? new URL(process.env.NPC_OPERATOR_WEBHOOK_URL)
    : undefined;
  const operatorToken = process.env.NPC_OPERATOR_WEBHOOK_TOKEN;
  if (
    operatorWebhook &&
    (operatorWebhook.protocol !== "https:" ||
      operatorWebhook.username ||
      operatorWebhook.password ||
      !operatorToken)
  )
    throw new Error("NPC運営通知のHTTPS送信先とトークンを設定してください");
  stopPlay = await startPlayLoop(
    play,
    undefined,
    async () => {
      await Promise.all([
        play.npcWork.indexMemory().catch(console.error),
        excerpts.tick().catch(console.error),
        operatorWebhook && operatorToken
          ? play.npcWork
              .notifyOperator(operatorWebhook, operatorToken)
              .catch(console.error)
          : undefined,
      ]);
    },
    workers,
  );
  console.log("World construction worker ready");
} catch (error) {
  await databases.queue.stop();
  await databases.close();
  throw error;
}
let shutdown: Promise<void> | undefined;
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    shutdown ??= Promise.all([
      stopPlay?.(),
      databases.queue.stop(),
      monitor?.stop(),
    ]).then(() => databases.close());
  });
