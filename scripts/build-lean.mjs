import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../proofs/", import.meta.url));
const output = resolve(cwd, "../packages/server/dist/lean");
const engine = join(
  output,
  process.platform === "win32" ? "engine.exe" : "engine",
);
const stamp = join(output, "build.sha256");
const sources = ["World", "Judgment", "Receipt", "Graph", "Rules", "Engine"];
const version = readFileSync(join(cwd, "lean-toolchain"), "utf8")
  .trim()
  .split(":v")[1];
const hash = createHash("sha256")
  .update(readFileSync(new URL(import.meta.url)))
  .update(`${version}:${process.platform}:${process.arch}`);
for (const name of sources)
  hash.update(name).update(readFileSync(join(cwd, name + ".lean")));
const key = hash.digest("hex");
if (
  existsSync(engine) &&
  existsSync(stamp) &&
  readFileSync(stamp, "utf8") === key &&
  (!process.argv.includes("--proofs") ||
    sources.every((name) => existsSync(resolve(cwd, "dist", name + ".olean"))))
)
  process.exit(0);

const env = { ...process.env, LEAN_PATH: resolve(cwd, "dist") };
const bin = process.env.LEAN_HOME ? join(process.env.LEAN_HOME, "bin") : "";
const lean = join(bin, "lean");
const found = execFileSync(lean, ["--version"], { cwd, encoding: "utf8" });
if (!found.includes(`version ${version},`))
  throw new Error(
    `サーバーのビルドにはLean ${version}が必要です。現在の版は${found.trim()}`,
  );
mkdirSync(env.LEAN_PATH, { recursive: true });
mkdirSync(output, { recursive: true });
const options = { cwd, env, stdio: "inherit" };
for (const name of sources)
  execFileSync(
    lean,
    [
      "-DwarningAsError=true",
      "-o",
      `dist/${name}.olean`,
      "-c",
      `dist/${name}.c`,
      `${name}.lean`,
    ],
    options,
  );
execFileSync(
  join(bin, "leanc"),
  ["-O2", "-o", engine, ...sources.map((name) => `dist/${name}.c`)],
  options,
);
writeFileSync(stamp, key);
