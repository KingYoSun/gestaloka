import { createConnection } from "node:net";
import { join } from "node:path";

// No gateway tokens, DB credentials or Docker socket cross this boundary.
export function checkRecords(cfg, request) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(
      join(cfg.operationsDirectory, "record-check.sock"),
    );
    let data = "";
    socket.setEncoding("utf8");
    socket.setTimeout(20000, () =>
      socket.destroy(new Error("照合がタイムアウトしました")),
    );
    socket.on("connect", () => socket.write(JSON.stringify(request) + "\n"));
    socket.on("data", (chunk) => {
      data += chunk;
    });
    socket.on("error", reject);
    socket.on("end", () => {
      try {
        const result = JSON.parse(data);
        if (
          result.error ||
          result.reportId !== request.reportId ||
          result.caseId !== request.caseId ||
          (!request.reportId && result.actorId !== request.actorId) ||
          result.worldId !== request.worldId ||
          (request.version !== undefined && result.version !== request.version)
        )
          throw Error(result.error ?? "照合対象が一致しません");
        resolve(result);
      } catch (error) {
        reject(error);
      }
    });
  });
}
