import { randomUUID } from "node:crypto";
import { Billing } from "@gestaloka/server/billing";
import { BackupEngine, deploymentLock } from "./engine.mjs";
import { reviewStory } from "./story-review.mjs";
const input = JSON.parse(process.argv[2]),
  engine = new BackupEngine();
await engine.initialize();
try {
  let result;
  if (input.action === "recover") {
    const job = await engine.load(`jobs/${input.id}.json`, null);
    if (!job || job.operation !== "backups.create" || job.state !== "failed")
      throw new Error(
        "失敗した取得のみサービスを再開できます。復元の失敗は再復元してください。",
      );
    await engine.thaw(job);
    result = { id: job.id, services: "restarted" };
  } else if (input.action === "withdrawal-pending") {
    const authority = await engine.withdrawals.authority(
      engine.env.OPERATIONS_TOKEN_SECRET,
    );
    result = await engine.withdrawals.query("pending", [
      authority,
      input.after ?? null,
    ]);
  } else if (
    [
      "story-review",
      "withdrawal-review",
      "withdrawal-confirm",
      "billing-reconcile",
    ].includes(input.action)
  ) {
    const lock = await deploymentLock("/deploy.lock", 10);
    if (!lock) throw Error("DEPLOYMENT_BUSY");
    try {
      if (input.action === "story-review") {
        result = await reviewStory(engine, input);
      } else if (input.action === "billing-reconcile") {
        if (await engine.load("withdrawal-restore-pending.json", null))
          throw Error("WITHDRAWAL_RESTORE_PENDING");
        const { rows } = await engine.pool.query(
          "SELECT configuration FROM runtime_control WHERE singleton",
        );
        if (!rows[0]?.configuration.paused) throw Error("MAINTENANCE_REQUIRED");
        result = await new Billing(engine.pool, fetch, engine.env).reconcile();
      } else
        result =
          input.action === "withdrawal-review"
            ? await engine.withdrawals.review(input)
            : await engine.withdrawals.accept(input);
    } finally {
      await lock.close();
    }
  } else if (input.operation === "backups.read") result = await engine.read();
  else if (input.operation === "backups.job")
    result = await engine.job(input.id);
  else if (input.operation === "backups.list")
    result = await engine.snapshots(input.before);
  else if (input.operation === "backups.jobs")
    result = await engine.jobs(input.before);
  else {
    const id = input.requestId ?? randomUUID(),
      operation = { ...input };
    delete operation.requestId;
    await engine.prepare({ id, actor: null, input: operation }, true);
    await engine.activate(id);
    result = { id };
  }
  console.log(JSON.stringify(result));
} finally {
  await engine.pool.end();
}
