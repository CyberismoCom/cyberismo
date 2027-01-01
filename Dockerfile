# Isolated stage so the ~5min cmake compile is cached when clingo
# source is unchanged.
FROM node:22-alpine AS clingo-builder
RUN apk add --no-cache g++ python3 make cmake git
WORKDIR /app
COPY tools/node-clingo/external/clingo ./tools/node-clingo/external/clingo
COPY tools/node-clingo/patches ./tools/node-clingo/patches
COPY tools/node-clingo/scripts/build-clingo.cmake ./tools/node-clingo/scripts/build-clingo.cmake
RUN cmake -P tools/node-clingo/scripts/build-clingo.cmake


FROM node:22-alpine AS builder

# pnpm version comes from the packageManager field in package.json
RUN corepack enable
RUN apk add --no-cache g++ python3 make

WORKDIR /app
COPY . /app
COPY --from=clingo-builder \
     /app/tools/node-clingo/external/clingo/build \
     /app/tools/node-clingo/external/clingo/build

RUN pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm build

# --ignore-scripts above skipped node-clingo's install hook
RUN cd /app/tools/node-clingo && pnpm run build:binding



FROM node:22-alpine AS runtime

# required environment variables for pnpm
# `pnpm setup` below needs a shell whose rc file it can write; with plain sh it
# demands $ENV and fails. Reset to a shell that exists once setup is done.
ENV SHELL=/bin/bash
ENV PATH=/usr/local/share/pnpm/bin:$PATH
ENV PNPM_HOME=/usr/local/share/pnpm

# bind the backend to all interfaces so published ports are reachable
ENV HOST=0.0.0.0

WORKDIR /app

# make sure logs directory exists and is writable
RUN mkdir /app/logs && chmod 777 /app/logs

# enable corepack to use pnpm; the version comes from the packageManager
# field in package.json
RUN corepack enable

# Copy monorepo root manifest files
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/pnpm-lock.yaml ./pnpm-lock.yaml
COPY --from=builder /app/pnpm-workspace.yaml ./pnpm-workspace.yaml

# frontend (copy package.json for dependency resolution)
RUN mkdir -p ./tools/app
COPY --from=builder /app/tools/app/package.json ./tools/app/package.json

# Configure Puppeteer to use system chromium instead of downloading its own.
# These must be set BEFORE npm install so mermaid-cli skips bundling Chromium.
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium-browser
ENV PUPPETEER_SKIP_DOWNLOAD=true

# install tools needed for PDF export
# - ruby & rubygems for installing asciidoctor/asciidoctor-pdf
# - chromium for mermaid CLI (mmdc) diagram rendering
# apk upgrade gets security fixes that the base image does not have yet.
# npm is needed only to install mermaid-cli. Remove it in the same layer,
# because the npm in the base image bundles vulnerable dependencies.
RUN apk upgrade --no-cache \
  && apk add --no-cache git openssh-client socat ruby-full chromium \
  && gem install --no-document asciidoctor-pdf rouge \
  && npm install -g @mermaid-js/mermaid-cli \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

# node-clingo
RUN mkdir -p ./tools/node-clingo
COPY --from=builder /app/tools/node-clingo/package.json ./tools/node-clingo/package.json
COPY --from=builder /app/tools/node-clingo/dist ./tools/node-clingo/dist

# backend
RUN mkdir -p ./tools/backend
COPY --from=builder /app/tools/backend/package.json ./tools/backend/package.json
COPY --from=builder /app/tools/backend/dist ./tools/backend/dist

# cli
RUN mkdir -p ./tools/cli
COPY --from=builder /app/tools/cli/package.json ./tools/cli/package.json
COPY --from=builder /app/tools/cli/dist ./tools/cli/dist
COPY --from=builder /app/tools/cli/bin ./tools/cli/bin

# data-handler
RUN mkdir -p ./tools/data-handler
COPY --from=builder /app/tools/data-handler/package.json ./tools/data-handler/package.json
COPY --from=builder /app/tools/data-handler/dist ./tools/data-handler/dist

# model
RUN mkdir -p ./tools/model
COPY --from=builder /app/tools/model/package.json ./tools/model/package.json
COPY --from=builder /app/tools/model/dist ./tools/model/dist

# assets
RUN mkdir -p ./tools/assets
COPY --from=builder /app/tools/assets/package.json ./tools/assets/package.json
COPY --from=builder /app/tools/assets/dist ./tools/assets/dist

# mcp
RUN mkdir -p ./tools/mcp
COPY --from=builder /app/tools/mcp/package.json ./tools/mcp/package.json
COPY --from=builder /app/tools/mcp/dist ./tools/mcp/dist

# migrations
RUN mkdir -p ./tools/migrations
COPY --from=builder /app/tools/migrations/package.json ./tools/migrations/package.json
COPY --from=builder /app/tools/migrations/dist ./tools/migrations/dist

# node-common
RUN mkdir -p ./tools/node-common
COPY --from=builder /app/tools/node-common/package.json ./tools/node-common/package.json
COPY --from=builder /app/tools/node-common/dist ./tools/node-common/dist

# install deps without dev dependencies
RUN pnpm install --prod --ignore-scripts

# copy prebuilds
COPY --from=builder /app/tools/node-clingo/build ./tools/node-clingo/build

# setup bin
RUN pnpm setup
RUN pnpm add -g .

# From here on SHELL is a runtime setting, and alpine has no bash. ssh runs
# ProxyCommand through $SHELL, so pointing it at a missing binary breaks every
# `git@` clone with a misleading "connection closed" error.
ENV SHELL=/bin/sh

WORKDIR /project
