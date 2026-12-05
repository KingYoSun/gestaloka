import { readFile } from "node:fs/promises";
import { defineCollection } from "astro:content";
import { docsSchema } from "@astrojs/starlight/schema";
import { guideFiles, guideSlug, skill } from "../guides.mjs";

// The player CLI ships these guides; the site renders the same files.
const page = (slug: string) => (slug === "index" ? "/docs/" : `/docs/${slug}/`);
const slugs = new Set(guideFiles.map(guideSlug));

export const collections = {
  docs: defineCollection({
    schema: docsSchema(),
    loader: {
      name: "player-guides",
      async load({ store, parseData, renderMarkdown, generateDigest }) {
        store.clear();
        for (const file of guideFiles) {
          const id = guideSlug(file);
          const source = await readFile(new URL(file, skill), "utf8");
          const [, title] = source.match(/^# (.+)$/m) ?? [];
          if (!title) throw new Error(`${file} に見出しがありません`);
          const body = source
            .replace(/^---\n[\s\S]*?\n---\n/, "")
            .replace(/^# .+\n/m, "")
            .replace(
              /\]\((?:references\/)?([\w-]+)\.md(#[^)]*)?\)/g,
              (_, name: string, hash = "") => {
                const slug = guideSlug(`${name}.md`);
                if (!slugs.has(slug))
                  throw new Error(`${file} のリンク先 ${name}.md がありません`);
                return `](${page(slug)}${hash})`;
              },
            );
          store.set({
            id,
            data: await parseData({ id, data: { title } }),
            body,
            rendered: await renderMarkdown(body),
            digest: generateDigest(source),
          });
        }
      },
    },
  }),
};
