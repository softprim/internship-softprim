/** A single captured/transported piece of a clip. */
export interface AudioChunk {
  seq: number;
  data: Uint8Array;
  /** Hint only — clip_end.total is authoritative for end-of-clip. */
  isFinal: boolean;
}

/**
 * Preferred container/codec for capture and MSE playback. Opus is the only
 * codec we target; webm is the container MediaRecorder + MSE both understand.
 */
export const PREFERRED_MIME = 'audio/webm;codecs=opus';
/** Some browsers report the quoted variant for MediaSource. */
export const MSE_MIME = 'audio/webm; codecs="opus"';

/** Microphone constraints: mono, with the usual voice cleanups. */
export const VOICE_CONSTRAINTS: MediaTrackConstraints = {
  channelCount: 1,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};
