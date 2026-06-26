/** Public (browser-visible) configuration, sourced from NEXT_PUBLIC_* env. */
export const clientConfig = {
  signalingUrl: process.env.NEXT_PUBLIC_SIGNALING_URL ?? 'ws://localhost:8080',
  chunkDurationMs: Number(process.env.NEXT_PUBLIC_CHUNK_DURATION_MS ?? 300),
  bitrate: Number(process.env.NEXT_PUBLIC_OPUS_BITRATE ?? 14000),
} as const;
