import { createServer, type Socket } from "node:net";
import { once } from "node:events";
import { unlink } from "node:fs/promises";
import type { BotPlay } from "@gestaloka/server/play";
import { workerSocket } from "./deployment.js";
import { recordRuntimeError } from "../../../infra/production/monitor/runtime-log-client.mjs";

export const logWorkerFailure = (operation: string) => (error: unknown) => {
  recordRuntimeError(operation, "internal_error");
  console.error(error);
};

type QueueWorker = {
  stop: () => Promise<void>;
  start: () => Promise<unknown>;
  draining?: Promise<void> | undefined;
  starting?: Promise<unknown>;
};

// The deployer holds its connection until Compose finishes. Disconnecting before
// readiness cancels the drain without cancelling the outstanding model request.
export async function startPlayLoop(
  play: Pick<BotPlay, "deliverReservations" | "expire" | "tickNpcs">,
  path = workerSocket(process.pid),
  background?: () => Promise<void>,
  workers: QueueWorker[] = [],
) {
  const holds = new Set<Socket>();
  let stopping = false;
  const ticks = new Set<Promise<void>>();
  let expiring: Promise<void> | undefined;
  let arrivals: Promise<void> | undefined;
  let backgroundWork: Promise<void> | undefined;
  const paused = () => stopping || holds.size > 0;
  const server = createServer((socket) => {
    holds.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      holds.delete(socket);
      if (paused()) return;
      // Re-register each queue after its old handlers finish to preserve local concurrency.
      for (const worker of workers) {
        const draining = worker.draining;
        void draining
          ?.then(() => {
            if (paused() || worker.draining !== draining) return;
            worker.draining = undefined;
            worker.starting = worker.start();
            return worker.starting;
          })
          .catch(logWorkerFailure("resume_queue"));
      }
    });
    socket.resume();
    const draining = workers.map(
      (worker) =>
        (worker.draining ??= Promise.resolve(worker.starting).then(
          worker.stop,
        )),
    );
    void Promise.all([
      ...ticks,
      expiring,
      arrivals,
      backgroundWork,
      ...draining,
    ]).then(
      () => {
        if (!socket.destroyed) socket.write("ready\n");
      },
      () => socket.destroy(),
    );
  });
  if (process.platform !== "win32")
    await unlink(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  server.listen(path);
  await once(server, "listening");
  const timer = setInterval(() => {
    if (paused()) return;
    // 手番の上限時間はNPCの判断中にも過ぎるので、期限処理はNPCの手番の完了を待たない。
    expiring ??= play
      .expire()
      .catch(logWorkerFailure("expire"))
      .finally(() => {
        expiring = undefined;
      });
    // 1件の判断が長引いても、空いている枠は次の巡回で使う。
    const tick = play
      .tickNpcs(undefined, paused)
      .catch(logWorkerFailure("tick_npcs"))
      .finally(() => {
        ticks.delete(tick);
      });
    ticks.add(tick);
    arrivals ??= play
      .deliverReservations()
      .catch(logWorkerFailure("deliver_reservations"))
      .finally(() => {
        arrivals = undefined;
      });
    if (background && !backgroundWork)
      backgroundWork = Promise.resolve()
        .then(background)
        .catch(logWorkerFailure("background"))
        .finally(() => {
          backgroundWork = undefined;
        });
  }, 1000);
  timer.unref();
  return async () => {
    stopping = true;
    clearInterval(timer);
    server.close();
    await Promise.allSettled([...ticks, expiring, arrivals, backgroundWork]);
    for (const socket of holds) socket.destroy();
  };
}
