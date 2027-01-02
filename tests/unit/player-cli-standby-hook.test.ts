import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmod, copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [world, device, actor, scene, session] = [1, 2, 3, 4, 5].map(id);
// 製品に試験用の入口を作らず、時計は Date の差し替えで進める。
const clock = `--import=data:text/javascript,${encodeURIComponent(`
  import { readFileSync } from "node:fs";
  const Real = Date, now = () => Number(readFileSync(process.env.TEST_CLOCK, "utf8"));
  globalThis.Date = class extends Real {
    constructor(...at) { super(...(at.length ? at : [now()])); }
    static now() { return now(); }
  };`)}`;
let folder: string, cli: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "gestaloka-hook-"));
  cli = join(folder, "dist", "player.js");
  const at = (path: string) =>
    new URL(`../../packages/player-cli/${path}`, import.meta.url);
  createRequire(at("package.json"))("esbuild").buildSync({
    entryPoints: [at("src/main.ts").pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile: cli,
  });
  await copyFile(at("package.json"), join(folder, "package.json"));
}, 60000);
afterAll(() => rm(folder, { recursive: true, maxRetries: 5 }));

// 在席10分と、待機・発言・終了の応答だけを持つ架空のサーバー。
async function view(name = "view", shared?: string) {
  const home = shared ?? (await mkdtemp(join(folder, "home-")));
  const journal = join(
    home,
    "gestaloka/instances",
    createHash("sha256").update(name).digest("hex"),
    "profile.json.requests",
  );
  const time = join(home, `${name}.clock`),
    wake = join(home, `${name}.sh`),
    wakes = join(home, `${name}.wakes`);
  const game = {
    now: Date.UTC(2027, 0, 1),
    cli,
    active: false,
    seen: 0,
    state: undefined as string | undefined,
    wakeKey: null as string | null,
    noticeKey: null as string | null,
    log: [] as string[],
    says: new Map<string, string>(),
    // 次の応答だけを差し替える。
    reply: undefined as ((response: ServerResponse) => unknown) | undefined,
  };
  const frame = () => ({
    state: !game.active
      ? "inactive"
      : (game.state ?? (game.wakeKey ? "turn" : "standby")),
    active: game.active,
    connected: game.active,
    viewerId: actor,
    actionable: game.active && !!game.wakeKey,
    wakeKey: game.wakeKey,
    noticeKey: game.noticeKey,
  });
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const body = text && JSON.parse(text);
    const path = request.url!.replace(/\?.*/, "").split("/").slice(4).join("/");
    const json = (data: unknown) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(data));
    };
    if (path === "waiting") {
      game.log.push(`active:${body.active}`);
      game.active = body.active;
      game.seen = game.now;
    } else if (path === "waiting/events") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(`event: waiting\ndata: ${JSON.stringify(frame())}\n\n`);
      return;
    } else if (body) {
      game.log.push(body.command);
      if (body.command === "say") game.says.set(body.requestId, body.text);
      if (body.command === "finish") game.wakeKey = null;
    }
    const reply = game.reply;
    game.reply = undefined;
    if (reply) return reply(response);
    if (path === "waiting") return json(frame());
    if (body)
      return json({
        state: "accepted",
        members: [{ actorId: actor, sceneId: scene }],
      });
    if (path === "session")
      return json({
        viewerId: actor,
        actorId: actor,
        sceneId: scene,
        sessionId: session,
        turn: 1,
        receiving: null,
        entries: [...game.says.values()].map((text, i) => ({
          id: String(i + 1),
          payload: { text },
        })),
        nextCursor: String(game.says.size),
      });
    json({
      id: device,
      worldId: world,
      actorId: actor,
      joinId: null,
      presetId: null,
      presetVersion: null,
      state: "ready",
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  await mkdir(journal, { recursive: true });
  writeFileSync(
    journal.replace(/\.requests$/, ""),
    JSON.stringify({
      server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      worldId: world,
      deviceId: device,
      secret: "test",
    }),
  );
  const script = async (rest = "") => {
    writeFileSync(
      wake,
      `#!/bin/sh\nif [ -f '${wake}.before' ]; then . '${wake}.before'; fi\nprintf '%s\\0' "$1" >> '${wakes}'\nif [ -f '${wake}.after' ]; then . '${wake}.after'; fi\n${rest}`,
    );
    await chmod(wake, 0o755);
  };
  await script();
  const start = (...args: string[]) => {
    writeFileSync(time, String(game.now));
    return spawn(process.execPath, [game.cli, ...args, "--instance", name], {
      env: {
        ...process.env,
        NODE_OPTIONS: clock,
        TEST_CLOCK: time,
        XDG_STATE_HOME: home,
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
  };
  const run = async (...args: string[]) => {
    const child = start(...args);
    let out = "";
    child.stdout.on("data", (data) => (out += data));
    await once(child, "close");
    return out ? JSON.parse(out) : undefined;
  };
  const hook = (...args: string[]) =>
    run("standby", "--hook", "--every", "60", "--wake", wake, ...args);
  return {
    game,
    home,
    wake,
    script,
    start,
    run,
    hook,
    // 起床の受付の前か後に、起床用ファイルの中で1回だけ動かす処理。
    during: (when: "before" | "after", shell: string) =>
      writeFileSync(`${wake}.${when}`, `rm '${wake}.${when}'\n${shell}\n`),
    async agree() {
      const { consentKey } = await hook();
      expect(await hook("--agree", consentKey)).toMatchObject({
        result: "agreed",
      });
    },
    // 時計を進めながら、毎分1回ずつ定期起動する。
    async ticks(minutes: number, each?: () => unknown) {
      let last;
      for (let i = 0; i < minutes; i++) {
        game.now += 60_000;
        last = await hook();
        await each?.();
      }
      return last;
    },
    wakes: () =>
      existsSync(wakes)
        ? readFileSync(wakes, "utf8").split("\0").slice(0, -1)
        : [],
    online: () => game.active && game.now - game.seen <= 600_000,
    async close() {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}
type View = Awaited<ReturnType<typeof view>>;
const scenario = (name: string, play: (view: View) => Promise<void>) =>
  test.concurrent(
    name,
    async () => {
      const it = await view();
      try {
        await play(it);
      } finally {
        await it.close();
      }
    },
    60000,
  );
// 起床の文のとおりに動く本人。status を読み、結果を見ていない操作は recover で確かめる。
async function obey(it: View) {
  const text = it.wakes().at(-1)!;
  expect(text).toMatch(/先に status .*手番.*自分の発言/);
  expect(text).toMatch(/新しく送らない。元の要求を recover/);
  expect(text).toMatch(/end-turn ではなく finish/);
  await it.run("status");
  return it.run("recover");
}

scenario("1: 同意がなければ通信も起床もしない", async (it) => {
  Object.assign(it.game, { wakeKey: "a", noticeKey: "n" });
  const { result, terms } = await it.ticks(11);
  expect(result).toBe("consent_required");
  for (const shown of [
    "対象のView: view",
    "目的",
    "60秒ごと",
    "在席のまま",
    "利用量",
    "毎分起きる",
    "送る情報",
    "止め方",
    it.wake,
  ])
    expect(terms).toContain(shown);
  expect(await it.hook("--agree", "0")).toMatchObject({ state: "error" });
  await it.ticks(1);
  expect(it.game.log).toEqual([]);
  expect(it.wakes()).toEqual([]);
});

scenario("2・14: listen を止めた後は定期処理だけが起こす", async (it) => {
  const listen = it.start("listen", "--resume");
  // listen が知らせた直後に止める。そのキーは引き継がない。
  it.game.wakeKey = "a";
  await once(listen.stdout, "data");
  listen.kill("SIGKILL");
  await it.agree();
  expect(await it.run("listen")).toMatchObject({ code: "STANDBY_HOOK_ACTIVE" });
  it.game.noticeKey = "n";
  await it.ticks(1);
  expect(it.wakes()).toHaveLength(1);
  expect(it.wakes()[0]).toContain("あなたの手番です");
  expect(it.wakes()[0]).toContain("未読の通知");
  it.game.wakeKey = null;
  await it.ticks(11);
  expect(it.online()).toBe(true);
  expect(it.wakes()).toHaveLength(1);
});

scenario("3・15・20: 起きた本人は発言を増やさずに続けて終える", async (it) => {
  await it.agree();
  await it.ticks(1);
  it.game.wakeKey = "a";
  it.game.reply = (response) => response.destroy();
  await it.run("say", "--text", "やあ");
  await it.ticks(3);
  expect(it.game.log.filter((sent) => sent === "say")).toHaveLength(1);
  expect(it.wakes()).toHaveLength(1);
  expect(await obey(it)).toMatchObject({ result: { state: "accepted" } });
  expect([...it.game.says.values()]).toEqual(["やあ"]);
  await it.run("finish");
  await it.ticks(10);
  expect(it.online()).toBe(true);
  expect(it.wakes()).toHaveLength(1);
});

scenario(
  "4・5・5b・6: 応答がなければ1回だけ起こし直して更新を止める",
  async (it) => {
    await it.agree();
    await it.ticks(1);
    it.game.wakeKey = "a";
    await it.ticks(5);
    expect(it.wakes()).toHaveLength(1);
    await it.ticks(1);
    expect(it.wakes()).toHaveLength(2);
    await it.ticks(2);
    expect(it.wakes()).toHaveLength(2);
    // 一人の場の手番に変わっても、最初に見つけた時から数える。
    it.game.wakeKey = "b";
    await it.ticks(2);
    expect(it.wakes()).toHaveLength(3);
    const sent = it.game.log.length;
    expect(await it.ticks(11)).toMatchObject({ result: "stopped" });
    expect(it.game.log).toHaveLength(sent);
    expect(it.online()).toBe(false);
    await it.run("status");
    await it.ticks(1);
    expect(it.game.log).toHaveLength(sent + 1);
    expect(it.online()).toBe(true);
  },
);

scenario("7: 操作を続けている間は起こし直さない", async (it) => {
  await it.agree();
  it.game.wakeKey = "a";
  await it.ticks(15, () => it.run("say", "--text", "続き"));
  expect(it.game.log.filter((sent) => sent === "active:true")).toHaveLength(15);
  expect(it.wakes()).toHaveLength(1);
  // 途中で応答しなくなったら、起こし直しは1回だけ。
  await it.ticks(11);
  expect(it.wakes()).toHaveLength(2);
});

scenario("6・8: 通知は1回起こし、停止中は起こさない", async (it) => {
  await it.agree();
  Object.assign(it.game, { state: "paused", wakeKey: "a", noticeKey: "n" });
  await it.ticks(2);
  it.game.state = "inactive";
  await it.ticks(2);
  expect(it.wakes()).toEqual([]);
  Object.assign(it.game, { state: undefined, wakeKey: null });
  await it.ticks(7);
  expect(it.wakes()).toHaveLength(1);
});

scenario("9・10: 撤回の後は、登録が残っていても通信しない", async (it) => {
  await it.agree();
  await it.ticks(1);
  await it.run("disconnect");
  const sent = it.game.log.length;
  expect(it.game.log.at(-1)).toBe("active:false");
  Object.assign(it.game, { wakeKey: "a", noticeKey: "n" });
  await it.ticks(11);
  await it.run("standby", "--resume");
  await it.ticks(1);
  expect(it.game.log).toHaveLength(sent + 1);
  expect(it.wakes()).toEqual([]);
});

test.concurrent.each(["通信", "起床の受付"])(
  "9: %sの途中で撤回しても、撤回が終わった後には何も出ない",
  async (when) => {
    const it = await view();
    try {
      await it.agree();
      it.game.wakeKey = "a";
      it.game.now += 60_000;
      const busy = new Promise<() => void>((begun) => {
        if (when === "通信")
          it.game.reply = (response) => begun(() => response.destroy());
        else {
          it.during("before", `touch '${it.wake}.busy'; sleep 1`);
          const poll = setInterval(() => {
            if (!existsSync(`${it.wake}.busy`)) return;
            clearInterval(poll);
            begun(() => {});
          }, 10);
        }
      });
      const tick = it.hook();
      const release = await busy;
      const revoked = it.run("disconnect").then(() => ({
        sent: it.game.log.length,
        woken: it.wakes().length,
      }));
      setTimeout(release, 500);
      const after = await revoked;
      await tick;
      await it.ticks(2);
      expect(it.game.log).toHaveLength(after.sent);
      expect(it.wakes()).toHaveLength(after.woken);
      expect(it.online()).toBe(false);
    } finally {
      await it.close();
    }
  },
  60000,
);

scenario(
  "11: 処理の内容・間隔・Viewが変わると、新しい同意まで止まる",
  async (it) => {
    await it.agree();
    it.game.wakeKey = "a";
    const other = await view("other", it.home);
    try {
      expect(await other.ticks(1)).toMatchObject({
        result: "consent_required",
      });
      expect(other.game.log).toEqual([]);
    } finally {
      await other.close();
    }
    it.game.now += 60_000;
    const every = ["standby", "--hook", "--every", "120", "--wake", it.wake];
    expect(await it.run(...every)).toMatchObject({
      result: "consent_required",
    });
    await it.script("# 変更");
    expect(await it.ticks(1)).toMatchObject({ result: "consent_required" });
    expect(it.game.log).toEqual([]);
    expect(it.wakes()).toEqual([]);
    await it.agree();
    await it.ticks(1);
    expect(it.wakes()).toHaveLength(1);
  },
);

test.concurrent.each([0, 0.5])(
  "12: 受付に%s秒かかっても、同時の起動は1回分だけ動く",
  async (seconds) => {
    const it = await view();
    try {
      await it.agree();
      it.game.wakeKey = "a";
      it.game.now += 60_000;
      it.during("after", `sleep ${seconds}`);
      await Promise.all([it.hook(), it.hook(), it.hook()]);
      expect(it.game.log).toEqual(["active:true"]);
      expect(it.wakes()).toHaveLength(1);
    } finally {
      await it.close();
    }
  },
  60000,
);

test.concurrent.each([
  ["前", "before", 1],
  ["後", "after", 2],
] as const)(
  "13: 起床の受付の%sで強制終了しても、次の回から続く",
  async (_, when, woken) => {
    const it = await view();
    try {
      await it.agree();
      it.game.wakeKey = "a";
      it.during(when, "kill -9 $PPID; exit 1");
      expect(await it.ticks(1)).toBeUndefined();
      await it.ticks(3);
      expect(it.wakes()).toHaveLength(woken);
      await it.run("say", "--text", "やあ");
      await obey(it);
      expect(it.game.says.size).toBe(1);
    } finally {
      await it.close();
    }
  },
  60000,
);

scenario("16: 失敗が30回続いた時に1回だけ知らせる", async (it) => {
  await it.agree();
  const replies = [
    (response: ServerResponse) => response.end(),
    (response: ServerResponse) => response.end('{"state":"turn"}'),
    (response: ServerResponse) => response.destroy(),
  ];
  const fail = async (times: number) => {
    for (let i = 0; i < times; i++) {
      it.game.reply = replies[i % 3];
      await it.ticks(1);
    }
  };
  await fail(2);
  await it.ticks(1);
  await fail(29);
  expect(it.wakes()).toEqual([]);
  await fail(2);
  expect(it.wakes()).toHaveLength(1);
  expect(it.wakes()[0]).toContain("30回続けて失敗");
});

scenario("17: CLIの更新が必要なら、1回知らせて通信を止める", async (it) => {
  await it.agree();
  it.game.reply = (response) => {
    response.statusCode = 426;
    response.end('{"code":"PLAYER_CLI_UPDATE_REQUIRED","message":"更新"}');
  };
  expect(await it.ticks(3)).toMatchObject({ result: "update_required" });
  expect(it.game.log).toHaveLength(1);
  expect(it.wakes()).toHaveLength(1);
  expect(it.wakes()[0]).toContain("CLIの更新が必要");
  // 版が上がれば、同意を取り直さずに再開する。
  it.game.cli = join(it.home, "dist", "player.js");
  await mkdir(join(it.home, "dist"));
  await copyFile(cli, it.game.cli);
  const pkg = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  writeFileSync(
    join(it.home, "package.json"),
    JSON.stringify({ ...pkg, version: "999.0.0" }),
  );
  expect(await it.ticks(1)).toMatchObject({ result: "updated" });
  expect(it.game.log).toHaveLength(2);
});

scenario("18: 起床の受付に失敗したら、次の回にもう一度起こす", async (it) => {
  await it.agree();
  it.game.wakeKey = "a";
  it.during("before", "exit 1");
  expect(await it.ticks(1)).toMatchObject({ woken: false });
  expect(await it.ticks(1)).toMatchObject({ woken: true });
  await it.ticks(1);
  expect(it.wakes()).toHaveLength(1);
});

scenario("19: 片方のViewの撤回は、もう片方に影響しない", async (it) => {
  const other = await view("other", it.home);
  try {
    await it.agree();
    await other.agree();
    await it.run("disconnect");
    Object.assign(it.game, { wakeKey: "a" });
    Object.assign(other.game, { wakeKey: "b" });
    await it.ticks(2);
    await other.ticks(2);
    expect(it.wakes()).toEqual([]);
    expect(other.wakes()).toHaveLength(1);
    expect(other.online()).toBe(true);
  } finally {
    await other.close();
  }
});
