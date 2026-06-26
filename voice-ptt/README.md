# Voice PTT — push-to-talk over bad networks

A **push-to-talk (walkie-talkie) voice app with store-and-forward delivery**.
It is deliberately **not** a live WebRTC call. The priority is that **speech is
always fully intelligible**, even at the cost of a few seconds of latency.
Intelligibility beats latency.

On a congested mobile link a live call produces choppy "bucket" audio (packet
loss concealment) and drops on every interruption. Store-and-forward removes
both problems: a guessed packet is never played back, and a network blip becomes
a *pause*, not a *failure*. The clip is chunked, every chunk is acknowledged and
retransmitted until it lands, and the receiver streams playback as chunks arrive
and simply **waits** on a missing chunk instead of inventing sound.

The product targets two users today, but the data model and routing are built as
generic **channels with members**, so it grows to multi-member rooms with no
rewrite. A 1:1 conversation is just a channel with two members.

---

## How the architecture meets the constraints

| Principle | Where it lives |
|---|---|
| Half-duplex PTT (not continuous full-duplex) | `ClipRecorder` records only while the button is held (`packages/audio`, `apps/web`) |
| Store-and-forward with ACK | Sender retransmits each chunk until the **server** ACKs (`apps/web/lib/signaling-client.ts`); server buffers in Redis and re-forwards until the **receiver** ACKs (`apps/signaling`) |
| Streaming playback | `ClipPlayer` appends chunks to a MediaSource buffer and plays progressively (`packages/audio`) |
| In-order reassembly | `ClipPlayer` only appends contiguous seqs; out-of-order chunks wait |
| Resilience to interruptions | Auto-reconnect with exponential backoff + `resume` cursors on both sides; server keeps a per-clip buffer until fully acked |
| No audible packet-loss concealment | A missing chunk pauses playback at the buffered edge — nothing is ever guessed |

### Fixed technical decisions

- **Codec:** Opus, mono, ~12–16 kbps (`MediaRecorder` with
  `audio/webm;codecs=opus`). At this bitrate Opus still sounds human and stays
  tiny. Reliability comes from TCP + per-chunk ACK + retransmit, so codec-level
  FEC/DTX is unnecessary here; half-duplex PTT already sends nothing during
  silence. (If bit-exact FEC/DTX control is ever needed, swap in a WASM
  `OpusEncoder` behind the same `ChunkHandler` interface — see `packages/audio`.)
- **Transport:** WebSocket over 443/TLS, **not** UDP/WebRTC. On congested
  mobile networks 443 gets through, persistent TCP beats lossy UDP, and there is
  no ICE/STUN/TURN/NAT pain.
- **Reconnect:** exponential backoff with jitter; on reconnect the client tells
  the server the last acked chunk so delivery continues from there.
- **Chunk size:** ~200–500 ms of audio per chunk, configurable via
  `NEXT_PUBLIC_CHUNK_DURATION_MS`.

### Wire protocol (`packages/protocol`)

Control messages travel as JSON text frames (discriminated unions on `type`:
`clip_start`, `clip_end`, `chunk_ack`, `resume`, `presence`, `welcome`,
`error`). Audio travels as compact **binary** frames (a 12-byte header +
clipId + opus payload) to avoid the ~33% base64 tax on the bulk of the traffic.
`chunk_ack` and `resume` are intentionally symmetric and used in both directions
(server↔sender and receiver↔server) — see the two-hop reliability model.

---

## Repository layout

```
apps/
  web/         Next.js 15 client (hold-to-talk UI, status, streaming playback)
  signaling/   WebSocket server (auth, presence, routing, ACK, BullMQ retry buffer)
packages/
  protocol/    shared TypeScript wire types + binary frame codec
  audio/        Opus capture (chunking) + streaming reassembly/playback
prisma/        schema + migrations + seed
docker-compose.yml
```

---

## Local development

Prerequisites: Node 20+, pnpm 10, and a Postgres + Redis (use Docker or local
installs).

```bash
cp .env.example .env            # adjust if needed
pnpm install

# bring up just the datastores (or run them however you like)
docker compose up -d postgres redis

pnpm db:deploy                  # apply migrations
pnpm db:seed                    # creates demo users `alice` and `bob`

# two terminals:
pnpm dev:signaling              # ws server on :8080
pnpm dev:web                    # Next.js on :3000
```

Open <http://localhost:3000> in two browsers, sign in as `alice` in one and
`bob` in the other, then hold the big button (or the spacebar) to talk.

### Resume / network-drop test (no browser)

With Postgres, Redis, the seed, and the signaling server running:

```bash
pnpm --filter @voice-ptt/signaling test:resume
```

It connects a sender and a receiver, **drops the receiver mid-clip**, lets the
remaining chunks buffer on the server, reconnects, and asserts the full clip
still arrives. Prints `PASS` / `FAIL`.

---

## Push-notification hook

When a clip arrives and the receiver has no live WS connection (tab closed),
they must be woken by a push. This repo defines only the seam: the
`NotificationSender` interface with `notifyIncomingClip(userId, clipId)` and a
`StubNotificationSender`. Bind a concrete implementation in
`apps/signaling/src/index.ts`; nothing else changes.

---

## Deploy on Hetzner (Docker Compose)

The whole stack ships as four containers (postgres, redis, signaling, web).

1. **Provision** a Hetzner Cloud VM (e.g. CX22, Ubuntu 24.04) and point a DNS
   record at it. Install Docker + the compose plugin.
2. **Clone** this directory onto the server and create `.env` from
   `.env.example`. Set production values:
   - `AUTH_JWT_SECRET` — a strong random secret.
   - `POSTGRES_PASSWORD` — a strong password.
   - `SIGNALING_ALLOWED_ORIGINS=https://your-domain` — the web origin.
   - `NEXT_PUBLIC_SIGNALING_URL=wss://your-domain/ws` (see TLS note below).
3. **Build & run:**
   ```bash
   docker compose up -d --build
   ```
   The signaling container applies pending migrations on start
   (`prisma migrate deploy`) before listening. Run `pnpm db:seed` once (or via a
   one-off `docker compose run`) to create initial users/channels.
4. **TLS / reverse proxy.** Browsers require `wss://` (TLS) for microphone +
   secure WebSockets in production. Put Caddy or Nginx in front:
   - `https://your-domain` → `web:3000`
   - `wss://your-domain/ws` → `signaling:8080` (proxy the `Upgrade`/`Connection`
     headers). Caddy gives you automatic Let's Encrypt certificates with a
     two-line config.
5. **Persistence.** Postgres and Redis use named volumes (`pgdata`, `redisdata`)
   so data survives restarts. Back up `pgdata`; the Redis clip buffer is
   transient by design.

> Audio chunks are stored **transiently** in Redis until a clip is fully
> delivered (TTL `CLIP_BUFFER_TTL_SECONDS`). Audio is never persisted in
> Postgres — only clip *metadata* (`ClipLog`) for observability and resume.
