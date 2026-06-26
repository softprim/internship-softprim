import { createServer, type IncomingMessage } from "node:http";
import { WebSocketServer } from "ws";
import { config } from "./config.js";
import { verifyToken } from "./auth.js";
import { handleConnection } from "./connection.js";
import { log } from "./logger.js";

function isOriginAllowed(origin: string | undefined): boolean {
  // Non-browser clients (no Origin header) are allowed; browsers are checked.
  if (!origin) return true;
  return config.allowedOrigins.includes(origin);
}

function extractToken(req: IncomingMessage): string | undefined {
  const url = new URL(req.url ?? "/", "http://localhost");
  const fromQuery = url.searchParams.get("token");
  if (fromQuery) return fromQuery;
  // Fallback: Sec-WebSocket-Protocol: "bearer, <token>"
  const proto = req.headers["sec-websocket-protocol"];
  if (typeof proto === "string") {
    const parts = proto.split(",").map((p) => p.trim());
    if (parts[0] === "bearer" && parts[1]) return parts[1];
  }
  return undefined;
}

export function createSignalingServer() {
  const http = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(426, { "content-type": "text/plain" });
    res.end("Upgrade Required");
  });

  const wss = new WebSocketServer({ noServer: true });

  http.on("upgrade", (req, socket, head) => {
    const origin = req.headers.origin;
    if (!isOriginAllowed(origin)) {
      log.warn("ws.reject.origin", { origin });
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    const claims = verifyToken(extractToken(req));
    if (!claims) {
      log.warn("ws.reject.auth");
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      void handleConnection(ws, claims);
    });
  });

  return { http, wss };
}
