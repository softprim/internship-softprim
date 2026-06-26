import type { WebSocket } from "ws";

/**
 * In-memory registry of live connections. A user may have multiple sockets
 * (several tabs/devices); we fan out to all of them.
 */
class ConnectionRegistry {
  private byUser = new Map<string, Set<WebSocket>>();

  add(userId: string, ws: WebSocket): void {
    let set = this.byUser.get(userId);
    if (!set) {
      set = new Set();
      this.byUser.set(userId, set);
    }
    set.add(ws);
  }

  /** Returns true if this was the user's last socket (they are now offline). */
  remove(userId: string, ws: WebSocket): boolean {
    const set = this.byUser.get(userId);
    if (!set) return false;
    set.delete(ws);
    if (set.size === 0) {
      this.byUser.delete(userId);
      return true;
    }
    return false;
  }

  isOnline(userId: string): boolean {
    return (this.byUser.get(userId)?.size ?? 0) > 0;
  }

  /** Send raw data (string or binary) to every live socket of a user.
   *  Returns the number of sockets the message was written to. */
  send(userId: string, data: string | Uint8Array): number {
    const set = this.byUser.get(userId);
    if (!set) return 0;
    let sent = 0;
    for (const ws of set) {
      // 1 === WebSocket.OPEN
      if (ws.readyState === 1) {
        ws.send(data);
        sent += 1;
      }
    }
    return sent;
  }

  onlineUserIds(): string[] {
    return [...this.byUser.keys()];
  }
}

export const registry = new ConnectionRegistry();
