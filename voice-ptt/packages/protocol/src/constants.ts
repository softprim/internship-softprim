/**
 * Protocol-wide constants shared by client and server.
 */

/** Bumped on any breaking wire change. Sent in the `welcome` message. */
export const PROTOCOL_VERSION = 1 as const;

/** Recommended audio per chunk. Small enough to slip through congestion,
 *  large enough to avoid absurd per-message overhead. Configurable per clip. */
export const DEFAULT_CHUNK_DURATION_MS = 300;
export const MIN_CHUNK_DURATION_MS = 100;
export const MAX_CHUNK_DURATION_MS = 1000;

/** Opus settings tuned for "must be intelligible on a bad link". */
export const OPUS_DEFAULTS = {
  /** mono */
  channels: 1,
  /** 12–16 kbps: sounds human, stays tiny. */
  bitrate: 14_000,
  sampleRate: 48_000,
  /** inband FEC: lets the decoder reconstruct a lost frame from the next one. */
  useInbandFec: true,
  /** discontinuous transmission: send (almost) nothing during silence. */
  useDtx: true,
} as const;

export type OpusSettings = typeof OPUS_DEFAULTS;

/** Sentinel meaning "no chunks acknowledged yet" (used as a resume cursor). */
export const NO_ACK = -1;
