# syntax=docker/dockerfile:1.7
# Krikbuzz API image (plan §18.2). Build from the repository root:
#   docker build -f apps/api/Dockerfile -t krikbuzz-api:<sha> .

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo

# Dependencies are fetched from the lockfile alone, so this layer caches across source edits.
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml .npmrc package.json ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm fetch

FROM deps AS build
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --offline --frozen-lockfile --ignore-scripts
RUN pnpm --filter @krikbuzz/shared build \
 && pnpm --filter @krikbuzz/web build \
 && pnpm --filter @krikbuzz/api build
# Production dependencies only, with the built shared package injected.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm --filter @krikbuzz/api deploy --prod --legacy --ignore-scripts /out

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 PUBLIC_DIR=/app/public
WORKDIR /app
COPY --from=build --chown=node:node /out ./
COPY --from=build --chown=node:node /repo/apps/web/dist ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=4s --start-period=20s --retries=3 \
  CMD ["node", "dist/healthcheck.js"]
CMD ["node", "dist/server.js"]
