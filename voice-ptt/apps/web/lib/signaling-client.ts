'use client';

import {
  decodeVoiceFrame,
  encodeVoiceFrame,
  isVoiceFrame,
  parseControlMessage,
  serializeControlMessage,
  NO_ACK,
  type ClientMessage,
  type PresenceMessage,
  type WelcomeMessage,
} from '@voice-ptt/protocol';
import { ClipPlayer } from '@voice-ptt/audio';

export type ConnectionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'closed';

export interface IncomingClipInfo {
  clipId: string;
  channelId: string;
  senderId: string;
}

export interface SignalingClientOptions {
  /** Base ws(s):// URL of the signaling server. */
  url: string;
  /** Auth token (JWT) minted by /api/token. */
  token: string;
  onState?: (state: ConnectionState) => void;
  onWelcome?: (msg: WelcomeMessage) => void;
  onPresence?: (msg: PresenceMessage) => void;
  onIncomingClipStart?: (info: IncomingClipInfo) => void;
  onIncomingProgress?: (clipId: string, received: number, total?: number) => void;
  onIncomingEnded?: (clipId: string) => void;
  onOutgoingProgress?: (clipId: string, acked: number, total: number) => void;
  onError?: (err: unknown) => void;
}

interface ChunkRecord {
  data?: Uint8Array; // freed once acked by the server
  acked: boolean;
  sentAt: number;
  attempts: number;
}

interface OutgoingClip {
  channelId: string;
  total?: number;
  chunks: Map<number, ChunkRecord>;
}

interface IncomingClip {
  channelId: string;
  senderId: string;
  player: ClipPlayer;
  received: Set<number>;
  total?: number;
  /** highest seq N with 0..N all received (resume cursor). */
  contig: number;
  ended: boolean;
}

const RETX_INTERVAL_MS = 1000;
const RETX_TIMEOUT_MS = 2500;
const MAX_RETX_ATTEMPTS = 10;

const BACKOFF_BASE_MS = 500;
const BACKOFF_MAX_MS = 15_000;

function now(): number {
  return Date.now();
}

/**
 * Reconnecting client for the PTT signaling protocol. Encapsulates:
 *  - exponential-backoff auto-reconnect,
 *  - sender-side retransmit of unacked chunks until the server ACKs,
 *  - resume after reconnect (both sender and receiver cursors),
 *  - per-incoming-clip streaming playback via ClipPlayer.
 */
export class SignalingClient {
  private ws: WebSocket | null = null;
  private state: ConnectionState = 'closed';
  private backoffAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private retxTimer: ReturnType<typeof setInterval> | null = null;
  private closedByUser = false;

  private readonly outgoing = new Map<string, OutgoingClip>();
  private readonly incoming = new Map<string, IncomingClip>();

  constructor(private readonly opts: SignalingClientOptions) {}

  // --- connection lifecycle -------------------------------------------------

  connect(): void {
    this.closedByUser = false;
    this.open();
    if (!this.retxTimer) {
      this.retxTimer = setInterval(() => this.retransmitLoop(), RETX_INTERVAL_MS);
    }
  }

