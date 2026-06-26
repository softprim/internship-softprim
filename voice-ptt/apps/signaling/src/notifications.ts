import { log } from "./logger.js";

/**
 * Hook for waking a receiver who has no live WS connection (tab closed) so they
 * learn a clip is waiting. The real push system (self-hosted) is wired in
 * separately by the operator — this is the integration seam only.
 */
export interface NotificationSender {
  /**
   * Notify `userId` that a new clip `clipId` is waiting for them.
   * Implementations should be idempotent: it may be called more than once per
   * clip (e.g. when several chunks arrive while the user is offline).
   */
  notifyIncomingClip(userId: string, clipId: string): Promise<void>;
}

/**
 * No-op stub. Logs intent and returns. Replace by binding a concrete
 * NotificationSender at startup (see index.ts).
 */
export class StubNotificationSender implements NotificationSender {
  async notifyIncomingClip(userId: string, clipId: string): Promise<void> {
    log.info("notify.stub", { userId, clipId, note: "push not wired" });
  }
}
