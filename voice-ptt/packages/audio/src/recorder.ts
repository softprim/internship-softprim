import { DEFAULT_CHUNK_DURATION_MS, OPUS_DEFAULTS } from '@voice-ptt/protocol';
import { PREFERRED_MIME, VOICE_CONSTRAINTS, type AudioChunk } from './types.js';

export interface RecorderOptions {
  /** Target audio per chunk (the MediaRecorder timeslice). */
  chunkDurationMs?: number;
  /** Opus target bitrate, bits/s. */
  bitrate?: number;
}

export type ChunkHandler = (chunk: AudioChunk) => void;

/**
 * Captures the microphone as a sequence of Opus/webm chunks via MediaRecorder.
 *
 * Each `timeslice` produces one chunk. The FIRST chunk carries the webm header,
 * so chunks must be reassembled IN ORDER downstream (which is exactly what the
 * MSE player does). We emit `isFinal: false` on every chunk and instead report
 * the authoritative total via the promise returned from `stop()` — the app then
 * sends a `clip_end { total }`. This keeps per-chunk latency minimal (no
 * one-chunk hold-back to detect the last one).
 *
 * Note on FEC/DTX: MediaRecorder does not expose `useinbandfec`/DTX toggles.
 * For this store-and-forward design that is acceptable — reliability comes from
 * TCP + per-chunk ACK + retransmit, not from codec-level loss concealment, and
 * half-duplex PTT already means nothing is sent during silence. If bit-exact
 * FEC/DTX control is ever required, swap this recorder for a WASM OpusEncoder
 * behind the same ChunkHandler interface.
 */
export class ClipRecorder {
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private seq = 0;
  private readonly chunkDurationMs: number;
  private readonly bitrate: number;

  constructor(opts: RecorderOptions = {}) {
    this.chunkDurationMs = opts.chunkDurationMs ?? DEFAULT_CHUNK_DURATION_MS;
    this.bitrate = opts.bitrate ?? OPUS_DEFAULTS.bitrate;
  }

  static isSupported(): boolean {
    return (
      typeof MediaRecorder !== 'undefined' &&
      MediaRecorder.isTypeSupported(PREFERRED_MIME)
    );
  }

  get active(): boolean {
    return this.recorder?.state === 'recording';
  }

  /** Begin capturing. `onChunk` is invoked once per timeslice, in order. */
  async start(onChunk: ChunkHandler): Promise<void> {
    if (this.recorder) throw new Error('recorder already started');

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: VOICE_CONSTRAINTS,
    });
    this.seq = 0;

    const recorder = new MediaRecorder(this.stream, {
      mimeType: PREFERRED_MIME,
      audioBitsPerSecond: this.bitrate,
    });
    this.recorder = recorder;

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data.size === 0) return;
      const seq = this.seq++;
      void event.data.arrayBuffer().then((buf) => {
        onChunk({ seq, data: new Uint8Array(buf), isFinal: false });
      });
    };

    recorder.start(this.chunkDurationMs);
  }

  /**
   * Stop capturing and release the mic. Resolves with the total number of chunks
   * emitted (use it for `clip_end`). Waits for the final dataavailable + onstop.
   */
  async stop(): Promise<number> {
    const recorder = this.recorder;
    if (!recorder) return 0;

    await new Promise<void>((resolve) => {
      recorder.addEventListener('stop', () => resolve(), { once: true });
      // Flush any buffered audio as a final chunk, then stop.
      if (recorder.state !== 'inactive') {
        recorder.requestData();
        recorder.stop();
      } else {
        resolve();
      }
    });

    this.releaseStream();
    this.recorder = null;
    return this.seq;
  }

  private releaseStream(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}
