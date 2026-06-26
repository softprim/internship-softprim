import { Redis, type RedisOptions } from "ioredis";
import { config } from "./config.js";

/**
 * Connection options shared across clients. BullMQ requires
 * `maxRetriesPerRequest: null` on the connections it uses.
 */
export const redisOptions: RedisOptions = {
  host: config.redisHost,
  port: config.redisPort,
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
};

/** General-purpose client for the clip buffer and ack/cursor bookkeeping. */
export const redis = new Redis(redisOptions);

/** Dedicated connection for BullMQ (it must not share with app commands). */
export function createQueueConnection(): Redis {
  return new Redis(redisOptions);
}
