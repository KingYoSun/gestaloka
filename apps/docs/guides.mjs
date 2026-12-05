import { readdirSync } from "node:fs";

export const skill = new URL(
  "../../packages/player-cli/skills/gestaloka-player/",
  import.meta.url,
);
export const guideFiles = [
  "SKILL.md",
  ...readdirSync(new URL("references/", skill)).map((f) => `references/${f}`),
];
// The join guide opens the site: it starts with the notice to read before joining.
export const guideSlug = (file) => {
  const name = file.replace(/^references\//, "").replace(/\.md$/, "");
  return name === "join" ? "index" : name.toLowerCase();
};
