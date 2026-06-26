import {
  encodeVoiceFrame,
  serializeControlMessage,
  type VoiceFrame,
  type ClipStartMessage,
  type ClipEndMessage,
  type ServerMessage,
} from "@voice-ptt/protocol";
import { prisma } from "./db.js";
import { registry } from "./registry.js";
import { getChannelMemberIds, isMember } from "./channels.js";
import { enqueueRetry } from "./queue.js";
import { log } from "./logger.js";
import {
  addPendingClip,
  getChunk,
  getClipMeta,
  getPendingClips,
  highestContiguousStored,
  initClip,
  isDelivered,
  markDelivered,
  pendingForMember,
  removePendingClip,
  saveChunk,
  setClipTotal,
  storedSeqs,
  type ClipMeta,
} from "./clip-buffer.js";

function sendControl(userId: string, msg: ServerMessage): number {
  return registry.send(userId, serializeControlMessage(msg));
}

function encodeForMeta(
  clipId: string,
  seq: number,
  payload: Uint8Array,
  meta: ClipMeta,
): Uint8Array {
  return encodeVoiceFrame({
    clipId,
    seq,
    total: meta.total,
    isFinal: meta.total !== undefined && seq === meta.total - 1,
    payload,
  });
}

/** Recipients of a clip = channel members other than the sender. */
async function recipientsOf(meta: ClipMeta): Promise<string[]> {
  const ids = await getChannelMemberIds(meta.channelId);
  return ids.filter((id) => id !== meta.senderId);
}

// --- clip lifecycle ---------------------------------------------------------

export async function handleClipStart(
  senderId: string,
  msg: ClipStartMessage,
): Promise<void> {
  if (!(await isMember(senderId, msg.channelId))) {
    sendControl(senderId, {
      type: "error",
      code: "not_a_member",
      message: "You are not a member of this channel.",
      clipId: msg.clipId,
    });
    return;
  }

  await initClip(msg.clipId, { channelId: msg.channelId, senderId });
  await prisma.clipLog.upsert({
    where: { id: msg.clipId },
    update: { state: "RECORDING" },
    create: {
      id: msg.clipId,
      channelId: msg.channelId,
      senderId,
      state: "RECORDING",
    },
  });

  const meta = await getClipMeta(msg.clipId);
  if (!meta) return;
  const forwarded: ServerMessage = { ...msg, senderId };
  for (const userId of await recipientsOf(meta)) {
    sendControl(userId, forwarded);
  }
}

export async function handleClipEnd(
  senderId: string,
  msg: ClipEndMessage,
): Promise<void> {
  const meta = await getClipMeta(msg.clipId);
  if (!meta || meta.senderId !== senderId) return;

  await setClipTotal(msg.clipId, msg.total);
  await prisma.clipLog.update({
    where: { id: msg.clipId },
    data: {
      totalChunks: msg.total,
      lastAckedSeq: await highestContiguousStored(msg.clipId),
      state: "BUFFERED",
    },
  });

  for (const userId of await recipientsOf(meta)) {
    sendControl(userId, { type: "clip_end", clipId: msg.clipId, total: msg.total });
  }
}

// --- chunk ingest + fan-out -------------------------------------------------

export async function routeIncomingChunk(
  senderId: string,
  frame: VoiceFrame,
): Promise<void> {
  const meta = await getClipMeta(frame.clipId);
  if (!meta) {
    sendControl(senderId, {
      type: "error",
      code: "unknown_clip",
      message: "Send clip_start before chunks.",
      clipId: frame.clipId,
    });
    return;
  }
  if (meta.senderId !== senderId) return; // only the owner may push chunks

  await saveChunk(frame.clipId, frame.seq, frame.payload);

  // Server -> sender ack: the sender can stop retransmitting this seq.
  sendControl(senderId, { type: "chunk_ack", clipId: frame.clipId, seq: frame.seq });

  for (const userId of await recipientsOf(meta)) {
    if (await isDelivered(frame.clipId, userId, frame.seq)) continue;
    await addPendingClip(userId, frame.clipId);

    if (registry.isOnline(userId)) {
      registry.send(userId, encodeForMeta(frame.clipId, frame.seq, frame.payload, meta));
      await enqueueRetry(frame.clipId, frame.seq, userId);
    }
    // Offline recipients are handled by the retry worker on their next chunk /
    // by connect-time replay; we still flagged the clip as pending above.
  }
}

// --- receiver acks ----------------------------------------------------------

export async function handleReceiverAck(
  userId: string,
  clipId: string,
  seq: number,
): Promise<void> {
  await markDelivered(clipId, userId, seq);

  const meta = await getClipMeta(clipId);
  if (meta?.total === undefined) return;

  const delivered = await pendingForMember(clipId, userId);
  if (delivered.length === 0 && (await storedSeqs(clipId)).length >= meta.total) {
    await removePendingClip(userId, clipId);
    // If every recipient is done we can mark the clip delivered.
    const recipients = await recipientsOf(meta);
    const stillPending = await Promise.all(
      recipients.map((r) => getPendingClips(r).then((cs) => cs.includes(clipId))),
    );
    if (!stillPending.some(Boolean)) {
      await prisma.clipLog
        .update({ where: { id: clipId }, data: { state: "DELIVERED", completedAt: new Date() } })
        .catch(() => undefined);
    }
  }
}

// --- resume + replay --------------------------------------------------------

export async function handleResume(
  userId: string,
  clipId: string,
  lastAckedSeq: number,
): Promise<void> {
  const meta = await getClipMeta(clipId);
  if (!meta) return;

  if (meta.senderId === userId) {
    // Sender reconnected: tell it how far the server got so it resends the rest.
    const serverCursor = await highestContiguousStored(clipId);
    sendControl(userId, { type: "resume", clipId, lastAckedSeq: serverCursor });
    return;
  }

  // Receiver reconnected: trust its cursor, then replay everything it lacks.
  for (let s = 0; s <= lastAckedSeq; s++) {
    await markDelivered(clipId, userId, s);
  }
  await replayClipToMember(userId, clipId);
}

/** Re-send clip_start + all not-yet-acked chunks (+clip_end) to one receiver. */
export async function replayClipToMember(
  userId: string,
  clipId: string,
): Promise<void> {
  const meta = await getClipMeta(clipId);
  if (!meta) return;

  const startMsg: ServerMessage = {
    type: "clip_start",
    clipId,
    channelId: meta.channelId,
    senderId: meta.senderId,
    codec: "opus",
    chunkDurationMs: 0,
  };
  sendControl(userId, startMsg);

  const pending = await pendingForMember(clipId, userId);
  for (const seq of pending) {
    const payload = await getChunk(clipId, seq);
    if (!payload) continue;
    registry.send(userId, encodeForMeta(clipId, seq, payload, meta));
    await enqueueRetry(clipId, seq, userId);
  }

  if (meta.total !== undefined) {
    sendControl(userId, { type: "clip_end", clipId, total: meta.total });
  }
  log.debug("replay", { userId, clipId, count: pending.length });
}

/** Replay every clip still pending for a user (used on (re)connect). */
export async function replayPendingClips(userId: string): Promise<void> {
  const clips = await getPendingClips(userId);
  for (const clipId of clips) {
    await replayClipToMember(userId, clipId);
  }
}
