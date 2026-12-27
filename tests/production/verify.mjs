import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { join, resolve } from "node:path";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { Agent, get } from "node:https";
import { initializeDeployment } from "../../infra/production/config.mjs";
import { command } from "../../infra/production/engine.mjs";

const suffix = randomUUID().slice(0, 8),
  root = resolve(`.deployments/recovery-${suffix}`),
  deployments = [];
await mkdir(root, { recursive: true });
const runNode = async (service, code, ...args) =>
  command([
    "exec",
    service,
    "node",
    "--input-type=module",
    "-e",
    code,
    ...args,
  ]);
const rpc = async (name, action, body) =>
  JSON.parse(
    (
      await runNode(
        `${name}-controller-1`,
        "import {readFile} from 'node:fs/promises';import {parseEnv} from 'node:util';const [action,input]=process.argv.slice(1);const {CONTROL_TOKEN}=parseEnv(await readFile('/state/deployment.env','utf8'));const response=await fetch('http://127.0.0.1:3100/'+action,{method:'POST',headers:{authorization:'Bearer '+CONTROL_TOKEN,'content-type':'application/json'},body:input});if(!response.ok)throw Error('Controller rejected request');console.log(await response.text());",
        action,
        JSON.stringify(body),
      )
    ).toString(),
  );
const ops = async (name, input, id = randomUUID()) =>
  JSON.parse(
    (
      await command([
        "exec",
        `${name}-api-1`,
        "node",
        "--import",
        "tsx",
        "tests/production/mcp.mjs",
        JSON.stringify({ ...input, requestId: id }),
      ])
    ).toString(),
  );
const wait = async (name, id, observe) => {
  for (let i = 0; i < 900; i++) {
    const { job } = await rpc(name, "job", { id });
    if (observe) await observe(job);
    if (job.state === "complete") return job;
    if (job.state === "failed") {
      const log = (
        await command(["logs", "--tail", "20", `${name}-controller-1`])
      ).toString();
      assert.fail(
        `復旧ジョブの失敗: ${job.phase} ${
          log
            .split("\n")
            .filter((line) => line.includes("復旧処理を中断"))
            .at(-1) ?? ""
        }`,
      );
    }
    await delay(1000);
  }
  throw new Error("復旧ジョブの待ち時間を超過しました");
};
const compose = (d, ...args) =>
  command([
    "compose",
    "--project-name",
    d.config.name,
    "--env-file",
    join(d.root, "deployment.env"),
    "-f",
    resolve("infra/production/compose.yaml"),
    ...args,
  ]);
const cli = (action, d, ...args) =>
  new Promise((resolvePromise, reject) => {
    import("node:child_process").then(({ spawn }) => {
      const child = spawn(
        process.execPath,
        ["scripts/production.mjs", action, d.root, ...args],
        { stdio: "inherit" },
      );
      child.on("error", reject);
      child.on("close", (code) =>
        code === 0
          ? resolvePromise()
          : reject(Error(`Deployment ${action} failed`)),
      );
    });
  });
