import { createServer, type Socket } from "node:net";
import { once } from "node:events";
import { unlink } from "node:fs/promises";
import type { BotPlay } from "@gestaloka/server/play";
import { workerSocket } from "./deployment.js";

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
  let active: Promise<void> | undefined;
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
          .catch(console.error);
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
      active,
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
      .catch(console.error)
      .finally(() => {
        expiring = undefined;
      });
    active ??= play
      .tickNpcs(undefined, paused)
      .catch(console.error)
      .finally(() => {
        active = undefined;
      });
    arrivals ??= play
      .deliverReservations()
      .catch(console.error)
      .finally(() => {
        arrivals = undefined;
      });
    if (background && !backgroundWork)
      backgroundWork = Promise.resolve()
        .then(background)
        .catch(console.error)
        .finally(() => {
          backgroundWork = undefined;
        });
  }, 1000);
  timer.unref();
  return async () => {
    stopping = true;
    clearInterval(timer);
    server.close();
    await Promise.allSettled([active, expiring, arrivals, backgroundWork]);
    for (const socket of holds) socket.destroy();
  };
}
