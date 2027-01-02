import {
  RuntimeMonitor,
  InspectionWorker,
  indexJudgmentMaterials,
  summarizeCostHour,
  connectDatabases,
} from "@gestaloka/server";
import { LlmClient } from "@gestaloka/server/llm";
import { WorldBuilder } from "@gestaloka/server/build";
import { WorldAgent } from "@gestaloka/server/agent";
import { WorldConstruction } from "@gestaloka/server/construction";
import { BotPlay } from "@gestaloka/server/play";
import { WorldScenes } from "@gestaloka/server/scene";
import { WorldPlayers } from "@gestaloka/server/players";
import { logWorkerFailure, startPlayLoop } from "./play-loop.js";
import {
  beginRuntimeLog,
  stopRuntimeLog,
} from "../../../infra/production/monitor/runtime-log-client.mjs";

beginRuntimeLog("worker");
const databases = connectDatabases();
databases.queue.on("error", logWorkerFailure("queue"));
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
  stopPlay = await startPlayLoop(
    play,
    undefined,
    async () => {
      await Promise.all([
        play.npcWork.indexMemory().catch(logWorkerFailure("index_npc_memory")),
        construction.agent.store
          .backfillObservationReferences()
          .catch(logWorkerFailure("backfill_observation_references")),
        summarizeCostHour(databases.postgres).catch(
          logWorkerFailure("summarize_hourly_cost"),
        ),
        indexJudgmentMaterials(
          construction.agent.store,
          databases.postgres,
        ).catch(logWorkerFailure("index_judgment_materials")),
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
    ])
      .then(() => databases.close())
      .then(stopRuntimeLog);
  });
