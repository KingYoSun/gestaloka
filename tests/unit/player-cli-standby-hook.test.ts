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
    every: 60,
    // サーバーに届かない間。
    down: false,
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
    if (game.down) {
      game.log.push("down");
      return response.destroy();
    }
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
    if (path === "notices") {
      game.noticeKey = null;
      return json({ notices: [] });
    }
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
    run(
      "standby",
      "--hook",
      "--every",
      String(game.every),
      "--wake",
      wake,
      ...args,
    );
  const woken = () =>
    existsSync(wakes)
      ? readFileSync(wakes, "utf8").split("\0").slice(0, -1)
      : [];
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
    // 時計を進めながら、間隔どおりに1回ずつ定期起動する。
    async ticks(times: number, each?: (index: number) => unknown) {
      let last;
      for (let i = 0; i < times; i++) {
        game.now += game.every * 1000;
        last = await hook();
        await each?.(i);
      }
      return last;
    },
    // ticks と同じに動かし、最初の回を0分として、起こした時刻を分で返す。
    async wokenAt(times: number, each?: (index: number) => unknown) {
      const at: number[] = [];
      let seen = woken().length;
      await this.ticks(times, async (i) => {
        for (; seen < woken().length; seen++) at.push((i * game.every) / 60);
        await each?.(i);
      });
      return at;
    },
    wakes: woken,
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
    120000,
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
  Object.assign(it.game, { wakeKey: null, noticeKey: null });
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

