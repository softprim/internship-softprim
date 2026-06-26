# Signaling WebSocket server image.
# Build context = repository root (the voice-ptt/ dir).
#   docker build -f apps/signaling/Dockerfile -t voice-ptt-signaling .
FROM node:22-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
# OpenSSL is required by the Prisma query engine at runtime.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# ---- deps: install the whole workspace (cached on lockfile) -----------------
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/audio/package.json packages/audio/
COPY apps/signaling/package.json apps/signaling/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile

# ---- build: protocol + signaling, generate prisma client -------------------
FROM deps AS build
COPY . .
RUN pnpm --filter @voice-ptt/protocol build \
  && pnpm --filter @voice-ptt/signaling build \
  && pnpm db:generate

# ---- runtime ---------------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build /app /app
WORKDIR /app/apps/signaling
EXPOSE 8080
# Apply pending migrations, then start the server.
CMD ["sh", "-c", "cd /app && pnpm db:deploy && node apps/signaling/dist/index.js"]
