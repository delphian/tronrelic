# syntax=docker/dockerfile:1.7-labs
# TronRelic Multi-Stage Docker Build
#
# Stages:
#   deps          Install root + per-plugin dependencies (needs GH Packages auth).
#   registry      Build plugins and generate plugin and tree-shake registries (prerequisite for typecheck/test).
#   test          Run typecheck + unit tests for core and plugins. Build target for CI validation.
#   builder       Compile backend and frontend artifacts.
#   backend       Production backend runtime image.
#   frontend-dev  Development frontend image (npm run dev).
#   frontend-prod Production frontend runtime image.
#
# GH Packages auth is provided via BuildKit secret:
#   docker build --secret id=npmrc,src=/path/to/.npmrc ...

# ============================================
# Stage 1: Install Dependencies
# ============================================
# node:24-slim (Debian/glibc) is used across all stages so native addons
# compiled during install stay compatible with the backend/frontend runtimes.
# Mixing Alpine (musl) builds with Debian runtimes silently breaks any plugin
# that adds a native dependency.
FROM node:24-slim AS deps
WORKDIR /app

# Copy only manifests first so a change to plugin source doesn't invalidate
# the install layers. COPY --parents preserves each plugin's directory
# structure (requires dockerfile:1.7-labs syntax).
COPY package.json package-lock.json ./
COPY packages ./packages
COPY --parents src/plugins/*/package.json src/plugins/*/package-lock.json ./

RUN --mount=type=secret,id=npmrc,target=/root/.npmrc npm ci

