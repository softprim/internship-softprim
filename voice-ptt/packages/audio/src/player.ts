import { MSE_MIME } from './types.js';

export interface ClipPlayerOptions {
  /** Called when the whole clip has finished playing. */
  onEnded?: () => void;
  /** Called on a fatal playback error. */
  onError?: (err: unknown) => void;
}

/**
 * Streaming playback for one clip.
 *
 * Strategy: MediaSource Extensions. Chunks are appended to a SourceBuffer
 * strictly IN ORDER (seq 0,1,2,...). Playback starts as soon as the first
 * chunks land, giving a near-live feel on good links. If a chunk is missing,
 * we simply DO NOT append past the gap — the audio element plays what it has
 * and pauses at the buffered edge until the missing chunk is retransmitted.
 * Nothing is ever guessed/concealed (the opposite of the "bucket" sound).
 *
 * Falls back to collect-then-decode when MSE/opus-in-webm is unavailable.
 */
export class ClipPlayer {
  private readonly audio: HTMLAudioElement;
  private readonly mediaSource: MediaSource | null;
  private sourceBuffer: SourceBuffer | null = null;
  private readonly objectUrl: string | null;

  /** Out-of-order holding area, keyed by seq. */
  private readonly pending = new Map<number, Uint8Array>();
  private nextSeq = 0;
  private total: number | undefined;

  private readonly appendQueue: Uint8Array[] = [];
  private appending = false;
  private ended = false;
  private started = false;

  // Fallback mode (no MSE): keep everything, decode at the end.
  private readonly fallback: boolean;
  private readonly collected = new Map<number, Uint8Array>();

  constructor(private readonly opts: ClipPlayerOptions = {}) {
    this.audio = new Audio();
    this.audio.autoplay = true;
    this.audio.addEventListener('ended', () => this.opts.onEnded?.());

    const mseOk =
      typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(MSE_MIME);
    this.fallback = !mseOk;

    if (this.fallback) {
      this.mediaSource = null;
      this.objectUrl = null;
      return;
    }

    this.mediaSource = new MediaSource();
    this.objectUrl = URL.createObjectURL(this.mediaSource);
    this.audio.src = this.objectUrl;
    this.mediaSource.addEventListener('sourceopen', () => this.onSourceOpen(), {
      once: true,
    });
  }

  /** The underlying <audio> element (attach to DOM if you want controls). */
  get element(): HTMLAudioElement {
    return this.audio;
  }

  /** Provide a received chunk. Safe to call out of order or with duplicates. */
  push(seq: number, data: Uint8Array): void {
    if (seq < this.nextSeq) return; // already consumed
    if (this.fallback) {
      this.collected.set(seq, data);
      this.maybeFinishFallback();
      return;
    }
    this.pending.set(seq, data);
    this.drain();
  }

  /** Authoritative total chunk count (from clip_end). */
  setTotal(total: number): void {
    this.total = total;
    if (this.fallback) this.maybeFinishFallback();
    else this.maybeEnd();
  }

  /** Resume playback after an autoplay block (call from a user gesture). */
  play(): Promise<void> {
    return this.audio.play();
  }

  destroy(): void {
    try {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    } catch {
      /* ignore */
    }
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
  }

  // --- MSE internals --------------------------------------------------------

  private onSourceOpen(): void {
    if (!this.mediaSource) return;
    try {
      this.sourceBuffer = this.mediaSource.addSourceBuffer(MSE_MIME);
      this.sourceBuffer.mode = 'sequence';
      this.sourceBuffer.addEventListener('updateend', () => {
        this.appending = false;
        this.pump();
      });
      this.drain();
    } catch (err) {
      this.opts.onError?.(err);
    }
  }

  /** Move contiguous chunks from `pending` into the append queue, in order. */
  private drain(): void {
    let moved = false;
    while (this.pending.has(this.nextSeq)) {
      this.appendQueue.push(this.pending.get(this.nextSeq)!);
      this.pending.delete(this.nextSeq);
      this.nextSeq += 1;
      moved = true;
    }
    if (moved) this.pump();
    else this.maybeEnd();
  }

  private pump(): void {
    const sb = this.sourceBuffer;
    if (!sb || this.appending || sb.updating) return;
    const next = this.appendQueue.shift();
    if (!next) {
      this.maybeEnd();
      return;
    }
    this.appending = true;
    try {
      // Copy into a fresh ArrayBuffer-backed view for appendBuffer.
      sb.appendBuffer(next.slice());
      if (!this.started) {
        this.started = true;
        void this.audio.play().catch(() => undefined); // autoplay may be blocked
      }
    } catch (err) {
      this.appending = false;
      this.opts.onError?.(err);
    }
  }

  private maybeEnd(): void {
    if (
      !this.ended &&
      this.mediaSource &&
      this.mediaSource.readyState === 'open' &&
      this.total !== undefined &&
      this.nextSeq >= this.total &&
      this.appendQueue.length === 0 &&
      this.sourceBuffer &&
      !this.sourceBuffer.updating
    ) {
      this.ended = true;
      try {
        this.mediaSource.endOfStream();
      } catch {
        /* already ended */
      }
    }
  }

  // --- fallback internals ---------------------------------------------------

  private maybeFinishFallback(): void {
    if (this.ended || this.total === undefined) return;
    if (this.collected.size < this.total) return;
    this.ended = true;

    const ordered: Uint8Array[] = [];
    for (let s = 0; s < this.total; s++) {
      const c = this.collected.get(s);
      if (!c) return; // gap — wait for retransmit
      ordered.push(c);
    }
    const blob = new Blob(ordered as BlobPart[], { type: 'audio/webm' });
    this.audio.src = URL.createObjectURL(blob);
    void this.audio.play().catch((err) => this.opts.onError?.(err));
  }
}
