FROM node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS base
WORKDIR /app

FROM base AS toolchain
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl zstd
COPY proofs/lean-toolchain proofs/
COPY scripts/install-lean.sh scripts/
RUN sh scripts/install-lean.sh /opt/lean
ENV LEAN_HOME=/opt/lean

FROM toolchain AS lean
COPY proofs/World.lean proofs/Judgment.lean proofs/Receipt.lean proofs/Graph.lean proofs/Rules.lean proofs/Engine.lean proofs/
COPY scripts/build-lean.mjs scripts/
RUN node scripts/build-lean.mjs

FROM base AS native
COPY --from=lean /app/packages/server/dist/lean packages/server/dist/lean
RUN packages/server/dist/lean/engine </dev/null

FROM base AS build
RUN corepack enable && corepack prepare pnpm@12.23.0 --activate
COPY . .
RUN pnpm install --frozen-lockfile
COPY --from=native /app/packages/server/dist/lean packages/server/dist/lean
ARG VITE_USER_APP_URL
ARG VITE_ADMIN_APP_URL
ARG VITE_DISCORD_INVITE_URL
RUN pnpm build
RUN mkdir -p /runtime /player-cli-releases && chown node:node /runtime /player-cli-releases

FROM build AS server
# ADR-174: 作品のカードに日本語を描く。
RUN apt-get update && apt-get install -y --no-install-recommends fontconfig fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
ARG GESTALOKA_SOURCE_REVISION
ENV GESTALOKA_SOURCE_REVISION=${GESTALOKA_SOURCE_REVISION}
USER node
CMD ["node", "apps/api/dist/main.js"]

FROM caddy:2.11.9@sha256:4851e54a46b206517c574821bb5cc67f170d2156041e9fbc4c9193b45e84a75b AS web
COPY --from=build /app/apps/web/dist /srv/user
COPY --from=build /app/apps/admin/dist /srv/admin
COPY --from=build /app/apps/docs/dist /srv/docs

FROM docker:29-cli@sha256:4e60c31615e83523afbb59773b25d055c0da9edcd5f80a4c6a6eebad49de1a25 AS docker-cli
FROM build AS controller
RUN apt-get update && apt-get install -y --no-install-recommends btrfs-progs && rm -rf /var/lib/apt/lists/*
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
CMD ["node", "infra/production/controller.mjs"]