async function verifyLocalRecovery(deployment) {
  const name = deployment.config.name;
  const services = async () =>
    (await compose(deployment, "ps", "-q", "api", "worker"))
      .toString()
      .split(/\s+/)
      .filter(Boolean)
      .sort();
  const runJob = async (request) => wait(name, (await ops(name, request)).id);
  const runHostJob = async (request) => {
    const requestId = randomUUID();
    const file = join(deployment.root, "local-backup-test.json");
    await writeFile(file, JSON.stringify({ ...request, requestId }), {
      mode: 0o600,
    });
    await cli("controller", deployment, file);
    await wait(name, requestId);
  };
  const running = await services();
  assert.equal(running.length, 2);
  await cli("backup-controller", deployment);
  assert.deepEqual(await services(), running);

  const previous = await ops(name, { operation: "backups.read" });
  await runHostJob({
    operation: "backups.configure",
    configuration: {
      enabled: false,
      intervalHours: 24,
      retentionDays: 7,
      repository: "local",
      password: "test-password-for-local-recovery-only",
    },
    expectedVersion: previous.version,
    reason: "ホスト内の隔離復元試験",
  });
  assert.equal(
    (await ops(name, { operation: "backups.read" })).configuration.repository,
    "local",
  );
  const before = await ops(name, { operation: "runtime.read" });
  for (const path of ["/api/player-cli/join", "/docs/"]) {
    const page = await https(deployment, "play", path);
    assert.equal(page.status, 200);
    for (const text of [
      "24時間以内",
      "30日以内",
      "取得から7日以内",
      "最長37日以内",
      "/auth/withdraw",
    ])
      assert(page.text.includes(text), text);
  }
  const origin = deployment.env.ORY_APP_URL;
  assert.equal(
    (await https(deployment, "play", "/robots.txt")).text,
    `Sitemap: ${origin}/docs/sitemap-index.xml\nSitemap: ${origin}/sitemap.xml`,
  );
  for (const [path, loc] of [
    ["/docs/sitemap-index.xml", "/docs/sitemap-0.xml"],
    ["/sitemap.xml", "/stories"],
  ])
    assert(
      (await https(deployment, "play", path)).text.includes(
        `<loc>${origin}${loc}</loc>`,
      ),
      path,
    );
  const editUntil = () => new Date(Date.now() + 15 * 60 * 1000).toISOString();
  await ops(name, {
    operation: "runtime.put",
    configuration: {
      ...before.configuration,
      paused: true,
      worldEditsUntil: editUntil(),
    },
    expectedVersion: before.version,
    reason: "管理確認期間の取得前検証",
  });
  await compose(deployment, "stop", "worker", "caddy");
  await runHostJob({
    operation: "backups.create",
    reason: "メンテナンス中のホスト内バックアップ",
  });
  const stillStopped = await compose(
    deployment,
    "ps",
    "--status",
    "running",
    "-q",
    "worker",
    "caddy",
  );
  assert.equal(stillStopped.toString().trim(), "");
  await cli("up", deployment);
  const snapshots = await ops(name, { operation: "backups.list" });
  assert.equal(snapshots.items.length, 1);
  const afterBackup = await ops(name, { operation: "runtime.read" });
  assert.equal(afterBackup.configuration.paused, true);
  assert.equal(afterBackup.configuration.worldEditsUntil, undefined);

  await ops(name, {
    operation: "runtime.put",
    configuration: {
      ...afterBackup.configuration,
      retentionDays: afterBackup.configuration.retentionDays + 1,
      worldEditsUntil: editUntil(),
    },
    expectedVersion: afterBackup.version,
    reason: "取得後に管理修正する隔離試験",
  });
  const {
    items: [{ id: worldId }],
  } = await ops(name, { operation: "worlds.list" });
  const itemId = randomUUID();
  const item = () =>
    ops(name, {
      operation: "worlds.graph",
      worldId,
      query: { kind: "node", id: itemId },
    });
  await ops(name, {
    operation: "worlds.edit",
    worldId,
    at: Date.now(),
    dependencies: [],
    changes: {
      nodes: [{ id: itemId, kind: "existence", text: "取得後の試験物品" }],
      edges: [],
      endEdges: [],
    },
    reason: "ローカル復元で消えることを確認する試験物品",
  });
  assert.equal((await item()).node.id, itemId);
  await runJob({
    operation: "backups.restore",
    snapshot: snapshots.items[0].id,
    reason: "メンテナンス中のホスト内復元",
  });
  const restored = await ops(name, { operation: "runtime.read" });
  assert.deepEqual(restored.configuration, {
    ...before.configuration,
    paused: true,
  });
  assert.equal((await item()).node, null);
}
const storage = `gestaloka-recovery-s3-${suffix}`;
const ledger = `gestaloka-recovery-ledger-${suffix}`,
  ledgerPassword = randomUUID();
