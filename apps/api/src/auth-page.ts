import type { FastifyReply } from "fastify";
import type { Operations } from "@gestaloka/server/operations";

export const escapeHtml = (text: unknown) =>
  String(text).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

export function supportUrl() {
  const url = process.env.SUPPORT_URL?.trim();
  return url && /^https?:\/\//i.test(url) ? url : undefined;
}

/** GA4の測定ID。未設定や形式の違う値では、解析を使わない。 */
export function analyticsId() {
  const id = process.env.GA_MEASUREMENT_ID?.trim();
  return id && /^G-[A-Z0-9]+$/.test(id) ? id : undefined;
}

export function supportLink() {
  const url = supportUrl();
  return url ? `<p><a href="${escapeHtml(url)}">お問い合わせ</a></p>` : "";
}

/** 招待待ちを受け付けている世界があるときだけ、案内へのリンクを返す。 */
export async function waitlistLink(operations?: Operations, worldId?: string) {
  return (await operations?.waitlists(worldId))?.length
    ? `<p><a href="/auth/waitlist${worldId ? `?world=${worldId}` : ""}">招待待ちの案内を見る</a></p>`
    : "";
}

export async function invitationProblemBody(
  operations: Operations,
  { text, worldId }: { text: string; worldId?: string | null | undefined },
) {
  return `<p role="alert">${escapeHtml(text)}</p>${worldId ? await waitlistLink(operations, worldId) : ""}`;
}

export function authPage(
  reply: FastifyReply,
  title: string,
  body: string,
  formOrigin = "'self'",
) {
  reply.header(
    "Content-Security-Policy",
    `default-src 'none'; img-src 'self'; style-src 'self'; form-action ${formOrigin}; base-uri 'none'; frame-ancestors 'none'`,
  );
  return reply
    .type("text/html")
    .send(
      `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} — GESTALOKA</title><link rel="stylesheet" href="/auth/style.css"></head><body><main><p>GESTALOKA</p><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`,
    );
}

export const authStyle = `:root { --cream: #f2eadf; --paper: #f8f2e8; --navy: #0b2034; --gold: #c6922e; --focus: #7bcfd0; }
body { margin: 0; background: var(--cream); color: var(--navy); font: 16px/1.7 "Helvetica Neue", "Hiragino Sans", Arial, "Noto Sans JP", Meiryo, sans-serif; }
main { max-width: 720px; margin: 48px auto; padding: 24px; }
form { display: flex; flex-wrap: wrap; gap: 16px; margin-top: 24px; }
form:has(input[type=password]) { display: grid; max-width: 26rem; }
form:has(input[type=password]) label { display: grid; }
form:has(input[type=password]) input { box-sizing: border-box; min-width: 0; padding: 8px; font: inherit; }
button { padding: 12px 24px; border: 1px solid var(--gold); border-radius: 8px; background: var(--paper); color: var(--navy); font: inherit; cursor: pointer; }
button:first-of-type { background: var(--gold); }
button:focus-visible, a:focus-visible { outline: 3px solid var(--focus); outline-offset: 4px; }
a { color: var(--navy); }
.legal-edition { display: flex; flex-wrap: wrap; gap: .25rem 1.5rem; font-size: .875rem; overflow-wrap: anywhere; }
.legal-scroll { max-height: min(42vh, 25rem); overflow-y: auto; scrollbar-gutter: stable; padding: 0 1.25rem; border: 1px solid #a99b87; border-radius: 8px; background: var(--paper); }
.legal-scroll:focus-visible, input:focus-visible { outline: 3px solid var(--navy); outline-offset: 2px; }
.legal-scroll h3 { font-size: 1rem; }
.commerce dt { margin-top: 1rem; font-weight: 700; }
.commerce dd { margin: 0; white-space: pre-line; overflow-wrap: anywhere; }
.legal-form { flex-direction: column; align-items: flex-start; }
@media (max-width: 640px) { main { margin: 24px auto; padding: 16px; } }`;