# Plugins are installed independently — they declare their own manifests and
# are not entries in the root workspaces array. A cross-plugin type contract
# (@delphian/trp-<name>-types) is one of the consuming plugin's `dependencies`,
# so it installs per-plugin from GitHub Packages here and resolves from the
# plugin's own node_modules. No plugin resolves another plugin's types from
# sibling in-tree source; the `src/plugins/*/packages/*` workspace hoist that
# once did this is gone.
#
# `--omit=dev` skips each plugin's own devDependencies (typescript, vitest,
# @types/*, and the packages plugins list in both peer and dev: core's
# @delphian/tronrelic-types and libs like react/next/mongodb). The root
# `npm ci` step above already populated those in /app/node_modules, where
# @delphian/tronrelic-types is a link to the `packages/types` workspace.
# Plugin builds find them via two distinct mechanisms:
#
#   1. Library imports (`import ... from 'react'`) resolve through Node's
#      module walk-up: the plugin directory has no local copy, so Node
#      walks ancestor `node_modules/` entries until it hits /app/node_modules.
#   2. Script executables (`tsc`, `vitest`) resolve through npm's PATH
#      construction: `npm run <script>` prepends every `node_modules/.bin`
#      from the package dir up to the filesystem root, so /app/node_modules/.bin
#      is on PATH inside `cd src/plugins/<name> && npm run build`.
#
# Both paths lead to the same root install, eliminating per-plugin duplicate
# copies of those packages.
#
# A plugin that lists @delphian/tronrelic-types under `dependencies` instead
# gets a private copy here, pinned by its own lockfile, together with that
# package's peer libs (react, mongodb, axios, socket.io, socket.io-client),
# and loads those in place of the root copies. See "Core Is a Peer Dependency"
# in docs/plugins/plugins-service-registry.md.
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc \
    for dir in src/plugins/*/; do \
      [ -f "${dir}package.json" ] || continue; \
      if [ ! -f "${dir}package-lock.json" ]; then \
        echo "ERROR: ${dir} has no package-lock.json. Commit a lockfile to keep Docker builds deterministic."; \
        exit 1; \
      fi; \
      (cd "$dir" && npm ci --omit=dev --no-audit --no-fund) || exit 1; \
    done

# ============================================
# Stage 2: Build Plugins + Generate Registries
# ============================================
FROM deps AS registry
WORKDIR /app

COPY . .

# Build the core `packages/*` workspaces (notably @delphian/tronrelic-types)
# before `build:plugins`. Plugin `packages/*` are no longer root workspaces —
# consumer plugins resolve cross-plugin types from their own registry-installed
# dependency, not from in-tree sibling source. `--if-present` skips members
# without a build script.
RUN npm run build --workspaces --if-present

RUN npm run build:plugins
RUN npm run generate:plugins

# Writes the tree-shake registries from configs/treeshake/*.json, which the ops
# repository's CI copies into the build context. With no lists, every library
# is bundled whole. A bad list fails the build here. See configs/treeshake/README.md.
RUN npm run generate:treeshake

# ============================================
# Stage 3: Test (CI validation target)
# ============================================
# Build with: docker build --target test .
# No artifact shipped from this stage; failure halts CI before building prod images.
FROM registry AS test
WORKDIR /app

# tsc on the full monorepo needs more than Node's default old-space heap
# (observed OOM at ~2GB); scoped to this stage so runtime images keep defaults.
ENV NODE_OPTIONS=--max-old-space-size=4096

RUN npm run typecheck
RUN npm test
RUN npm run typecheck:plugins
RUN npm run test:plugins

# ============================================
# Stage 4: Build Backend + Frontend Artifacts
# ============================================
FROM registry AS builder
WORKDIR /app

RUN npm run build:backend

ARG SITE_BACKEND=http://backend:4000
ENV SITE_BACKEND=${SITE_BACKEND}

RUN npm run build:frontend

# ============================================
# Stage 5: Backend Production Image
# ============================================
# glibc consistency with the deps stage (native addons compiled there).
FROM node:24-slim AS backend
WORKDIR /app

# ca-certificates for outbound TLS (TronGrid, etc.); node:24-slim omits them.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Copy package files and prebuilt workspace outputs so npm ci can create
# @delphian/* symlinks without rebuilding. Strip prepare script so tsc
# (devDependency) does not run during production install.
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/packages/types/package.json ./packages/types/package.json
COPY --from=builder /app/packages/types/dist ./packages/types/dist
RUN node -e "const f='packages/types/package.json';const p=require('./'+f);if(p.scripts){delete p.scripts.prepare;delete p.scripts.prepublishOnly;}require('fs').writeFileSync(f, JSON.stringify(p,null,4)+'\n');"

RUN npm ci --only=production

COPY --from=builder /app/dist/backend ./dist/backend

# Plugin directories carry their installed (and dev-dep-pruned) node_modules
# from the builder stage, which is how plugin runtime imports
# (e.g. @delphian/trp-ai-assistant-types) resolve in production. The scanner
# discovers plugin migrations from each plugin's compiled dist/ tree, which
# `npm run build:plugins` produces inside src/plugins/<id>/dist/.
COPY --from=builder /app/src/shared ./src/shared
COPY --from=builder /app/src/plugins ./src/plugins

EXPOSE 4000
ENV NODE_ENV=production

HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
    CMD node -e "require('http').get('http://localhost:4000/api/health', (r) => { process.exit(r.statusCode === 200 ? 0 : 1); });"

CMD ["node", "dist/backend/index.js"]

# ============================================
# Stage 6: Frontend Development Image
# ============================================
FROM deps AS frontend-dev
WORKDIR /app

COPY . .

RUN npm run build --workspaces --if-present

RUN npm run build:plugins
RUN npm run generate:plugins
RUN npm run generate:treeshake

EXPOSE 3000
ENV NODE_ENV=development

CMD ["npm", "run", "dev:frontend"]

# ============================================
# Stage 7: Frontend Production Image
# ============================================
FROM node:24-slim AS frontend-prod
WORKDIR /app

COPY --from=builder /app/package*.json ./
COPY --from=builder /app/packages/types/package.json ./packages/types/package.json
COPY --from=builder /app/packages/types/dist ./packages/types/dist
RUN node -e "const f='packages/types/package.json';const p=require('./'+f);if(p.scripts){delete p.scripts.prepare;delete p.scripts.prepublishOnly;}require('fs').writeFileSync(f, JSON.stringify(p,null,4)+'\n');"

RUN npm ci --only=production

COPY --from=builder /app/src/frontend/.next/standalone ./
COPY --from=builder /app/src/frontend/.next/static ./src/frontend/.next/static
COPY --from=builder /app/src/frontend/public ./src/frontend/public

# Next.js standalone generates CommonJS; strip type:module from root package.json
# for the standalone server. Project source remains ESM.
RUN node -e "const fs=require('fs'); const p=JSON.parse(fs.readFileSync('package.json')); delete p.type; fs.writeFileSync('package.json', JSON.stringify(p,null,2));"

EXPOSE 3000
ENV NODE_ENV=production

HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
    CMD node -e "require('http').get('http://localhost:3000/api/health', (r) => { process.exit(r.statusCode === 200 ? 0 : 1); });"

CMD ["node", "src/frontend/server.js"]
