import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "./api.js";
import type { Belongings } from "./play-panels.js";

// 「出さない」と分かった申請。後で読めなくなっても、不明とは出さない。
const hidden = new Set<string>();

// 受領を承認する前に、本人の空き枠と追加で必要な枠を並べる（#1863）。申請か持ち物が変わった時だけ読み直す。
export function ReceivingSlots({
  world,
  actor,
  application,
  belongings,
}: {
  world: string;
  actor: string;
  application: string;
  belongings: z.infer<typeof Belongings> | undefined;
}) {
  const { data, error } = useQuery({
    queryKey: [
      "receiving-slots",
      world,
      actor,
      application,
      belongings?.items,
      belongings?.capacity,
      belongings?.storages,
    ],
    queryFn: async ({ signal }) => {
      const { slots } = (
        await api.GET("/api/worlds/{id}/receiving-slots", {
          params: {
            path: { id: world },
            query: { actorId: actor, applicationId: application },
          },
          signal,
        })
      ).data!;
      if (!slots.length) hidden.add(application);
      return slots;
    },
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const slots = error ? [{ free: null, needed: null }] : data;
  if (!slots?.length || (slots[0]!.free === null && hidden.has(application)))
    return null;
  return (
    <div>
      {slots.map(({ storage, free, needed }, index) => (
        <p key={index}>
          {storage && `保管先「${storage}」の`}空き枠 {free ?? "不明"}
          ／追加で必要な枠 {needed ?? "不明"}
        </p>
      ))}
      <p className="muted">
        中に物が入っている場合、その分は別に枠が要る見積もりです。枠の予約や、受け取りの成立を保証するものではありません。
      </p>
    </div>
  );
}
