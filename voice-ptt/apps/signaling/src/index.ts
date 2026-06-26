import { config } from "./config.js";
import { createSignalingServer } from "./server.js";
import { startWorker, closeQueue } from "./queue.js";
import { StubNotificationSender, type NotificationSender } from "./notifications.js";
import { prisma } from "./db.js";
import { redis } from "./redis.js";
import { log } from "./logger.js";

/**
 * Bind the notification hook here. Replace StubNotificationSender with a concrete
 * implementation (self-hosted push) without touching the rest of the server.
 */
const notifier: NotificationSender = new StubNotificationSender();

async function main() {
  const worker = startWorker(notifier);
  const { http } = createSignalingServer();

  http.listen(config.port, () => {
    log.info("signaling.listening", {
      port: config.port,
      origins: config.allowedOrigins,
    });
  });

  const shutdown = async (signal: string) => {
    log.info("signaling.shutdown", { signal });
    http.close();
    await worker.close();
    await closeQueue();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  log.error("signaling.fatal", { err: String(err) });
  process.exit(1);
});