const https = async (d, subdomain, path, method = "GET", agent = false) =>
  new Promise((resolvePromise, reject) => {
    const host = `${subdomain}.${d.config.domain}`;
    const request = get(
      {
        hostname: "127.0.0.1",
        servername: host,
        port: d.config.httpsPort,
        path,
        method,
        agent,
        headers: { host: `${host}:${d.config.httpsPort}` },
        rejectUnauthorized: false,
      },
      (response) => {
        let text = "";
        response.on("error", reject);
        response.on("data", (c) => {
          text += c;
        });
        response.on("end", () =>
          resolvePromise({
            status: response.statusCode,
            text,
            reused: request.reusedSocket,
          }),
        );
      },
    );
    request.setTimeout(5000, () => request.destroy(Error("HTTPS_TIMEOUT")));
    request.on("error", reject);
  });
async function verifyApiRollout(deployment) {
  const runningId = async (service) =>
    (
      await compose(
        deployment,
        "--profile",
        "api-handoff",
        "ps",
        "--status",
        "running",
        "-q",
        service,
      )
    )
      .toString()
      .trim();
  const caddy = await runningId("caddy");
  assert.ok(caddy);
  const paths = [
    ["api", "/api/health"],
    ["play", "/api/health"],
    ["play", "/"],
  ];
  for (const [previous, next] of [
    ["api", "api-next"],
    ["api-next", "api"],
  ]) {
    assert.ok(await runningId(previous));
    assert.equal(await runningId(next), "");
    // Composeの起動完了後、ワーカーが停止準備を受け付けるまで待つ。
    for (let i = 0; ; i++) {
      try {
        await compose(
          deployment,
          "exec",
          "-T",
          "worker",
          "test",
          "-S",
          "/tmp/gestaloka-worker-1.sock",
        );
        break;
      } catch (error) {
        if (i === 30) throw error;
        await delay(1000);
      }
    }
    let probing = true;
    const failures = [];
    const keepAlive = new Agent({ keepAlive: true, maxSockets: 1 });
    const probe = async ([host, path], agent = false) => {
      let first = true;
      do {
        try {
          const page = await https(deployment, host, path, "GET", agent);
          if (agent && !first)
            assert.ok(page.reused, "切り替え中に既存のHTTPS接続が閉じました");
          first = false;
          assert.equal(page.status, 200);
          if (path === "/api/health")
            assert.equal(JSON.parse(page.text).status, "ok");
        } catch (error) {
          failures.push(`${host}${path}: ${error.message}`);
        }
        if (probing) await delay(100);
      } while (probing);
    };
    const probes = Promise.all([
      ...paths.map((path) => probe(path)),
      probe(paths[1], keepAlive),
    ]);
    try {
      await cli("rollout", deployment);
      assert.ok(await runningId(next));
      assert.equal(await runningId(previous), "");
      assert.equal(await runningId("caddy"), caddy);
    } finally {
      probing = false;
      await probes;
      keepAlive.destroy();
    }
    await Promise.all(paths.map((path) => probe(path)));
    assert.deepEqual(failures, [], `${previous} → ${next}`);
  }
}
try {
  for (const [role, httpPort, httpsPort] of [
    ["source", 24880, 24843],
    ["target", 24980, 24943],
  ]) {
    const d = await initializeDeployment(join(root, role), {
      name: `gestaloka-recovery-${suffix}-${role}`,
      domain: `${role}.recovery.test`,
      mode: "testing",
      httpPort,
      httpsPort,
      accessCidrs: "0.0.0.0/0 ::/0",
    });
    deployments.push(d);
    if (role === "source" && process.env.TEST_BTRFS_LIVE)
      await appendFile(
        join(d.root, "deployment.env"),
        `\nBACKUP_BTRFS_LIVE=${process.env.TEST_BTRFS_LIVE}\n`,
      );
    await appendFile(
      join(d.root, "deployment.env"),
      `\nWITHDRAWAL_LEDGER_DATABASE_URL=postgres://postgres:${ledgerPassword}@original-ledger:5432/postgres\n`,
    );
    // 画像の保存先は、バックアップ先と同じ隔離したS3互換サーバーに置く。
    await appendFile(
      join(d.root, "deployment.env"),
      (await readFile("tests/support/operator.env", "utf8")).replace(
        /^OBJECT_STORAGE_ENDPOINT=.*$/m,
        "OBJECT_STORAGE_ENDPOINT=http://storage:5000",
      ),
    );
    await cli("build", d);
    for (const role of ["api", "worker", "controller"]) {
      const image = `${d.config.name}-${role === "controller" ? role : "server"}`;
      console.log(
        JSON.stringify({
          role,
          image,
          imageId: (
            await command(["image", "inspect", "--format", "{{.Id}}", image])
          )
            .toString()
            .trim(),
          tls: JSON.parse(
            await command([
              "run",
              "--rm",
              image,
              "node",
              "tests/production/tls.mjs",
            ]),
          ),
        }),
      );
    }
    await cli("up", d);
    const [api] = JSON.parse(
      await command(["inspect", `${d.config.name}-api-1`]),
    );
    assert.equal(api.Config.StopTimeout, 240);
    for (const host of ["play", "admin", "api"]) {
      let page;
      for (let i = 0; ; i++) {
        try {
          page = await https(d, host, host === "api" ? "/api/health" : "/");
          break;
        } catch (error) {
          if (i === 30) throw error;
          await delay(1000);
        }
      }
      assert.equal(page.status, 200);
    }
    if (role === "source") await verifyApiRollout(d);
    const discovery = JSON.parse(
      (await https(d, "api", "/.well-known/openid-configuration")).text,
    );
    assert.equal(discovery.issuer, d.env.ORY_HYDRA_PUBLIC_URL);
    assert.equal((await https(d, "api", "/admin/identities")).status, 404);
    assert.equal((await https(d, "api", "/internal/auth/attempt")).status, 404);
    for (let i = 0; i < 30; i++)
      assert.notEqual(
        (await https(d, "api", "/self-service/login", "POST")).status,
        429,
      );
    assert.equal(
      (await https(d, "api", "/self-service/login", "POST")).status,
      429,
    );
    const containers = JSON.parse(
      (
        await command([
          "inspect",
          ...(await compose(d, "ps", "-q")).toString().trim().split(/\s+/),
        ])
      ).toString(),
    );
    for (const c of containers) {
      const api = ["api", "api-next"].includes(
        c.Config.Labels["com.docker.compose.service"],
      );
      const names = new Set(c.Config.Env.map((v) => v.split("=", 1)[0]));
      for (const key of [
        "STRIPE_SECRET_KEY",
        "STRIPE_WEBHOOK_SECRET",
        "BACKUP_CONTROLLER_TOKEN",
        "BACKUP_CONTROLLER_URL",
      ])
        assert.equal(names.has(key), api, key);
      for (const key of [
        "CONTROL_TOKEN",
        "WITHDRAWAL_LEDGER_DATABASE_URL",
        "WITHDRAWAL_LEDGER_D1_TOKEN",
      ])
        assert(!names.has(key), key);
      if (!c.Name.includes("-caddy-"))
        assert(
          !Object.values(c.NetworkSettings.Ports ?? {}).some((v) => v?.length),
          "内部サービスのポートを公開しない",
        );
    }
    const publicTest = await command([
      "exec",
      `${d.config.name}-caddy-1`,
      "wget",
      "-qO-",
      "http://api:3000/api/health",
    ]);
    assert.equal(JSON.parse(publicTest).status, "ok");
  }
  const [source, target] = deployments;
  await command([
    "run",
    "--rm",
    "-d",
    "--name",
    ledger,
    "--network",
    `${source.config.name}_egress`,
    "--network-alias",
    "original-ledger",
    "-e",
    `POSTGRES_PASSWORD=${ledgerPassword}`,
    "postgres:17@sha256:2d2b8998d31037bf721cfdf764d76ba74171b4fab3431b7f72c27c56ddbdf9e3",
  ]);
  await command([
    "network",
    "connect",
    "--alias",
    "original-ledger",
    `${target.config.name}_egress`,
    ledger,
  ]);
  await command([
    "run",
    "-d",
    "--name",
    storage,
    "--network",
    `${source.config.name}_egress`,
    "--network-alias",
    "storage",
    "motoserver/moto:5.2.4@sha256:120b1589c6df7e35d2092935f6ff724486bb2c4189d0e36ce795baba1400ffd2",
  ]);
  await command([
    "network",
    "connect",
    "--alias",
    "storage",
    `${target.config.name}_egress`,
    storage,
  ]);
  for (let i = 0; ; i++) {
    try {
      await runNode(
        `${source.config.name}-controller-1`,
        "for(const b of ['backups','gestaloka-images']){const r=await fetch('http://storage:5000/'+b,{method:'PUT'});if(!r.ok)throw Error('S3 not ready');}",
      );
      break;
    } catch (error) {
      if (i === 30) throw error;
      await delay(1000);
    }
  }
  await command([
    "exec",
    `${source.config.name}-api-1`,
    "node",
    "--import",
    "tsx",
    "tests/production/data.mjs",
    "seed",
  ]);
  const configuration = {
    enabled: false,
    intervalHours: 24,
    retentionDays: 30,
    repository: "s3:http://storage:5000/backups/recovery",
    accessKey: "test-access",
    secretKey: "test-secret",
    password: "test-password-for-recovery-only",
    region: "us-east-1",
  };
  const withdrawal = async (d, action, input = {}) => {
    const output = JSON.parse(
      (
        await command([
          "exec",
          `${d.config.name}-api-1`,
          "node",
          "--input-type=module",
          "-e",
          "process.argv.splice(1,0,'withdrawal.mjs');const print=console.log;let value;console.log=s=>{value=s};try{await import('./tests/production/withdrawal.mjs');print(JSON.stringify({value}));}catch(e){print(JSON.stringify({failure:e.message,code:e.code,location:e.stack?.split('\\n').find(s=>s.includes('tests/production/withdrawal.mjs'))}));}",
          action,
          JSON.stringify(input),
        ])
      )
        .toString()
        // 時間のかかった要求の記録が先に出ることがあるので、結果の行だけを読む。
        .trim()
        .split("\n")
        .at(-1),
    );
    assert(
      !output.failure,
      `退会の隔離検証 ${action}: ${JSON.stringify(output)}`,
    );
    return output.value;
  };
  const participant = JSON.parse(await withdrawal(source, "seed"));
  await withdrawal(source, "before", participant);
  await wait(
    source.config.name,
    (
      await ops(source.config.name, {
        operation: "backups.configure",
        configuration,
        expectedVersion: 0,
        reason: "隔離試験",
      })
    ).id,
  );
  const id = randomUUID(),
    request = { operation: "backups.create", reason: "隔離復元試験" };
  const holdDeployLock = async (script) => {
    const holder = spawn("flock", [
      source.env.DEPLOYMENT_LOCK_FILE,
      "sh",
      "-c",
      `printf locked; ${script}`,
    ]);
    const exited = once(holder, "exit");
    await Promise.race([
      once(holder.stdout, "data"),
      exited.then(() => {
        throw new Error("配備ロックを取得できませんでした");
      }),
    ]);
    return { holder, exited };
  };
  const online = !!process.env.TEST_BTRFS_LIVE;
  const services = async () =>
    (
      await compose(
        source,
        "ps",
        "--status",
        "running",
        "-q",
        "api",
        "worker",
        "caddy",
        "postgres",
        "identity-postgres",
        "kratos",
        "hydra",
        "neo4j",
      )
    )
      .toString()
      .trim()
      .split(/\s+/)
      .sort();
  const before = await services();
  const runtime = await ops(source.config.name, { operation: "runtime.read" });
  const { holder: deploy, exited } = await holdDeployLock("cat >/dev/null");
  try {
    await ops(source.config.name, request, id);
    await delay(3000);
    assert.equal(
      (await rpc(source.config.name, "job", { id })).job.state,
      "queued",
    );
    assert.equal((await https(source, "api", "/api/health")).status, 200);
  } finally {
    deploy.stdin.end();
    await exited;
  }
  if (online) {
    assert.equal(before.length, 8);
    assert.equal(runtime.configuration.paused, false);
    let done = false,
      wrote = false;
    const finished = wait(source.config.name, id, async (job) => {
      if (!wrote && job.phase === "複製を隔離して保存") {
        await runNode(
          `${source.config.name}-api-1`,
          `import {connectDatabases} from "@gestaloka/server";
          const db=connectDatabases();
          try {
            await db.postgres.query("CREATE TABLE after_snapshot(id integer)");
            await db.graph.executeQuery("CREATE (:AfterSnapshot)");
          } finally {await db.close()}`,
        );
        wrote = true;
      }
    }).finally(() => {
      done = true;
    });
    try {
      do {
        assert.equal((await https(source, "api", "/api/health")).status, 200);
        await delay(250);
      } while (!done);
    } finally {
      await finished;
    }
    assert.ok(wrote);
    assert.deepEqual(await services(), before);
    assert.equal(
      (await ops(source.config.name, { operation: "runtime.read" })).version,
      runtime.version,
    );
  } else await wait(source.config.name, id);
  await ops(source.config.name, request, id);
  const snapshots = await ops(source.config.name, {
    operation: "backups.list",
  });
  assert.equal(snapshots.items.length, 1);
  const snapshot = snapshots.items[0].id;
  // 保管期限の整理などが配備ロックを短時間持っていても、退会を受け付ける。
  const maintenance = await holdDeployLock("sleep 2");
  const { receipt } = JSON.parse(
    await withdrawal(source, "confirm", participant),
  );
  await maintenance.exited;
  for (let attempt = 0; ; attempt++) {
    try {
      await withdrawal(source, "structured", participant);
      break;
    } catch (error) {
      if (attempt === 60) throw error;
      await delay(1000);
    }
  }
  assert.equal(
    (await rpc(source.config.name, "withdrawal-status", { receipt })).erased_at,
    null,
  );
  const digest = (text) => createHash("sha256").update(text).digest("hex");
  const reviewFile = join(source.root, "withdrawal-review-test.json");
  await writeFile(
    reviewFile,
    JSON.stringify({
      action: "withdrawal-review",
      receipt,
      confirmed: true,
      rules: [
        {
          source: "inspection",
          key: [participant.story],
          path: ["quote"],
          start: 3,
          length: 5,
          before: digest("解説：架空の私信。続き"),
          after: digest("解説：［削除済み］。続き"),
        },
      ],
    }),
  );
  await cli("controller", source, reviewFile);
  await withdrawal(source, "after", participant);
  const configureId = randomUUID();
  await ops(
    target.config.name,
    {
      operation: "backups.configure",
      configuration,
      expectedVersion: 0,
      reason: "隔離復元の事前設定",
    },
    configureId,
  );
  await wait(target.config.name, configureId);
  const restoreId = randomUUID();
  await ops(
    target.config.name,
    {
      operation: "backups.restore",
      snapshot,
      reason: "空の隔離環境へ復元",
    },
    restoreId,
  );
  await wait(target.config.name, restoreId);
  await cli("sync", target);
  await withdrawal(target, "after", participant);
  const result = JSON.parse(
    (
      await command([
        "exec",
        `${target.config.name}-api-1`,
        "node",
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        "process.argv[2]='verify';try{await import('./tests/production/data.mjs')}catch(error){console.log(JSON.stringify({failure:error.name,code:error.code,message:error.generatedMessage===false?error.message:undefined,location:error.stack?.split('\\n').find(line=>line.includes('tests/production/data.mjs'))}));}",
      ])
    ).toString(),
  );
  assert(result.noDuplicateCharge, JSON.stringify(result));
  await verifyLocalRecovery(source);
  await writeFile(
    join(root, "result.json"),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        snapshot,
        localRecoveryWhilePaused: true,
        ...result,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify(result));
} finally {
  await command(["rm", "-f", storage, ledger]).catch(() => {});
  for (const d of deployments.reverse())
    await compose(d, "down", "-v", "--remove-orphans").catch(() => {});
}
