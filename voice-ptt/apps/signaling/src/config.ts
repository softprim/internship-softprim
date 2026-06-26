import "dotenv/config";

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

function str(name: string, fallback: string): string {
  const raw = process.env[name];
  return raw === undefined || raw === "" ? fallback : raw;
}

export const config = {
  port: int("SIGNALING_PORT", 8080),
  allowedOrigins: str("SIGNALING_ALLOWED_ORIGINS", "http://localhost:3000")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
  authSecret: str("AUTH_JWT_SECRET", "dev-only-change-me"),
  databaseUrl: str("DATABASE_URL", ""),
  redisHost: str("REDIS_HOST", "localhost"),
  redisPort: int("REDIS_PORT", 6379),
  /** Transient clip buffer lifetime before garbage collection. */
  clipBufferTtlSeconds: int("CLIP_BUFFER_TTL_SECONDS", 900),
  /** Per-chunk forward retry policy. */
  chunkRetryAttempts: int("CHUNK_RETRY_ATTEMPTS", 8),
  chunkRetryBackoffMs: int("CHUNK_RETRY_BACKOFF_MS", 750),
} as const;

export type Config = typeof config;
