import { redis } from "./redis.js";
import { config } from "./config.js";
import { NO_ACK } from "@voice-ptt/protocol";

/**
 * Transient, per-clip storage in Redis. Audio chunks live here only until the
 * clip is fully delivered (or the TTL expires). Nothing audio-related is ever
 * written to Postgres.
 *
 * Keys:
 *   clip:{id}:meta            hash  -> channelId, senderId, total, state
 *   clip:{id}:chunks          hash  -> seq => base64(opus)
 *   clip:{id}:delivered:{uid} set   -> seqs acked by that receiver
 */

const metaKey = (clipId: string) => `clip:${clipId}:meta`;
const chunksKey = (clipId: string) => `clip:${clipId}:chunks`;
const deliveredKey = (clipId: string, userId: string) =>
  `clip:${clipId}:delivered:${userId}`;
/** Set of clipIds with chunks still undelivered to a given user (for resume). */
const pendingClipsKey = (userId: string) => `pending:user:${userId}`;

export interface ClipMeta {
  channelId: string;
  senderId: string;
  /** Known once clip_end arrives. */
  total?: number;
}

const ttl = () => config.clipBufferTtlSeconds;

export async function initClip(clipId: string, meta: ClipMeta): Promise<void> {
  const k = metaKey(clipId);
  await redis.hset(k, {
    channelId: meta.channelId,
    senderId: meta.senderId,
    ...(meta.total !== undefined ? { total: String(meta.total) } : {}),
  });
  await redis.expire(k, ttl());
}

export async function getClipMeta(clipId: string): Promise<ClipMeta | null> {
  const h = await redis.hgetall(metaKey(clipId));
  if (!h || !h.channelId || !h.senderId) return null;
  return {
    channelId: h.channelId,
    senderId: h.senderId,
    total: h.total !== undefined ? Number.parseInt(h.total, 10) : undefined,
  };
}

export async function setClipTotal(clipId: string, total: number): Promise<void> {
  await redis.hset(metaKey(clipId), "total", String(total));
  await refreshTtl(clipId);
}

/** Store a chunk's opus payload (idempotent — overwriting the same seq is fine). */
export async function saveChunk(
  clipId: string,
  seq: number,
  payload: Uint8Array,
): Promise<void> {
  const b64 = Buffer.from(payload).toString("base64");
  await redis.hset(chunksKey(clipId), String(seq), b64);
  await refreshTtl(clipId);
}

export async function getChunk(
  clipId: string,
  seq: number,
): Promise<Uint8Array | null> {
  const b64 = await redis.hget(chunksKey(clipId), String(seq));
  if (b64 === null) return null;
  return new Uint8Array(Buffer.from(b64, "base64"));
}

export async function hasChunk(clipId: string, seq: number): Promise<boolean> {
  return (await redis.hexists(chunksKey(clipId), String(seq))) === 1;
}

/** All seqs currently buffered for the clip, ascending. */
export async function storedSeqs(clipId: string): Promise<number[]> {
  const fields = await redis.hkeys(chunksKey(clipId));
  return fields.map((f) => Number.parseInt(f, 10)).sort((a, b) => a - b);
}

/**
 * Highest seq N such that the server holds chunks 0..N contiguously.
 * This is the resume cursor reported back to the SENDER. Returns NO_ACK (-1)
 * when chunk 0 has not been stored.
 */
export async function highestContiguousStored(clipId: string): Promise<number> {
  const seqs = new Set(await storedSeqs(clipId));
  let cursor = NO_ACK;
  while (seqs.has(cursor + 1)) cursor += 1;
  return cursor;
}

/** Record that a receiver acked a chunk (receiver-side reliability). */
export async function markDelivered(
  clipId: string,
  userId: string,
  seq: number,
): Promise<void> {
  await redis.sadd(deliveredKey(clipId, userId), String(seq));
  await redis.expire(deliveredKey(clipId, userId), ttl());
}

export async function isDelivered(
  clipId: string,
  userId: string,
  seq: number,
): Promise<boolean> {
  return (
    (await redis.sismember(deliveredKey(clipId, userId), String(seq))) === 1
  );
}

/** Buffered seqs not yet acked by this receiver, ascending (for resume/replay). */
export async function pendingForMember(
  clipId: string,
  userId: string,
): Promise<number[]> {
  const [stored, delivered] = await Promise.all([
    storedSeqs(clipId),
    redis.smembers(deliveredKey(clipId, userId)),
  ]);
  const ackedSet = new Set(delivered.map((s) => Number.parseInt(s, 10)));
  return stored.filter((s) => !ackedSet.has(s));
}

/** True when every stored chunk up to `total` has been acked by `userId`. */
export async function isFullyDeliveredTo(
  clipId: string,
  userId: string,
  total: number,
): Promise<boolean> {
  const delivered = await redis.scard(deliveredKey(clipId, userId));
  return delivered >= total;
}

// --- pending-clip index (per user) ----------------------------------------

export async function addPendingClip(
  userId: string,
  clipId: string,
): Promise<void> {
  await redis.sadd(pendingClipsKey(userId), clipId);
  await redis.expire(pendingClipsKey(userId), ttl());
}

export async function removePendingClip(
  userId: string,
  clipId: string,
): Promise<void> {
  await redis.srem(pendingClipsKey(userId), clipId);
}

export async function getPendingClips(userId: string): Promise<string[]> {
  return redis.smembers(pendingClipsKey(userId));
}

export async function refreshTtl(clipId: string): Promise<void> {
  await Promise.all([
    redis.expire(metaKey(clipId), ttl()),
    redis.expire(chunksKey(clipId), ttl()),
  ]);
}

export async function deleteClip(clipId: string): Promise<void> {
  const delivered = await redis.keys(`clip:${clipId}:delivered:*`);
  await redis.del(metaKey(clipId), chunksKey(clipId), ...delivered);
}
