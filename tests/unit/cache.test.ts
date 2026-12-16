import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import {
  preparePrompt,
  stablePrefix,
} from "../../packages/server/src/llm/prompt.js";
import {
  environmentPrompt,
  measureDiceMaterials,
  prepareDicePrompt,
} from "../../packages/server/src/llm/dice-prompt.js";
import {
  cacheMessages,
  geminiCachePlan,
  renderCachedPrompt,
} from "../../packages/server/src/llm/cache.js";

const prepare = (action: string, history: unknown[] = []) =>
  preparePrompt(
    [
      { role: "system", content: "JSONで返す共通の指示" },
      {
        role: "user",
        content: JSON.stringify({
          background: { facts: ["同じ背景"] },
          sceneHistory: history,
          request: { action },
          responseSchema: { type: "object" },
        }),
      },
    ],
    false,
    false,
    false,
  );

test("同じ境界計画を3社へ変換し、動的な入力の後ろへ書込境界を置かない", () => {
  const prompt = prepare("最初の問い"),
    messages = cacheMessages(prompt);
  expect(
    messages.flatMap((m) => m.content).filter((b) => b.cacheBoundary).length,
  ).toBeLessThanOrEqual(4);
  expect(messages.at(-1)!.content.at(-1)).not.toHaveProperty("cacheBoundary");
  const anthropic = renderCachedPrompt(
    prompt,
    "anthropic",
    "messages",
    "claude-sonnet-5-5",
  );
  expect(JSON.stringify(anthropic)).toContain("cache_control");
  for (const api of ["responses", "chat-completions"] as const) {
    const openai = renderCachedPrompt(prompt, "openai", api, "gpt-6.1-terra");
    expect(openai).toMatchObject({
      prompt_cache_options: { mode: "explicit", ttl: "30m" },
    });
    expect(JSON.stringify(openai)).toContain("prompt_cache_breakpoint");
    expect(JSON.stringify(openai)).not.toContain("cacheBoundary");
  }
  expect(
    renderCachedPrompt(prompt, "openai", "responses", "gpt-5.5"),
  ).not.toHaveProperty("prompt_cache_options");
});

test("Geminiは履歴と現在の問いが増えても同じ背景を再利用し、内容を落とさない", () => {
  const first = geminiCachePlan(prepare("最初の問い"));
  const next = geminiCachePlan(prepare("次の問い", [{ text: "起きた出来事" }]));
  expect(next.prefix).toEqual(first.prefix);
  expect(JSON.stringify(first.prefix)).not.toContain("最初の問い");
  expect(JSON.stringify(next.tail)).toContain("起きた出来事");
  const original = cacheMessages(prepare("最初の問い"))
    .at(-1)!
    .content.map((b) => b.text)
    .join("");
  expect(
    first.prefix.contents
      .map((c) => c.parts.map((p) => p.text).join(""))
      .join("") + first.tail.map((m) => m.content).join(""),
  ).toBe(original);
});

test("技能を追加しても以前の技能の境界を再利用でき、判定に渡す本文は同じ", () => {
  const skills = Array.from({ length: 29 }, (_, index) => ({
    id: `skill-${index}`,
    text: "応用できる条件と手順。".repeat(15),
    basis: "記録に基づいて習得した",
    since: index,
    ...(index === 0 ? { name: "あとから付けた呼称" } : {}),
  }));
  const skillInput = (length: number) =>
    cacheMessages(
      prepareDicePrompt(
        [
          { role: "system", content: "判定の指示" },
          {
            role: "user",
            content: JSON.stringify({
              premise: "世界の前提",
              actor: "actor",
              text: "技能を使う",
              nodes: [
                {
                  node: { id: "actor" },
                  belongings: {
                    items: [],
                    storages: [],
                    skills: skills.slice(0, length),
                  },
                },
              ],
            }),
          },
        ],
        true,
      )!,
    );
  const contents = (length: number) => skillInput(length).at(-1)!.content;
  const first = contents(4),
    appended = contents(12);
  expect(first.filter(({ cacheBoundary }) => cacheBoundary)).toHaveLength(2);
  expect(first[0]?.text).not.toContain('"id":"skill-1"');
  expect(appended.slice(0, 2)).toEqual(first.slice(0, 2));
  expect(appended[2]?.cacheBoundary).toBe(true);
  expect(appended.filter(({ cacheBoundary }) => cacheBoundary)).toHaveLength(3);
  expect(appended.at(-1)).not.toHaveProperty("cacheBoundary");
  expect(appended[0]?.text).toContain('"name":"あとから付けた呼称"');
  const [prefix, current] = appended
    .map(({ text }) => text)
    .join("")
    .split("\n");
  expect(JSON.parse(prefix!)).toEqual({
    premise: "世界の前提",
    actor: "actor",
    actorSkills: skills.slice(0, 12),
  });
  expect(JSON.parse(current!)).toMatchObject({ text: "技能を使う" });
  expect(skillInput(12)[0]!.content[0]?.cacheBoundary).toBe(true);
  const long = contents(29);
  expect(long.slice(0, 3)).toEqual(contents(28).slice(0, 3));
  expect(long.filter(({ cacheBoundary }) => cacheBoundary)).toHaveLength(4);
});

