# Multi-stage Dockerfile for @forge/core, and the web (packages/web-v2) it serves.
# BUILD CONTEXT: repo root so pnpm workspace can resolve `workspace:*`
# dependencies (e.g. `@forge/observability`). Build with:
#   docker build -f packages/core/Dockerfile .
# Compose wires this via `context: .` + `dockerfile: packages/core/Dockerfile`.

# Node 24: its AsyncLocalStorage keeps its context in AsyncContextFrame and installs no promise hook,
# where Node 22's tagged every promise core made (ISS-2301). The runtime stage takes the same Node and
# proves it as it is built (`dist/integrations/sentry/promise-hook-probe.js`).
FROM node:24-alpine AS base
RUN corepack enable && corepack prepare pnpm@9 --activate
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

# ----- Build stage: install full workspace + compile core -----
FROM base AS build
WORKDIR /repo
COPY .npmrc pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages ./packages
RUN --mount=type=cache,id=pnpm,target=/pnpm/store,sharing=locked \
    pnpm install --frozen-lockfile --filter @forge/core... --filter web-v2... --filter @forge/argument-tree...
# What's new reads the CHANGELOG.md of the build it runs in: core's build parses it and refuses
# a section it cannot read by file, version and line, and the runtime stage ships it beside dist/.
COPY CHANGELOG.md ./CHANGELOG.md
# Core and the workspace packages it declares, in the order the manifests declare: pnpm finishes
# @forge/observability and @forge/contracts before it starts core (ISS-137).
RUN pnpm --filter "@forge/core..." build
# The argument tree toolset this release carries as one file named by its version, with its sha256
# (packages/argument-tree/scripts/bundle.mjs); core serves both at /api/argument-tree.
RUN pnpm --filter @forge/argument-tree build
# The contract differ (ISS-20): the oasdiff release core is pinned to, its sha256
# checked against the pin in src/ecosystem/contract/oasdiff.ts. A land on a
# deployed branch is refused by name, never measured by something else, when the
# runtime finds no binary of that version at /usr/local/bin/oasdiff.
RUN node packages/core/dist/ecosystem/contract/oasdiff-fetch.js /oasdiff
# The web: a Vite build of packages/web-v2 that core serves from WEB_DIST_DIR (src/web-host). Vite
# inlines VITE_* into the bundle, so they are build args. The web calls core on its own origin
# (`/api`, `/ws`), so no API URL is baked in.
ARG VITE_SENTRY_DSN=
ARG VITE_WS_URL=
ARG WEB_V2_BASE_PATH=
ARG SOURCE_COMMIT=
RUN VITE_SENTRY_DSN=$VITE_SENTRY_DSN VITE_WS_URL=$VITE_WS_URL WEB_V2_BASE_PATH=$WEB_V2_BASE_PATH \
    VITE_SOURCE_COMMIT=$SOURCE_COMMIT pnpm --filter web-v2 build
# `pnpm deploy` materialises a self-contained app at /prod/core with
# zero workspace symlinks — every dependency is a real install. The
# runtime stage just copies that directory and runs node. Honors the
# `files` field in packages/core/package.json so only dist + skills +
# drizzle + public + contracts ship (contracts/ is what GET /api/openapi.json
# and GET /api/mcp-tools.json serve, byte for byte).
# The root's patchedDependencies patch web-v2's packages, which core's deploy never installs, and
# pnpm 9 refuses a patch it did not apply (ERR_PNPM_PATCH_NOT_APPLIED). It reads the allowance only
# from the root manifest, so it is written here, for this step: the install above stays strict.
RUN node -e "const fs=require('fs');const m=JSON.parse(fs.readFileSync('package.json','utf8'));m.pnpm.allowNonAppliedPatches=true;fs.writeFileSync('package.json',JSON.stringify(m,null,2)+'\n')" \
    && pnpm deploy --filter=@forge/core --prod /prod/core
# pnpm 9 deploy drops patchedDependencies, so the one core's install applies (postgres's null-socket
# write, ISS-2050) is applied to the deployed copy here; a postgres that no longer takes it fails the build.
RUN apk add --no-cache patch \
    && patch -p1 -d /prod/core/node_modules/postgres < packages/core/patches/postgres@3.4.9.patch \
    && grep -q "socket === null" /prod/core/node_modules/postgres/src/connection.js

# ----- Runtime stage: minimal node + the deployed app -----
FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Core holds no git client and no deploy key: both live on the runner (repo_cred.rs), and nothing
# in core's own code shells out to git or ssh. They stay installed for the `forge` CLI the
# assistant runs (assistant/tools/forge-cli.ts) until it is shown not to need them (ISS-936).
RUN apk add --no-cache openssh-keygen openssh-client git

COPY --from=build /prod/core ./
COPY --from=build /repo/CHANGELOG.md ./CHANGELOG.md
COPY --from=build /oasdiff/oasdiff /usr/local/bin/oasdiff
COPY --from=build /repo/packages/web-v2/dist ./web
ENV WEB_DIST_DIR=/app/web
COPY --from=build /repo/packages/argument-tree/dist ./argument-tree
ENV ARGUMENT_TREE_DIR=/app/argument-tree
# A runtime whose Node tags every promise with an async id once an AsyncLocalStorage runs is refused
# here by name (RUNTIME_PROMISE_HOOK), in the image's own Node, before it ships (ISS-2301).
RUN node dist/integrations/sentry/promise-hook-probe.js
# NOTE: the repo `docs/` tree is INTERNAL engineering documentation and is
# deliberately NOT shipped here or served to users. End-user product docs live
# in packages/web-v2/content/help and are bundled into the web build above.

ARG SOURCE_COMMIT=
ENV SOURCE_COMMIT=$SOURCE_COMMIT

EXPOSE 8080

# --start-interval: while it starts, core is probed every second, so a ready one reads healthy
# (and Traefik routes to it) within a second instead of after the 10 s interval (ISS-1022).
# Docker Engine 25+; the compose files declare the same for the core service.
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --start-interval=1s --retries=3 \
  CMD wget -qO- http://localhost:8080/health || exit 1

# Run migrations via the runtime migrator (drizzle-orm; no drizzle-kit in prod
# deps) — these MUST block server start. Then launch the runner-release populate
# in the BACKGROUND (best-effort; exits 0) so a slow binary download can't push
# boot past the healthcheck start_period, and `exec` the server immediately. The
# install routes serve 404/501 until the dir fills in (seconds later).
CMD ["sh", "-c", "node dist/migrate.js && { node dist/integrations/github/published-releases/fetch-release.js & } && exec node dist/index.js"]
