import type { RawData, WebSocket } from "ws";
import {
  PROTOCOL_VERSION,
  decodeVoiceFrame,
  isVoiceFrame,
  parseControlMessage,
  serializeControlMessage,
  type PresenceStatus,
  type ServerMessage,
} from "@voice-ptt/protocol";
import type { AuthClaims } from "./auth.js";
import { registry } from "./registry.js";
import { getChannelMemberIds, getUserChannelIds } from "./channels.js";
import { log } from "./logger.js";
import {
  handleClipEnd,
  handleClipStart,
  handleReceiverAck,
  handleResume,
  replayPendingClips,
  routeIncomingChunk,
} from "./delivery.js";

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data as ArrayBuffer);
}

/** Broadcast a presence change to every other member of the user's channels. */
async function broadcastPresence(
  userId: string,
  status: PresenceStatus,
): Promise<void> {
  const channelIds = await getUserChannelIds(userId);
  const seen = new Set<string>();
  for (const channelId of channelIds) {
    const members = await getChannelMemberIds(channelId);
    for (const memberId of members) {
      if (memberId === userId || seen.has(memberId)) continue;
      seen.add(memberId);
      const msg: ServerMessage = { type: "presence", userId, channelId, status };
      registry.send(memberId, serializeControlMessage(msg));
    }
  }
}

/** Send the user the current online state of their channel peers. */
async function sendPeerPresence(userId: string): Promise<void> {
  const channelIds = await getUserChannelIds(userId);
  for (const channelId of channelIds) {
    for (const memberId of await getChannelMemberIds(channelId)) {
      if (memberId === userId) continue;
      const status: PresenceStatus = registry.isOnline(memberId)
        ? "online"
        : "offline";
      const msg: ServerMessage = { type: "presence", userId: memberId, channelId, status };
      registry.send(userId, serializeControlMessage(msg));
    }
  }
}

export async function handleConnection(
  ws: WebSocket,
  claims: AuthClaims,
): Promise<void> {
  const { userId } = claims;
  registry.add(userId, ws);
  log.info("ws.connect", { userId });

  // Attach listeners SYNCHRONOUSLY, before any await, so messages a client
  // sends immediately after the socket opens are never dropped.
  //
  // Messages are processed STRICTLY IN ORDER per connection via a promise chain.
  // Without this, `onMessage` calls would run concurrently and could reorder the
  // wire stream — e.g. a voice_chunk overtaking its clip_start (and being
  // dropped as "unknown_clip"), or chunks being forwarded to the receiver out of
  // order. Serializing preserves the sender's ordering end to end.
  let queue: Promise<void> = Promise.resolve();
  ws.on("message", (data: RawData, isBinary: boolean) => {
    queue = queue
      .then(() => onMessage(userId, data, isBinary))
      .catch((err) => log.error("ws.message.error", { userId, err: String(err) }));
  });

  ws.on("close", () => {
    const wasLast = registry.remove(userId, ws);
    log.info("ws.close", { userId, wasLast });
    if (wasLast) void broadcastPresence(userId, "offline");
  });

  ws.on("error", (err) => log.warn("ws.error", { userId, err: String(err) }));

  const channelIds = await getUserChannelIds(userId);
  ws.send(
    serializeControlMessage({
      type: "welcome",
      protocolVersion: PROTOCOL_VERSION,
      userId,
      channelIds,
    }),
  );

  await sendPeerPresence(userId);
  await broadcastPresence(userId, "online");
  // Deliver anything that arrived while this user had no live socket.
  await replayPendingClips(userId);
}

async function onMessage(
  userId: string,
  data: RawData,
  isBinary: boolean,
): Promise<void> {
  if (isBinary) {
    const buf = toBuffer(data);
    const view = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    if (!isVoiceFrame(view)) return;
    const frame = decodeVoiceFrame(view);
    await routeIncomingChunk(userId, frame);
    return;
  }

  const msg = parseControlMessage(toBuffer(data).toString("utf8"));
  if (!msg) return;

  switch (msg.type) {
    case "clip_start":
      await handleClipStart(userId, msg);
      break;
    case "clip_end":
      await handleClipEnd(userId, msg);
      break;
    case "chunk_ack":
      // A control-frame chunk_ack from a client is a RECEIVER acknowledging.
      await handleReceiverAck(userId, msg.clipId, msg.seq);
      break;
    case "resume":
      await handleResume(userId, msg.clipId, msg.lastAckedSeq);
      break;
    default:
      // welcome/presence/error are server->client only; ignore if received.
      break;
  }
}
