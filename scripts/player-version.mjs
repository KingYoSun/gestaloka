// packages/player-cli/changes のPRごとの変更を、1つの版にまとめる。
import { readdir, readFile, rm, writeFile } from "node:fs/promises";

const cli = new URL("../packages/player-cli/", import.meta.url);
const dir = new URL("changes/", cli);
const files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
if (!files.length) process.exit(0);
const changes = await Promise.all(
  files.map(async (f) => JSON.parse(await readFile(new URL(f, dir), "utf8"))),
);
const levels = ["major", "minor", "patch"];
const level = Math.min(...changes.map((c) => levels.indexOf(c.bump)));
if (level < 0) throw new Error("bump は major・minor・patch のどれかです");
const pkgUrl = new URL("package.json", cli);
const pkg = await readFile(pkgUrl, "utf8");
const current = JSON.parse(pkg).version;
const version = current
  .split(".")
  .map((n, i) => (i < level ? +n : i === level ? +n + 1 : 0))
  .join(".");
const notesUrl = new URL("gameplay-changes.json", cli);
const notes = JSON.parse(await readFile(notesUrl, "utf8"));
await writeFile(
  notesUrl,
  JSON.stringify(
    { [version]: changes.flatMap((c) => c.notes), ...notes },
    null,
    2,
  ) + "\n",
);
await writeFile(
  pkgUrl,
  pkg.replace(`"version": "${current}"`, `"version": "${version}"`),
);
await Promise.all(files.map((f) => rm(new URL(f, dir))));
console.log(`${current} → ${version}`);
