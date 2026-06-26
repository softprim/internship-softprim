/**
 * Binary framing for `voice_chunk` payloads.
 *
 * Audio is the bulk of the traffic, so it travels as compact binary WS frames
 * rather than base64 JSON. Header layout (little-endian), then opus payload:
 *
 *   byte  0      magic        = 0xA7
 *   byte  1      version      = PROTOCOL_VERSION
 *   byte  2      flags        bit0 = isFinal
 *   byte  3      clipIdLen    (0..255, utf-8 bytes)
 *   bytes 4..7   seq          uint32
 *   bytes 8..11  total        uint32   (0xFFFFFFFF = unknown / not yet finalized)
 *   bytes 12..   clipId       (clipIdLen bytes, utf-8)
 *   bytes ...    payload      (opus bytes, remainder of the frame)
 *
 * `channelId` is intentionally NOT in the per-chunk header: the server resolves
 * the channel from clipId (set at clip_start) so we don't pay for it on every
 * chunk.
 */
import { PROTOCOL_VERSION } from "./constants.js";

export const VOICE_FRAME_MAGIC = 0xa7;
const FLAG_IS_FINAL = 0b0000_0001;
const HEADER_FIXED_BYTES = 12;
const UNKNOWN_TOTAL = 0xffffffff;

export interface VoiceFrameHeader {
  clipId: string;
  seq: number;
  /** Total chunk count if known (set on the final chunk), else undefined. */
  total?: number;
  isFinal: boolean;
}

export interface VoiceFrame extends VoiceFrameHeader {
  /** Opus-encoded audio for this chunk. */
  payload: Uint8Array;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Encode a voice chunk into a single binary frame (Uint8Array). */
export function encodeVoiceFrame(frame: VoiceFrame): Uint8Array {
  const clipIdBytes = textEncoder.encode(frame.clipId);
  if (clipIdBytes.length > 255) {
    throw new RangeError("clipId too long for frame header (max 255 bytes)");
  }
  const out = new Uint8Array(
    HEADER_FIXED_BYTES + clipIdBytes.length + frame.payload.length,
  );
  const view = new DataView(out.buffer);

  out[0] = VOICE_FRAME_MAGIC;
  out[1] = PROTOCOL_VERSION;
  out[2] = frame.isFinal ? FLAG_IS_FINAL : 0;
  out[3] = clipIdBytes.length;
  view.setUint32(4, frame.seq, true);
  view.setUint32(8, frame.total ?? UNKNOWN_TOTAL, true);
  out.set(clipIdBytes, HEADER_FIXED_BYTES);
  out.set(frame.payload, HEADER_FIXED_BYTES + clipIdBytes.length);

  return out;
}

/** True if the buffer looks like a voice frame (cheap magic-byte sniff). */
export function isVoiceFrame(buf: Uint8Array): boolean {
  return buf.length >= HEADER_FIXED_BYTES && buf[0] === VOICE_FRAME_MAGIC;
}

/** Decode a binary frame back into header + payload. Throws on malformed data. */
export function decodeVoiceFrame(buf: Uint8Array): VoiceFrame {
  if (buf.length < HEADER_FIXED_BYTES || buf[0] !== VOICE_FRAME_MAGIC) {
    throw new Error("not a voice frame");
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const flags = buf[2]!;
  const clipIdLen = buf[3]!;
  const seq = view.getUint32(4, true);
  const totalRaw = view.getUint32(8, true);
  const total = totalRaw === UNKNOWN_TOTAL ? undefined : totalRaw;

  const clipIdEnd = HEADER_FIXED_BYTES + clipIdLen;
  if (buf.length < clipIdEnd) {
    throw new Error("voice frame truncated (clipId)");
  }
  const clipId = textDecoder.decode(buf.subarray(HEADER_FIXED_BYTES, clipIdEnd));
  // Copy the payload so it is independent of the (possibly pooled) input buffer.
  const payload = buf.slice(clipIdEnd);

  return {
    clipId,
    seq,
    total,
    isFinal: (flags & FLAG_IS_FINAL) !== 0,
    payload,
  };
}
