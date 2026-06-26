/**
 * End-to-end resume check (no browser needed).
 *
 * Simulates a receiver whose network drops in the middle of a clip and verifies
 * the clip still arrives complete after reconnect. Exercises: chunk routing,
 * server->sender ACK, the transient buffer, offline buffering, and resume.
 *
 * Prereqs: postgres + redis running, migrations applied, seed run, and the
 * signaling server listening on SIGNALING_PORT. Then:
 *   pnpm --filter @voice-ptt/signaling exec tsx test/resume-check.ts
 */
import { WebSocket } from "ws";
import {
  encodeVoiceFrame,
  decodeVoiceFrame,
  isVoiceFrame,
  serializeControlMessage,
} from "@voice-ptt/protocol";
import { config } from "../src/config.js";
import { signToken } from "../src/auth.js";
import { prisma } from "../src/db.js";

const URL = `ws://localhost:${config.port}`;
const TOTAL = 12;
const DROP_AFTER = 5; // receiver drops once it has seen this many chunks

function delay(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function userId(handle: string): Promise<string> {
  const u = await prisma.user.findUniqueOrThrow({ where: { handle } });
  return u.id;
}

async function channelOf(uid: string): Promise<string> {
  const m = await prisma.channelMember.findFirstOrThrow({ where: { userId: uid } });
  return m.channelId;
}

function connect(uid: string): Promise<WebSocket> {
  const ws = new WebSocket(`${URL}?token=${signToken(uid)}`);
  ws.binaryType = "arraybuffer";
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

async function main() {
  const alice = await userId("alice");
  const bob = await userId("bob");
  const channelId = await channelOf(alice);
  const clipId = `test-${Date.now()}`;

  const received = new Set<number>();
  let contig = -1;

  // --- receiver (bob), first connection ---
  let bobWs = await connect(bob);
  const onFrame =
    (ws: WebSocket) => (raw: ArrayBuffer | Buffer, isBinary: boolean) => {
      if (!isBinary) return; // ignore welcome/presence/clip_* control frames
      const buf = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw);
      if (!isVoiceFrame(buf)) return;
      const f = decodeVoiceFrame(buf);
      if (!received.has(f.seq)) {
        received.add(f.seq);
        while (received.has(contig + 1)) contig += 1;
      }
      ws.send(serializeControlMessage({ type: "chunk_ack", clipId: f.clipId, seq: f.seq }));
    };
  bobWs.on("message", onFrame(bobWs));

  // --- sender (alice) ---
  const aliceWs = await connect(alice);
  aliceWs.send(
    serializeControlMessage({
      type: "clip_start",
      clipId,
      channelId,
      codec: "opus",
      chunkDurationMs: 300,
    }),
  );
  // No artificial gap: a real client streams chunk 0 right after clip_start.

  let dropped = false;
  for (let seq = 0; seq < TOTAL; seq++) {
    const payload = new Uint8Array([seq, seq, seq]); // opaque dummy audio
    aliceWs.send(
      encodeVoiceFrame({ clipId, seq, isFinal: seq === TOTAL - 1, payload }),
    );
    await delay(20);

    if (!dropped && received.size >= DROP_AFTER) {
      dropped = true;
      console.log(`[drop] receiver offline after ${received.size} chunks`);
      bobWs.terminate();
      await delay(300); // remaining chunks buffer on the server while bob is gone
    }
  }
  aliceWs.send(serializeControlMessage({ type: "clip_end", clipId, total: TOTAL }));

  // --- receiver reconnects and resumes ---
  await delay(300);
  bobWs = await connect(bob);
  bobWs.on("message", onFrame(bobWs));
  bobWs.send(serializeControlMessage({ type: "resume", clipId, lastAckedSeq: contig }));

  // wait for replay
  for (let i = 0; i < 50 && received.size < TOTAL; i++) await delay(100);

  const missing = [...Array(TOTAL).keys()].filter((s) => !received.has(s));
  aliceWs.close();
  bobWs.close();
  await prisma.$disconnect();

  if (missing.length === 0) {
    console.log(`PASS — all ${TOTAL} chunks delivered despite mid-clip drop.`);
    process.exit(0);
  } else {
    console.error(`FAIL — missing chunks: ${missing.join(", ")}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
