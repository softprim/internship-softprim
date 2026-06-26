# Next.js web client image (standalone output).
# Build context = repository root (the voice-ptt/ dir).
#   docker build -f apps/web/Dockerfile -t voice-ptt-web .
#
# NEXT_PUBLIC_* values are inlined at build time, so pass them as build args.
FROM node:22-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# ---- deps ------------------------------------------------------------------
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/audio/package.json packages/audio/
COPY apps/signaling/package.json apps/signaling/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile

# ---- build -----------------------------------------------------------------
FROM deps AS build
ARG NEXT_PUBLIC_SIGNALING_URL=ws://localhost:8080
ARG NEXT_PUBLIC_CHUNK_DURATION_MS=300
ARG NEXT_PUBLIC_OPUS_BITRATE=14000
ENV NEXT_PUBLIC_SIGNALING_URL=$NEXT_PUBLIC_SIGNALING_URL
ENV NEXT_PUBLIC_CHUNK_DURATION_MS=$NEXT_PUBLIC_CHUNK_DURATION_MS
ENV NEXT_PUBLIC_OPUS_BITRATE=$NEXT_PUBLIC_OPUS_BITRATE
ENV NEXT_TELEMETRY_DISABLED=1
COPY . .
RUN pnpm --filter @voice-ptt/protocol build \
  && pnpm --filter @voice-ptt/audio build \
  && pnpm db:generate \
  && pnpm --filter @voice-ptt/web build

# ---- runtime (standalone) --------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production
ENV PORT=3000
WORKDIR /app
# Next standalone bundles a minimal server + traced node_modules.
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build /app/apps/web/public ./apps/web/public
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
