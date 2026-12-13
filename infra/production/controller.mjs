import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { BackupEngine, deploymentLock } from "./engine.mjs";

const engine = new BackupEngine();
await engine.initialize(true);
const expected = Buffer.from(`Bearer ${engine.env.CONTROL_TOKEN}`);
const server = createServer(async (request, response) => {
  try {
    const actual = Buffer.from(request.headers.authorization ?? "");
    if (
      request.method !== "POST" ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      response.writeHead(403).end();
      return;
    }
    let body = "";
    for await (const chunk of request) {
      body += chunk;
      if (body.length > 65536) throw new Error("TOO_LARGE");
    }
    const input = JSON.parse(body);
    let output;
    switch (request.url) {
      case "/withdraw": {
        // Wait out periodic maintenance; the API gives up after 10 seconds.
        const lock = await deploymentLock(
          "/deploy.lock",
          8,
          !!engine.snapshotRoot,
        );
        if (!lock) throw new Error("DEPLOYMENT_BUSY");
        try {
          output = await engine.withdrawals.accept(input);
          engine.nextWithdrawal = 0;
        } finally {
          await lock.close();
        }
        break;
      }
      case "/withdrawal-status":
        output = await engine.withdrawals.status(input.receipt);
        break;
      case "/read":
        output = await engine.read();
        break;
      case "/list":
        output = await engine.snapshots(input.before);
        break;
      case "/job":
        output = await engine.job(input.id);
        break;
      case "/jobs":
        output = await engine.jobs(input.before);
        break;
      case "/prepare":
        output = await engine.prepare(input);
        break;
      case "/activate":
        await engine.activate(input.id);
        output = { id: input.id };
        break;
      default:
        response.writeHead(404).end();
        return;
    }
    response
      .writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify(output));
  } catch (error) {
    response.writeHead(409, { "content-type": "application/json" }).end(
      JSON.stringify({
        error:
          request.url === "/withdraw" && error.message === "LAST_ADMIN"
            ? "LAST_ADMIN"
            : "BACKUP_OPERATION_FAILED",
      }),
    );
  }
});
server.listen(3100, "0.0.0.0");
setInterval(() => {
  void engine
    .tick()
    .catch(() => console.error("Backup controller is waiting for storage"));
}, 2000);
console.log("Backup controller ready");
