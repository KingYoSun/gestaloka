import { GoogleAuth } from "google-auth-library";
import { z } from "zod";

export const museEmber = "meta/muse-ember";
export const vertexMuseId = "muse-ember-1.0";
export const vertexLongContext = { threshold: 200_000, multiplier: 3 };

export function vertexMuse(env: NodeJS.ProcessEnv) {
  if (!env.LLM_NPC_VERTEX_PROJECT?.trim()) return;
  if (env.LLM_NPC_MODEL !== museEmber || env.LLM_NPC_BASE_URL?.trim())
    throw new Error(
      "LLM_NPC_VERTEX_PROJECTにはLLM_NPC_MODEL=meta/muse-emberを指定し、LLM_NPC_BASE_URLは空欄にしてください",
    );
  const project = z
    .string()
    .regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/)
    .parse(env.LLM_NPC_VERTEX_PROJECT.trim());
  const auth = new GoogleAuth({
    projectId: project,
    scopes: ["https://www.googleapis.com/auth/cloud-platform"],
  });
  return {
    project,
    baseUrl: `https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/publishers/meta/v1`,
    async accessToken() {
      const token = await auth.getAccessToken();
      if (!token)
        throw new Error(
          "Vertex AIのアプリケーションデフォルト認証情報を取得できません",
        );
      return token;
    },
  };
}
