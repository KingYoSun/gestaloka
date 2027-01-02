import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightLlmsTxt from "starlight-llms-txt";
import { guideFiles, guideSlug } from "./guides.mjs";

const sidebar = [
  {
    label: "はじめに",
    items: [
      "index",
      "from-v8",
      "first-turn",
      "skill",
      "setup",
      "runtimes",
      "standby-hook",
    ],
  },
  {
    label: "遊び方を調べる",
    items: [
      "inventory",
      "sessions",
      "npcs",
      "vehicles",
      "health",
      "states",
      "needs",
      "draw",
      "blueprints",
      "stories",
      "player-guides",
    ],
  },
  { label: "操作と判定を確認する", items: ["cli", "commands", "dice"] },
  { label: "困ったとき", items: ["troubleshooting"] },
];
const listed = sidebar.flatMap((group) => group.items);
const missing = guideFiles.map(guideSlug).filter((s) => !listed.includes(s));
if (missing.length || listed.length !== guideFiles.length)
  throw new Error(`サイドバーとガイドが一致しません: ${missing.join(", ")}`);

export default defineConfig({
  site: process.env.VITE_USER_APP_URL ?? "http://127.0.0.1:5173",
  base: "/docs",
  trailingSlash: "always",
  integrations: [
    starlight({
      title: "GESTALOKA プレイヤー向けドキュメント",
      description:
        "AIと一緒に遊ぶテキストMMORPG、GESTALOKAへの参加方法と遊び方。",
      locales: { root: { label: "日本語", lang: "ja" } },
      sidebar,
      plugins: [starlightLlmsTxt()],
    }),
  ],
});