test("環境の有無で生成判定の共通指示を変えず、今回の環境を判定に渡す", () => {
  const environment = { text: "雨", place: { name: "工房" } };
  const prepare = (present: boolean) =>
    prepareDicePrompt(
      [
        {
          role: "system",
          content: (present ? environmentPrompt : "") + "判定する",
        },
        {
          role: "user",
          content: JSON.stringify({
            nodes: [],
            ...(present && { environment }),
          }),
        },
      ],
      true,
    )!;
  const withEnvironment = prepare(true),
    plain = prepare(false);
  expect(withEnvironment.system).toEqual(plain.system);
  expect(plain.system[0]?.text).toContain("environmentがあるとき");
  expect(
    JSON.parse(String(withEnvironment.messages[0]?.content)).environment,
  ).toEqual(environment);
  expect(JSON.parse(String(plain.messages[0]?.content))).not.toHaveProperty(
    "environment",
  );
});

test("対抗の選別で資料量を測る形でも、技能の正式名・根拠と地面の物品を区別できる", () => {
  const basis = "同じ修練記録に基づいて引き継いだ技能";
  const prompt = prepareDicePrompt(
    [
      {
        role: "user",
        content: JSON.stringify({
          actor: "attacker",
          action: "相手を押さえる",
          materials: ["attacker", "defender"].map((id) => ({
            node: { id },
            belongings: {
              items:
                id === "attacker"
                  ? [
                      {
                        id: "nearby",
                        label: "縄",
                        basis: null,
                        since: 0,
                        ground: true,
                      },
                    ]
                  : [
                      {
                        id: "horn",
                        label: "角笛",
                        basis: "角笛を手に取る",
                        since: 5,
                        origin: { basis: "魔獣を呼ぶ角笛。" },
                      },
                    ],
              skills: [
                {
                  id: id + "-skill",
                  text: "姿勢を保つ",
                  basis,
                  since: 0,
                  ...(id === "defender" ? { name: "揺らがぬ構え" } : {}),
                },
              ],
              storages: [],
            },
          })),
        }),
      },
    ],
    false,
  )!;
  expect(JSON.parse(String(prompt.messages[0]!.content))).toMatchObject({
    basisDictionary: [basis],
    groundItems: ["nearby"],
    materials: [
      { belongings: { skills: [["attacker-skill", "姿勢を保つ", 0, 0]] } },
      {
        belongings: {
          // 出し入れで今の経緯が替わった品は、成立時の経緯を先に並べる。
          items: [["horn", "角笛", "魔獣を呼ぶ角笛。\n角笛を手に取る", 5]],
          skills: [["defender-skill", "姿勢を保つ", 0, 0, "揺らがぬ構え"]],
        },
      },
    ],
  });
  expect(prompt.system[0]?.text).toContain("成立時点,名称(任意)");
});

