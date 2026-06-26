/**
 * Wire control messages — JSON text frames.
 *
 * Audio payload does NOT travel through these. Voice chunks are sent as compact
 * *binary* frames (see ./frame.ts) to avoid the ~33% base64 tax on the bulk of
 * the traffic. These JSON messages carry only control/metadata, which is small
 * and benefits from being human-inspectable.
 *
 * Each message is a member of a discriminated union keyed on `type`. Direction
 * is documented per message; some shapes (chunk_ack, resume) are intentionally
 * symmetric and used in both directions with different meaning.
 */

import type { PresenceStatus } from "./presence.js";

// ---------------------------------------------------------------------------
// Client -> Server
// ---------------------------------------------------------------------------

/** Sender announces the start of a new clip before streaming chunks. */
export interface ClipStartMessage {
  type: "clip_start";
  clipId: string;
  channelId: string;
  /** Codec descriptor, e.g. "opus" — informational for the receiver. */
  codec: string;
  chunkDurationMs: number;
}

/** Sender announces the clip is complete and how many chunks it contains.
 *  `total` lets the receiver know when it has everything. */
export interface ClipEndMessage {
  type: "clip_end";
  clipId: string;
  total: number;
}

/**
 * Acknowledgement of a single chunk. Symmetric:
 *  - server -> sender: "I durably buffered chunk `seq`; stop retransmitting it."
 *  - receiver -> server: "I received chunk `seq`; stop forwarding/retrying it."
 */
export interface ChunkAckMessage {
  type: "chunk_ack";
  clipId: string;
  seq: number;
}

/**
 * Resume cursor exchanged after a reconnect. Symmetric:
 *  - sender -> server: rarely needed; server is source of truth.
 *  - server -> sender: "I have you acked up to `lastAckedSeq`; resend from there."
 *  - receiver -> server: "I have up to `lastAckedSeq`; replay the rest."
 */
export interface ResumeMessage {
  type: "resume";
  clipId: string;
  lastAckedSeq: number;
}

export type ClientMessage =
  | ClipStartMessage
  | ClipEndMessage
  | ChunkAckMessage
  | ResumeMessage;

// ---------------------------------------------------------------------------
// Server -> Client
// ---------------------------------------------------------------------------

/** First message after a successful auth handshake. */
export interface WelcomeMessage {
  type: "welcome";
  protocolVersion: number;
  userId: string;
  /** Channels this user belongs to (so the client can render rooms). */
  channelIds: string[];
}

/** Presence broadcast for a member of one of the client's channels. */
export interface PresenceMessage {
  type: "presence";
  userId: string;
  channelId: string;
  status: PresenceStatus;
}

/** clip_start forwarded to receivers, enriched with the sender id. */
export interface IncomingClipStartMessage extends ClipStartMessage {
  senderId: string;
}

/** clip_end forwarded to receivers. */
export type IncomingClipEndMessage = ClipEndMessage;

/** Non-fatal or fatal error notification. */
export interface ErrorMessage {
  type: "error";
  code: string;
  message: string;
  /** If tied to a specific clip. */
  clipId?: string;
  /** If true the connection will be closed after this message. */
  fatal?: boolean;
}

export type ServerMessage =
  | WelcomeMessage
  | PresenceMessage
  | IncomingClipStartMessage
  | IncomingClipEndMessage
  | ChunkAckMessage
  | ResumeMessage
  | ErrorMessage;

// ---------------------------------------------------------------------------
// Any control message + guards
// ---------------------------------------------------------------------------

export type ControlMessage = ClientMessage | ServerMessage;

/** Narrowing parse of a JSON text frame. Returns null on malformed input. */
export function parseControlMessage(raw: string): ControlMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    typeof value !== "object" ||
    value === null ||
    typeof (value as { type?: unknown }).type !== "string"
  ) {
    return null;
  }
  return value as ControlMessage;
}

export function serializeControlMessage(msg: ControlMessage): string {
  return JSON.stringify(msg);
}
