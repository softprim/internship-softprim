/**
 * @voice-ptt/audio — browser-side capture and streaming playback for PTT clips.
 *
 *  - ClipRecorder: mic -> Opus/webm chunks (one per timeslice, in order).
 *  - ClipPlayer:   ordered chunks -> progressive playback via MSE (waits on
 *                  gaps, never conceals loss), with a decode-then-play fallback.
 */
export * from './types.js';
export * from './recorder.js';
export * from './player.js';