test("判定根拠の候補にある物品IDは申請者が指定した材料として扱わない", () => {
  const prompt = prepareDicePrompt(
    [
      {
        role: "user",
        content: JSON.stringify({
          actor: "actor",
          proposals: [
            { text: "箱を作る", learningReferences: ["item:hammer"] },
          ],
          nodes: [
            {
              node: { id: "actor" },
              belongings: {
                items: [
                  {
                    id: "hammer",
                    label: "木槌",
                    basis: "先代から譲り受けた",
                    since: 0,
                  },
                ],
                storages: [],
                skills: [],
              },
            },
          ],
        }),
      },
    ],
    false,
  )!;
  expect(prompt.messages[0]!.content).toContain('"item:hammer"');
  expect(prompt.messages[0]!.content).not.toContain("先代から譲り受けた");
});

test("資料の計測は重複した根拠とキャッシュ部分を含む実際の送信本文から申請だけを除く", () => {
  const base = {
    premise: "海の近く",
    actor: "actor",
    text: "道具で木を削る。".repeat(100),
  };
  const skill = {
    id: "skill",
    text: "木目を読んで削る技能。".repeat(70),
    basis: "長い修練を受けて習得した。",
    since: 2,
  };
  const item = {
    id: "tool",
    label: "道具",
    basis: "長く使ってきた道具。".repeat(10),
    since: 3,
    ground: true,
  };
  const input = {
    role: "user" as const,
    content: JSON.stringify({
      ...base,
      nodes: [
        {
          node: { id: "actor" },
          belongings: {
            items: [item, { ...item, id: "tool2" }],
            storages: [],
            skills: [skill],
          },
        },
      ],
      consumable: [item, { ...item, id: "tool2" }],
    }),
  };
  for (const cache of [false, true]) {
    const prompt = prepareDicePrompt([input], cache)!;
    const wire = cacheMessages(prompt).find(
      ({ role }) => role === "user",
    )!.content;
    expect(wire.length).toBe(cache ? 2 : 1);
    expect(wire.at(-1)!.text).toContain('"basisDictionary"');
    const length = Buffer.byteLength(wire.map(({ text }) => text).join(""));
    expect(measureDiceMaterials(input, cache)).toBe(
      length - Buffer.byteLength(JSON.stringify(base)),
    );
  }
});

test("経験の要求IDは、申請が指したものだけを申請と同じ書き方で送る", () => {
  const [full, short, other] = [
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222",
    "33333333-3333-4333-8333-333333333333",
  ] as const;
  const hash =
    "@" + createHash("sha256").update(short).digest("hex").slice(0, 8);
  const prompt = prepareDicePrompt(
    [
      {
        role: "user",
        content: JSON.stringify({
          actor: "a",
          text: `対抗申請 ${full} と ${hash} の実戦を型にする`,
          nodes: [
            ...[full, short, other].map((experienceRequest) => ({
              node: { id: "event" },
              experiencedBy: "a",
              experienceRequest,
            })),
            { node: { id: "a" } },
          ],
        }),
      },
    ],
    false,
  )!;
  const { nodes } = JSON.parse(String(prompt.messages[0]!.content)) as {
    nodes: { experienceRequest?: string }[];
  };
  expect(nodes.map((row) => row.experienceRequest)).toEqual([
    full,
    hash,
    undefined,
    undefined,
  ]);
});

test("本文の先頭に固定部分を示した入力は、その末尾を書込境界にし、本文は変えない", () => {
  const fixed = { commandSchema: { type: "object" } };
  const content = JSON.stringify({ ...fixed, actorId: "a" });
  const rendered = renderCachedPrompt(
    preparePrompt([
      { role: "system", content: "指示" },
      {
        role: "user",
        content,
        [stablePrefix]: JSON.stringify(fixed).length - 1,
      },
    ]),
    "anthropic",
    "messages",
    "claude-haiku-5-5",
  ) as { messages: { content: { text: string; cache_control?: unknown }[] }[] };
  const blocks = rendered.messages[0]!.content;
  expect(blocks.map((b) => b.text).join("")).toBe(content);
  expect(blocks.map((b) => !!b.cache_control)).toEqual([true, false]);
  expect(blocks[0]!.text).toBe('{"commandSchema":{"type":"object"}');
});