scenario("6・8: 通知でも起こし、停止中は起こさない", async (it) => {
  await it.agree();
  Object.assign(it.game, { state: "paused", wakeKey: "a", noticeKey: "n" });
  await it.ticks(2);
  it.game.state = "inactive";
  await it.ticks(2);
  expect(it.wakes()).toEqual([]);
  Object.assign(it.game, { state: undefined, wakeKey: null });
  expect(await it.wokenAt(5)).toEqual([0]);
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
  120000,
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
  120000,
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
  120000,
);

// 失敗の種類を混ぜて続ける。
const failing = (it: View) => {
  const replies = [
    (response: ServerResponse) => response.end(),
    (response: ServerResponse) => response.end('{"state":"turn"}'),
    (response: ServerResponse) => response.destroy(),
  ];
  let count = 0;
  const next = () => (it.game.reply = replies[count++ % 3]);
  next();
  return next;
};
test.concurrent.each([
  [60, 5],
  [90, 3],
  [120, 2],
  [180, 1],
  [240, 1],
  [300, 1],
])(
  "16・A1・A7: %s秒間隔では、失敗が%s回続いた時に1回だけ知らせる",
  async (every, count) => {
    const it = await view();
    try {
      it.game.every = every;
      await it.agree();
      await it.ticks(1);
      const at = await it.wokenAt(count + 600 / every, failing(it));
      expect(at).toEqual([((count - 1) * every) / 60]);
      expect(it.wakes()[0]).toContain(`${count}回続けて失敗`);
      expect(it.wakes()[0]).toContain("先に status");
    } finally {
      await it.close();
    }
  },
  120000,
);

scenario("A2・C2: 起動が遅れても、最後の成功から5分で知らせる", async (it) => {
  await it.agree();
  const fail = async (seconds: number) => {
    it.game.now += seconds * 1000;
    it.game.down = true;
    await it.hook();
    return it.wakes().length;
  };
  const succeed = async () => {
    it.game.down = false;
    await it.ticks(1);
  };
  await succeed();
  expect(await fail(60)).toBe(0);
  expect(await fail(239)).toBe(0);
  await succeed();
  expect(await fail(60)).toBe(0);
  expect(await fail(240)).toBe(1);
  // 止まっていた端末が再開した最初の回。
  await succeed();
  expect(await fail(1800)).toBe(2);
  await succeed();
  it.game.now += 1800_000;
  await succeed();
  expect(it.wakes()).toHaveLength(2);
});

scenario("A3〜A6: 成功で数え直し、受け付けられるまで知らせる", async (it) => {
  await it.agree();
  it.game.down = true;
  expect(await it.wokenAt(7)).toEqual([4]);
  const recover = async () => {
    it.game.down = false;
    await it.ticks(1);
    it.game.down = true;
  };
  await recover();
  expect(await it.wokenAt(4)).toEqual([]);
  await recover();
  expect(await it.wokenAt(7)).toEqual([4]);
  await recover();
  it.during("before", "exit 1");
  expect(await it.wokenAt(8)).toEqual([5]);
  await recover();
  it.during("before", "exit 1");
  expect(await it.wokenAt(5)).toEqual([]);
  await recover();
  expect(it.wakes()).toHaveLength(3);
});

scenario("A8・A9: 更新・撤回・無効・応答なしでは警告しない", async (it) => {
  await it.agree();
  await it.ticks(1);
  it.game.down = true;
  await it.ticks(3);
  await it.run("disconnect");
  const silent = async () => {
    const sent = it.game.log.length;
    expect(await it.wokenAt(7)).toEqual([]);
    expect(it.game.log).toHaveLength(sent);
  };
  await silent();
  await it.agree();
  await it.ticks(3);
  await it.script("# 変更");
  await silent();
  await it.agree();
  await it.ticks(3);
  it.game.down = false;
  it.game.reply = (response) => {
    response.statusCode = 426;
    response.end('{"code":"PLAYER_CLI_UPDATE_REQUIRED","message":"更新"}');
  };
  expect(await it.wokenAt(7)).toEqual([0]);
  expect(it.wakes()[0]).toContain("CLIの更新が必要");
  await it.run("disconnect");
  await it.agree();
  it.game.wakeKey = "a";
  expect(await it.wokenAt(10)).toEqual([0, 5]);
  it.game.down = true;
  await silent();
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

scenario(
  "B1: 未読のまま操作がなければ、5分後にもう1回だけ起こす",
  async (it) => {
    await it.agree();
    it.game.noticeKey = "n";
    expect(await it.wokenAt(31)).toEqual([0, 5]);
    expect(it.wakes()[1]).toMatch(/未読の通知.*もう1回だけ/);
    expect(it.game.log).toEqual(Array(31).fill("active:true"));
  },
);

scenario("B1: 受付に時間がかかったら、受け付けた時刻から数える", async (it) => {
  await it.agree();
  it.game.noticeKey = "n";
  it.during("before", 'echo $(($(cat "$TEST_CLOCK") + 20000)) > "$TEST_CLOCK"');
  expect(await it.wokenAt(8)).toEqual([0, 6]);
});

scenario(
  "B2〜B4: 操作から数え、読めば終わり、新しい通知は別に数える",
  async (it) => {
    await it.agree();
    it.game.noticeKey = "n";
    const status = (i: number) => i % 10 === 3 && it.run("status");
    expect(await it.wokenAt(25, status)).toEqual([0, 8]);
    it.game.noticeKey = "m";
    expect(await it.wokenAt(8, (i) => i === 2 && it.run("notices"))).toEqual([
      0,
    ]);
    it.game.noticeKey = "a";
    const arrive = (i: number) => i === 2 && (it.game.noticeKey = "b");
    expect(await it.wokenAt(20, arrive)).toEqual([0, 3, 8]);
  },
);

test.concurrent.each(["既読", "paused", "inactive", "撤回"])(
  "B5: %sの後に同じキーが来たら、新しい通知として起こす",
  async (by) => {
    const it = await view();
    try {
      await it.agree();
      it.game.noticeKey = "n";
      expect(await it.wokenAt(7)).toEqual([0, 5]);
      if (by === "撤回") {
        await it.run("disconnect");
        await it.agree();
      } else {
        if (by === "既読") it.game.noticeKey = null;
        else it.game.state = by;
        await it.ticks(1);
        Object.assign(it.game, { noticeKey: "n", state: undefined });
      }
      expect(await it.wokenAt(7)).toEqual([0, 5]);
    } finally {
      await it.close();
    }
  },
  120000,
);

scenario("B6・B9: 失敗では数え直さず、受け付けた分だけを数える", async (it) => {
  await it.agree();
  it.game.noticeKey = "n";
  it.during("before", "exit 1");
  const disturb = (i: number) => {
    it.game.down = i === 1 || i === 2;
    if (i === 5) it.during("before", "exit 1");
  };
  expect(await it.wokenAt(20, disturb)).toEqual([1, 7]);
});

scenario("B7: 手番と通知が同じ回なら、まとめて起こす", async (it) => {
  await it.agree();
  Object.assign(it.game, { wakeKey: "a", noticeKey: "n" });
  expect(await it.wokenAt(9)).toEqual([0, 5]);
  for (const text of it.wakes()) expect(text).toMatch(/手番です[^]*未読の通知/);
});

scenario(
  "B8・5: 通知では在席を延ばさず、止めた後も数え直さない",
  async (it) => {
    await it.agree();
    it.game.wakeKey = "a";
    const arrive = (i: number) => i === 1 && (it.game.noticeKey = "n");
    expect(await it.wokenAt(15, arrive)).toEqual([0, 2, 5, 7]);
    expect(it.game.log).toHaveLength(10);
    await it.run("status");
    expect(await it.wokenAt(9)).toEqual([]);
    expect(it.game.log.slice(-9)).toEqual(Array(9).fill("active:true"));
  },
);

test.concurrent.each([
  ["通知", 0, [0, 1, 6]],
  ["再通知", 5, [0, 5, 6]],
  ["警告", 4, [4, 5]],
] as const)(
  "B10: %sの受付の直後に強制終了しても、余計な起床は1回",
  async (kind, at, times) => {
    const it = await view();
    try {
      await it.agree();
      if (kind === "警告") it.game.down = true;
      else it.game.noticeKey = "n";
      const kill = () => it.during("after", "kill -9 $PPID");
      if (!at) kill();
      expect(await it.wokenAt(15, (i) => i === at - 1 && kill())).toEqual(
        times,
      );
    } finally {
      await it.close();
    }
  },
  120000,
);

scenario(
  "C1・C3: 端末が止まった後、通知は起こし直し、手番は止めたままにする",
  async (it) => {
    await it.agree();
    it.game.noticeKey = "n";
    await it.ticks(1);
    it.game.now += 1800_000;
    expect(it.online()).toBe(false);
    expect(await it.wokenAt(10)).toEqual([0]);
    expect(it.online()).toBe(true);
    Object.assign(it.game, { wakeKey: "a", noticeKey: null });
    await it.ticks(1);
    it.game.now += 1800_000;
    expect(await it.wokenAt(3)).toEqual([]);
    expect(it.online()).toBe(false);
    await it.run("status");
    await it.ticks(1);
    expect(it.online()).toBe(true);
  },
);

scenario("C4: 用件がなければ起こさない", async (it) => {
  await it.agree();
  expect(await it.wokenAt(60)).toEqual([]);
  expect(it.game.log).toEqual(Array(60).fill("active:true"));
});

scenario(
  "C6: 再通知の後も、文のとおりに動けば発言は1件のまま終わる",
  async (it) => {
    await it.agree();
    await it.ticks(1);
    it.game.noticeKey = "n";
    await it.ticks(1);
    it.game.reply = (response) => response.destroy();
    await it.run("say", "--text", "やあ");
    expect(await it.wokenAt(6)).toEqual([4]);
    await obey(it);
    await it.run("notices");
    expect(await it.wokenAt(10)).toEqual([]);
    expect([...it.game.says.values()]).toEqual(["やあ"]);
  },
);

const reminder = "--remind-stopped";
async function agreeReminder(it: View) {
  const { consentKey, terms } = await it.hook(reminder);
  expect(terms).toContain("追加の利用量");
  expect(await it.hook(reminder, "--agree", consentKey)).toMatchObject({
    result: "agreed",
  });
  it.game.wakeKey = "a";
  await it.hook(reminder);
}
scenario(
  "復帰案内は別同意。従来の登録では長く止まっても起こさない",
  async (it) => {
    await it.agree();
    it.game.wakeKey = "a";
    await it.hook();
    const sent = it.game.log.length;
    it.game.now += 60 * 60000;
    expect(await it.hook(reminder)).toMatchObject({
      result: "consent_required",
    });
    expect(await it.hook()).toMatchObject({ result: "stopped" });
    expect(it.wakes()).toHaveLength(1);
    expect(it.game.log).toHaveLength(sent);
  },
);
scenario(
  "無操作10分で停止、停止30分後に重複起動しても復帰案内は1回。通信せず手動復帰を待つ",
  async (it) => {
    await agreeReminder(it);
    it.game.now += 5 * 60000;
    await it.hook(reminder);
    expect(it.wakes()).toHaveLength(2);
    const sent = it.game.log.length;
    it.game.now += 5 * 60000;
    expect(await it.hook(reminder)).toMatchObject({ result: "stopped" });
    it.game.now += 30 * 60000 - 1;
    await it.hook(reminder);
    expect(it.wakes()).toHaveLength(2);
    it.game.now++;
    await Promise.all([it.hook(reminder), it.hook(reminder)]);
    it.game.now += 60 * 60000;
    expect(await it.hook(reminder)).toMatchObject({ result: "stopped" });
    expect(it.wakes()).toHaveLength(3);
    expect(it.wakes()[2]).toContain("持ち主に続けるか");
    expect(it.wakes()[2]).not.toContain("あなたの手番です");
    expect(it.game.log).toHaveLength(sent);
    expect(it.online()).toBe(false);
    await it.run("status");
    await it.hook(reminder);
    expect(it.online()).toBe(true);
  },
);
scenario("長時間中断後の案内は受付失敗でも再試行しない", async (it) => {
  await agreeReminder(it);
  it.game.now += 50 * 60000;
  it.during("before", "exit 1");
  await it.hook(reminder);
  it.game.now += 60000;
  await it.hook(reminder);
  expect(it.wakes()).toHaveLength(1);
});
scenario("復帰案内の時刻より前に撤回したら起こさない", async (it) => {
  await agreeReminder(it);
  await it.run("disconnect");
  it.game.now += 50 * 60000;
  expect(await it.hook(reminder)).toMatchObject({ result: "consent_required" });
  expect(it.wakes()).toHaveLength(1);
});
scenario(
  "停止後に standby --resume で本人が戻ったら、復帰案内を出さない",
  async (it) => {
    await agreeReminder(it);
    it.game.now += 39 * 60000;
    await it.run("standby", "--resume");
    it.game.now += 60000;
    expect(await it.hook(reminder)).toMatchObject({ result: "updated" });
    expect(it.wakes()).toHaveLength(1);
  },
);
