import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { connectDatabases } from "@gestaloka/server";
import { LlmClient } from "@gestaloka/server/llm";
import { WorldAgent } from "@gestaloka/server/agent";
import { WorldBuilder } from "@gestaloka/server/build";
import { WorldConstruction } from "@gestaloka/server/construction";
import { modelEnvironment, approvedTransport } from "./model.js";

export async function fixtureRuntime(
  scope = process.env.E2E_SCOPE,
  transform?: (
    content: unknown,
    user: Record<string, unknown>,
    messages: { role: string; content: string }[],
  ) => unknown,
  supplied?: ReturnType<typeof connectDatabases>,
): Promise<{
  databases: ReturnType<typeof connectDatabases>;
  runtime: WorldConstruction;
}> {
  if (!scope) throw new Error("E2E_SCOPEが必要です");
  const databases = supplied ?? connectDatabases();
  await databases.verify();
  databases.queue.on("error", console.error);
  await databases.queue.start();
  let sequence = 0;
  const model = new LlmClient(
    databases.postgres,
    modelEnvironment(`e2e-${scope}`),
    approvedTransport(async (_url, options) => {
      await delay(100);
      const input = JSON.parse(String(options?.body));
      const user = JSON.parse(
        input.messages.find(
          (message: { role: string }) => message.role === "user",
        ).content,
      );
      const empty = () => ({
        nodes: [],
        edges: [],
        revisions: [],
        endEdges: [],
      });
      let content: unknown;
      if (user.mode && user.requirements && user.keeper) {
        content = {
          accepted: !user.description.includes("月を持って来る"),
          reason: user.description.includes("月を持って来る")
            ? "月はこの材料から運べません"
            : "場所と材料から実現できます",
          ...(user.building || user.installation
            ? { storageLimitSlots: 150 }
            : {}),
        };
      } else if (user.applicantDescription && user.experiences) {
        content = {
          description: "観測小屋に暮らす動物",
          memory: "小屋で観察者の声を聞いた。",
        };
      } else if (
        user.allowApply !== undefined ||
        input.messages[0]?.content.includes(
          "新しいノード・エッジを作成する申請の成否を決めるダイス設定",
        ) ||
        input.messages[0]?.content.includes("申請した変更を審査する。")
      ) {
        // 既定の3d6で選べる最大の目標値。
        const dice = (proposal: Record<string, unknown>) => ({
          successThrough: 17,
          thresholdBasis: "必要な材料と作業の手順がそろっている。",
          ...(typeof user.stateTarget === "string"
            ? {
                performed: "申請した行為が成立した。",
                ops: [
                  {
                    op: "describe",
                    target: user.stateTarget,
                    text: (proposal.changes as { nodes: { text: string }[] })
                      .nodes[0]!.text,
                  },
                ],
              }
            : {}),
          ...(input.messages[0]?.content.includes("行為をperformedに返す") &&
          typeof user.stateTarget !== "string"
            ? { performed: "申請された本人の行為が成立した。" }
            : {}),
          ...(Array.isArray(proposal.declaredMaterials)
            ? {
                requiredMaterials: proposal.declaredMaterials.map(
                  ({ id, count }) => ({ id, count }),
                ),
              }
            : {}),
          ...(Array.isArray(proposal.storageIds)
            ? {
                ops: proposal.storageIds.map((id) => ({
                  op: "revise",
                  id,
                  limitSlots: 150,
                })),
              }
            : {}),
        });
        content = Array.isArray(user.proposals)
          ? { settings: user.proposals.map(dice) }
          : dice(user);
      } else if (user.initialPrompt) {
        const actor = randomUUID(),
          place = randomUUID(),
          state = randomUUID();
        content = {
          playerId: actor,
          rootIds: [place],
          report: "INITIAL_ADMIN_ONLY",
          changes: {
            ...empty(),
            nodes: [
              { id: actor, kind: "existence", text: "PRIVATE_TRIAL" },
              { id: place, kind: "existence", text: "PRIVATE_PLACE" },
              { id: state, kind: "script", text: "この場所に属する" },
            ],
            edges: [
              {
                id: randomUUID(),
                kind: "status",
                role: "content",
                source: actor,
                target: state,
                text: "location",
                period: { from: 0 },
              },
              {
                id: randomUUID(),
                kind: "status",
                role: "about",
                source: state,
                target: place,
                text: "direct-place",
                period: { from: 0 },
              },
              {
                id: randomUUID(),
                kind: "see",
                source: actor,
                target: place,
                text: "試遊の主体だけが知覚したこと",
                period: { from: 0 },
              },
            ],
          },
        };
      } else if (
        user.responseSchema?.oneOf?.some(
          (s: { properties?: { type?: { const?: string } } }) =>
            s.properties?.type?.const === "selection",
        )
      ) {
        const reads = input.messages
            .filter((m: { role: string }) => m.role === "user")
            .map((m: { content: string }) => JSON.parse(m.content)),
          scripts = [
            ...new Set<string>(
              (user.initialContext ?? []).flatMap(
                (c: {
                  result?: {
                    stateSubjects?: { role?: string; source: string }[];
                  };
                }) =>
                  c.result?.stateSubjects
                    ?.filter((e) => e.role === "about")
                    .map((e) => e.source) ?? [],
              ),
            ),
          ],
          queried = reads.some((r: { requests?: { kind: string }[] }) =>
            r.requests?.some((q) => q.kind === "node"),
          );
        content =
          scripts.length && !queried
            ? {
                type: "query",
                requests: scripts.map((id) => ({ kind: "node", id })),
              }
            : {
                type: "selection",
                candidates: [
                  ...new Set<string>(
                    reads.flatMap(
                      (r: { controlledActorIds?: string[] }) =>
                        r.controlledActorIds ?? [],
                    ),
                  ),
                ].filter((id) => id !== user.request.actorId),
                mergeInto: null,
              };
      } else if (
        user.responseSchema?.oneOf?.some(
          (s: { properties?: { type?: { const?: string } } }) =>
            s.properties?.type?.const === "background",
        )
      ) {
        const participants = user.acceptedPlayerIds ?? [user.request.actorId];
        content = {
          type: "background",
          synopsis: "村の道に出て、周囲を確かめられる場面です。",
          participants,
          facts: [
            {
              subjectId: user.request.actorId,
              text: "村の道に立っている",
              aboutIds: [
                user.request.rootIds.find(
                  (id: string) => id !== user.request.actorId,
                ),
              ],
            },
          ],
          perceptions: participants.map((observerId: string) => ({
            observerId,
            text: "道の先の様子が見える",
            sourceIds: [
              user.request.rootIds.find(
                (id: string) => id !== user.request.actorId,
              ),
            ],
          })),
          unknowns: [],
        };
      } else if (user.background) {
        const actor = user.request.controlledActorId,
          leaving = user.request.leavingActorIds?.includes(actor),
          receivers = [
            ...new Set<string>([
              ...(user.request.playerActorIds ?? [actor]),
              ...(user.request.intentions.some(
                (i: { actionText: string }) =>
                  i.actionText === "同席者へ声をかける",
              )
                ? (user.otherPlayers ?? [])
                    .map((p: { actorId: string }) => p.actorId)
                    .filter(
                      (id: string) => !user.sleepingPlayerIds.includes(id),
                    )
                : []),
            ]),
          ].filter(
            (id: string) => !(user.request.departedActorIds ?? []).includes(id),
          ),
          text = `公開された経験 ${++sequence}`;
        content = {
          type: "scene",
          ...(leaving
            ? { departures: [{ actorId: actor, eventIndex: 0 }] }
            : {}),
          events: [
            {
              actorId: actor,
              text: leaving ? "本人が場を離れた" : "周囲を見渡して確かめた",
              receipts: receivers.map((observerId: string) => ({
                observerId,
                text,
              })),
            },
          ],
          decisions: { [actor]: "decide" },
          newDecisions: [],
        };
      } else if (user.confirmed) {
        content = {
          text: "周囲の景色を確認しました。このシーンで見たことが記録に残りました。",
        };
      } else if (input.messages[0]?.content.includes("observation:文字列")) {
        content = {
          successThrough: 17,
          thresholdBasis: "申請の手順で対象を調べられる。",
          observation: "対象の表面に細い傷が見えた。",
        };
      } else if (user.observerId) content = { actionText: "周囲を見渡す" };
      else {
        const request = user.request,
          until = request.until ?? request.at + 1000;
        const result = {
          type: "propose",
          changes: empty(),
          summary: "INTERNAL_GM_ONLY",
          resolvedUntil: until,
          wakeups: [] as unknown[],
        };
        if (request.phase === "participant") {
          const actor = randomUUID(),
            state = randomUUID(),
            place = request.rootIds[0];
          content = {
            ...result,
            newParticipantId: actor,
            changes: {
              ...empty(),
              nodes: [
                { id: actor, kind: "existence", text: "参加した村民" },
                { id: state, kind: "script", text: "ここに暮らす" },
              ],
              edges: [
                {
                  id: randomUUID(),
                  kind: "status",
                  role: "content",
                  source: actor,
                  target: state,
                  period: { from: request.at },
                },
                {
                  id: randomUUID(),
                  kind: "status",
                  role: "about",
                  source: state,
                  target: place,
                  period: { from: request.at },
                },
                {
                  id: randomUUID(),
                  kind: "see",
                  source: actor,
                  target: place,
                  text: "あなたが初めて知覚した景色",
                  period: { from: request.at },
                },
                ...Array.from({ length: 300 }, (_, index) => ({
                  id: randomUUID(),
                  kind: "see",
                  source: actor,
                  target: place,
                  text: `過去の観測 ${index}\n\n${"見えたことを記録した。".repeat((index % 4) + 1)}`,
                  period: { from: Math.max(0, request.at - index - 1) },
                })),
              ],
            },
          };
        } else if (
          request.controlledActorId &&
          request.phase !== "observation"
        ) {
          const actor = request.controlledActorId;
          content = {
            ...result,
            changes: {
              ...empty(),
              edges: [
                {
                  id: randomUUID(),
                  kind: "see",
                  source: actor,
                  target: actor,
                  text: `公開された経験 ${++sequence}`,
                  period: { from: request.at, until },
                },
              ],
            },
            wakeups: [{ actorId: actor, at: until + 1, mode: "intent" }],
          };
        } else content = result;
        const proposal = content as typeof result;
        content = {
          ...proposal,
          settledIntentions: (request.intentions ?? [])
            .filter(
              (intent: { actorId: string }) =>
                !proposal.wakeups.some(
                  (wakeup) =>
                    (wakeup as { actorId: string }).actorId === intent.actorId,
                ),
            )
            .map((intent: { actorId: string }) => ({
              actorId: intent.actorId,
              reason: "試験で指定した意図の処理を終了した",
            })),
        };
      }
      content = (await transform?.(content, user, input.messages)) ?? content;
      return new Response(
        JSON.stringify({
          id: randomUUID(),
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify(content),
                reasoning_content: "PRIVATE_REASONING",
              },
            },
          ],
          usage: {
            prompt_tokens: 1,
            completion_tokens: 1,
            prompt_cache_hit_tokens: 0,
            prompt_cache_miss_tokens: 1,
          },
        }),
      );
    }),
  );
  const runtime = new WorldConstruction(
    new WorldBuilder(
      databases.postgres,
      databases.graph,
      databases.checkpointer,
      model,
    ),
    new WorldAgent(
      databases.postgres,
      databases.graph,
      databases.checkpointer,
      model,
    ),
    databases.queue,
    `e2e-${scope}`,
  );
  await runtime.setup();
  return { databases, runtime };
}
