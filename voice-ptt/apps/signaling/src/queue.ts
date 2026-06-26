import { Queue, Worker, type Job } from "bullmq";
import { encodeVoiceFrame } from "@voice-ptt/protocol";
import { config } from "./config.js";
import { createQueueConnection } from "./redis.js";
import { registry } from "./registry.js";
import { log } from "./logger.js";
import type { NotificationSender } from "./notifications.js";
import {
  getChunk,
  getClipMeta,
  isDelivered,
  isFullyDeliveredTo,
  removePendingClip,
} from "./clip-buffer.js";

export const CHUNK_DELIVERY_QUEUE = "chunk-delivery";

interface DeliveryJob {
  clipId: string;
  seq: number;
  /** recipient */
  userId: string;
}

/** Thrown to make BullMQ schedule another attempt (still awaiting receiver ack). */
class PendingAckError extends Error {
  constructor(clipId: string, seq: number, userId: string) {
    super(`pending ack clip=${clipId} seq=${seq} user=${userId}`);
    this.name = "PendingAckError";
  }
}

let queue: Queue<DeliveryJob> | null = null;
let worker: Worker<DeliveryJob> | null = null;
let notifier: NotificationSender | null = null;

export function getDeliveryQueue(): Queue<DeliveryJob> {
  const existing = queue;
  if (existing) return existing;
  const created = new Queue<DeliveryJob>(CHUNK_DELIVERY_QUEUE, {
    connection: createQueueConnection(),
    defaultJobOptions: {
      attempts: config.chunkRetryAttempts,
      backoff: { type: "exponential", delay: config.chunkRetryBackoffMs },
      removeOnComplete: true,
      // Keep a small tail of failures for debugging.
      removeOnFail: 100,
    },
  });
  queue = created;
  return created;
}

/**
 * Schedule a retry to (re)deliver a chunk to a member. The first real-time send
 * happens in the router; this job only fires after `delay` and no-ops if the
 * receiver has already acked by then.
 */
export async function enqueueRetry(
  clipId: string,
  seq: number,
  userId: string,
): Promise<void> {
  await getDeliveryQueue().add(
    "deliver",
    { clipId, seq, userId },
    { delay: config.chunkRetryBackoffMs },
  );
}

/** Build the binary frame for a buffered chunk. */
async function buildFrame(
  clipId: string,
  seq: number,
  payload: Uint8Array,
): Promise<Uint8Array> {
  const meta = await getClipMeta(clipId);
  const total = meta?.total;
  return encodeVoiceFrame({
    clipId,
    seq,
    total,
    isFinal: total !== undefined && seq === total - 1,
    payload,
  });
}

/** Core attempt: deliver one chunk to one recipient, or defer if offline. */
async function attemptDelivery(job: Job<DeliveryJob>): Promise<string> {
  const { clipId, seq, userId } = job.data;

  if (await isDelivered(clipId, userId, seq)) {
    await maybeFinalize(clipId, userId);
    return "already-acked";
  }

  const payload = await getChunk(clipId, seq);
  if (payload === null) return "chunk-expired";

  if (registry.isOnline(userId)) {
    registry.send(userId, await buildFrame(clipId, seq, payload));
    // Not yet acked — schedule another attempt; resolves when ack arrives.
    throw new PendingAckError(clipId, seq, userId);
  }

  // Offline: WS retries are pointless. Wake them via push; the buffered chunk is
  // replayed on reconnect (resume / connect-time replay).
  if (notifier) await notifier.notifyIncomingClip(userId, clipId);
  return "deferred-offline";
}

/** When a member has everything, drop them from the clip's pending set. */
async function maybeFinalize(clipId: string, userId: string): Promise<void> {
  const meta = await getClipMeta(clipId);
  if (meta?.total !== undefined && (await isFullyDeliveredTo(clipId, userId, meta.total))) {
    await removePendingClip(userId, clipId);
  }
}

export function startWorker(sender: NotificationSender): Worker<DeliveryJob> {
  notifier = sender;
  worker = new Worker<DeliveryJob>(CHUNK_DELIVERY_QUEUE, attemptDelivery, {
    connection: createQueueConnection(),
    concurrency: 16,
  });
  worker.on("failed", (job, err) => {
    if (err instanceof PendingAckError) return; // expected retry path
    log.warn("delivery.failed", {
      jobId: job?.id,
      data: job?.data,
      err: err.message,
    });
  });
  return worker;
}

export async function closeQueue(): Promise<void> {
  await worker?.close();
  await queue?.close();
}