  close(): void {
    this.closedByUser = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.retxTimer) clearInterval(this.retxTimer);
    this.retxTimer = null;
    this.ws?.close();
    this.ws = null;
    for (const clip of this.incoming.values()) clip.player.destroy();
    this.incoming.clear();
    this.setState('closed');
  }

  getState(): ConnectionState {
    return this.state;
  }

  private setState(s: ConnectionState): void {
    this.state = s;
    this.opts.onState?.(s);
  }

  private open(): void {
    const url = `${this.opts.url}?token=${encodeURIComponent(this.opts.token)}`;
    this.setState(this.backoffAttempt === 0 ? 'connecting' : 'reconnecting');

    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      this.backoffAttempt = 0;
      this.setState('connected');
      this.onReconnected();
    };
    ws.onmessage = (ev) => this.onMessage(ev.data);
    ws.onerror = (ev) => this.opts.onError?.(ev);
    ws.onclose = () => {
      this.ws = null;
      if (this.closedByUser) return;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    this.setState('reconnecting');
    const delay = Math.min(
      BACKOFF_MAX_MS,
      BACKOFF_BASE_MS * 2 ** this.backoffAttempt,
    );
    this.backoffAttempt += 1;
    const jitter = Math.floor(delay * 0.3 * Math.random());
    this.reconnectTimer = setTimeout(() => this.open(), delay + jitter);
  }

  /** On (re)connect, tell the server where to resume every in-flight clip. */
  private onReconnected(): void {
    for (const [clipId] of this.outgoing) {
      this.sendControl({
        type: 'resume',
        clipId,
        lastAckedSeq: this.highestContigAcked(clipId),
      });
    }
    for (const [clipId, clip] of this.incoming) {
      if (clip.ended) continue;
      this.sendControl({ type: 'resume', clipId, lastAckedSeq: clip.contig });
    }
  }

  // --- outgoing (sender) ----------------------------------------------------

  /** Begin a new clip; returns its clipId. */
  startClip(channelId: string, chunkDurationMs: number): string {
    const clipId = this.mintClipId();
    this.outgoing.set(clipId, { channelId, chunks: new Map() });
    this.sendControl({
      type: 'clip_start',
      clipId,
      channelId,
      codec: 'opus',
      chunkDurationMs,
    });
    return clipId;
  }

  /** Queue + send one chunk; it will be retransmitted until the server ACKs. */
  sendChunk(clipId: string, seq: number, data: Uint8Array, isFinal: boolean): void {
    const clip = this.outgoing.get(clipId);
    if (!clip) return;
    clip.chunks.set(seq, { data, acked: false, sentAt: now(), attempts: 1 });
    this.sendFrame(clipId, seq, data, isFinal, clip.total);
  }

  /** Finalize a clip once recording stops. */
  endClip(clipId: string, total: number): void {
    const clip = this.outgoing.get(clipId);
    if (!clip) return;
    clip.total = total;
    this.sendControl({ type: 'clip_end', clipId, total });
    this.reportOutgoing(clipId);
  }

  private sendFrame(
    clipId: string,
    seq: number,
    data: Uint8Array,
    isFinal: boolean,
    total: number | undefined,
  ): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(encodeVoiceFrame({ clipId, seq, total, isFinal, payload: data }));
  }

  private retransmitLoop(): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const t = now();
    for (const [clipId, clip] of this.outgoing) {
      for (const [seq, rec] of clip.chunks) {
        if (rec.acked || !rec.data) continue;
        if (t - rec.sentAt < RETX_TIMEOUT_MS) continue;
        if (rec.attempts >= MAX_RETX_ATTEMPTS) continue;
        rec.attempts += 1;
        rec.sentAt = t;
        const isFinal = clip.total !== undefined && seq === clip.total - 1;
        this.sendFrame(clipId, seq, rec.data, isFinal, clip.total);
      }
    }
  }

  private highestContigAcked(clipId: string): number {
    const clip = this.outgoing.get(clipId);
    if (!clip) return NO_ACK;
    let cursor = NO_ACK;
    while (clip.chunks.get(cursor + 1)?.acked) cursor += 1;
    return cursor;
  }

  private reportOutgoing(clipId: string): void {
    const clip = this.outgoing.get(clipId);
    if (!clip || clip.total === undefined) return;
    let acked = 0;
    for (const rec of clip.chunks.values()) if (rec.acked) acked += 1;
    this.opts.onOutgoingProgress?.(clipId, acked, clip.total);
    if (acked >= clip.total) this.outgoing.delete(clipId); // fully buffered by server
  }

  // --- incoming (receiver) --------------------------------------------------

  private ensureIncoming(
    clipId: string,
    channelId: string,
    senderId: string,
  ): IncomingClip {
    let clip = this.incoming.get(clipId);
    if (clip) return clip;
    const player = new ClipPlayer({
      onEnded: () => this.opts.onIncomingEnded?.(clipId),
      onError: (err) => this.opts.onError?.(err),
    });
    clip = {
      channelId,
      senderId,
      player,
      received: new Set(),
      contig: NO_ACK,
      ended: false,
    };
    this.incoming.set(clipId, clip);
    return clip;
  }

  private onIncomingChunk(
    clipId: string,
    seq: number,
    data: Uint8Array,
    total: number | undefined,
  ): void {
    // Defensive: chunk could arrive before clip_start after a replay.
    const clip = this.incoming.get(clipId) ?? this.ensureIncoming(clipId, '', '');
    if (total !== undefined) {
      clip.total = total;
      clip.player.setTotal(total);
    }
    if (!clip.received.has(seq)) {
      clip.received.add(seq);
      clip.player.push(seq, data);
      while (clip.received.has(clip.contig + 1)) clip.contig += 1;
      this.opts.onIncomingProgress?.(clipId, clip.received.size, clip.total);
    }
    // Acknowledge receipt so the server stops retrying this seq.
    this.sendControl({ type: 'chunk_ack', clipId, seq });
  }

  /** Unblock audio playback from a user gesture (autoplay policies). */
  resumeAudio(): void {
    for (const clip of this.incoming.values()) {
      void clip.player.play().catch(() => undefined);
    }
  }

  // --- message dispatch -----------------------------------------------------

  private onMessage(data: unknown): void {
    if (data instanceof ArrayBuffer) {
      const view = new Uint8Array(data);
      if (!isVoiceFrame(view)) return;
      const frame = decodeVoiceFrame(view);
      this.onIncomingChunk(frame.clipId, frame.seq, frame.payload, frame.total);
      return;
    }
    if (typeof data !== 'string') return;
    const msg = parseControlMessage(data);
    if (!msg) return;

    switch (msg.type) {
      case 'welcome':
        this.opts.onWelcome?.(msg);
        break;
      case 'presence':
        this.opts.onPresence?.(msg);
        break;
      case 'clip_start': {
        const senderId = 'senderId' in msg ? msg.senderId : '';
        const clip = this.ensureIncoming(msg.clipId, msg.channelId, senderId);
        clip.channelId = msg.channelId;
        if (senderId) clip.senderId = senderId;
        this.opts.onIncomingClipStart?.({
          clipId: msg.clipId,
          channelId: msg.channelId,
          senderId,
        });
        break;
      }
      case 'clip_end': {
        const clip = this.incoming.get(msg.clipId);
        if (clip) {
          clip.total = msg.total;
          clip.player.setTotal(msg.total);
          this.opts.onIncomingProgress?.(msg.clipId, clip.received.size, msg.total);
        }
        break;
      }
      case 'chunk_ack': {
        // Server confirming it durably buffered our outgoing chunk.
        const clip = this.outgoing.get(msg.clipId);
        const rec = clip?.chunks.get(msg.seq);
        if (rec) {
          rec.acked = true;
          rec.data = undefined; // free memory
          this.reportOutgoing(msg.clipId);
        }
        break;
      }
      case 'resume': {
        // Server told us how far it has our outgoing clip; resend the rest.
        const clip = this.outgoing.get(msg.clipId);
        if (clip) this.resendFrom(msg.clipId, clip, msg.lastAckedSeq);
        break;
      }
      case 'error':
        this.opts.onError?.(msg);
        break;
    }
  }

  private resendFrom(clipId: string, clip: OutgoingClip, lastAckedSeq: number): void {
    for (const [seq, rec] of clip.chunks) {
      if (seq <= lastAckedSeq) {
        rec.acked = true;
        rec.data = undefined;
        continue;
      }
      if (rec.acked || !rec.data) continue;
      const isFinal = clip.total !== undefined && seq === clip.total - 1;
      rec.sentAt = now();
      this.sendFrame(clipId, seq, rec.data, isFinal, clip.total);
    }
    this.reportOutgoing(clipId);
  }

  private sendControl(msg: ClientMessage): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(serializeControlMessage(msg));
  }

  private mintClipId(): string {
    const rand = Math.random().toString(36).slice(2, 10);
    return `${now().toString(36)}-${rand}`;
  }
}
