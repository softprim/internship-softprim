'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ClipRecorder } from '@voice-ptt/audio';
import type { PresenceStatus } from '@voice-ptt/protocol';
import {
  SignalingClient,
  type ConnectionState,
  type IncomingClipInfo,
} from './signaling-client';

export interface UsePttConfig {
  signalingUrl: string;
  token: string;
  userId: string;
  channelId: string;
  chunkDurationMs: number;
  bitrate: number;
}

export interface OutgoingStatus {
  clipId: string;
  acked: number;
  total: number;
}

export interface IncomingStatus {
  clipId: string;
  senderId: string;
  received: number;
  total?: number;
  done: boolean;
}

export interface PttApi {
  connection: ConnectionState;
  /** userId -> online/offline for channel peers. */
  presence: Record<string, PresenceStatus>;
  isRecording: boolean;
  micError: string | null;
  outgoing: OutgoingStatus | null;
  incoming: IncomingStatus | null;
  startTalking: () => Promise<void>;
  stopTalking: () => Promise<void>;
}

export function usePtt(config: UsePttConfig): PttApi {
  const clientRef = useRef<SignalingClient | null>(null);
  const recorderRef = useRef<ClipRecorder | null>(null);
  const clipIdRef = useRef<string | null>(null);

  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [presence, setPresence] = useState<Record<string, PresenceStatus>>({});
  const [isRecording, setIsRecording] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [outgoing, setOutgoing] = useState<OutgoingStatus | null>(null);
  const [incoming, setIncoming] = useState<IncomingStatus | null>(null);

  useEffect(() => {
    const client = new SignalingClient({
      url: config.signalingUrl,
      token: config.token,
      onState: setConnection,
      onPresence: (msg) =>
        setPresence((p) => ({ ...p, [msg.userId]: msg.status })),
      onIncomingClipStart: (info: IncomingClipInfo) =>
        setIncoming({
          clipId: info.clipId,
          senderId: info.senderId,
          received: 0,
          done: false,
        }),
      onIncomingProgress: (clipId, received, total) =>
        setIncoming((cur) =>
          cur && cur.clipId === clipId ? { ...cur, received, total } : cur,
        ),
      onIncomingEnded: (clipId) =>
        setIncoming((cur) =>
          cur && cur.clipId === clipId ? { ...cur, done: true } : cur,
        ),
      onOutgoingProgress: (clipId, acked, total) =>
        setOutgoing({ clipId, acked, total }),
    });
    clientRef.current = client;
    client.connect();

    return () => {
      client.close();
      clientRef.current = null;
    };
    // Reconnect only if the identity/endpoint changes.
  }, [config.signalingUrl, config.token]);

  const startTalking = useCallback(async () => {
    const client = clientRef.current;
    if (!client || recorderRef.current) return;
    setMicError(null);
    // A user gesture — also a good moment to unblock incoming audio playback.
    client.resumeAudio();

    const recorder = new ClipRecorder({
      chunkDurationMs: config.chunkDurationMs,
      bitrate: config.bitrate,
    });
    if (!ClipRecorder.isSupported()) {
      setMicError('Opus recording is not supported in this browser.');
      return;
    }

    const clipId = client.startClip(config.channelId, config.chunkDurationMs);
    clipIdRef.current = clipId;
    setOutgoing({ clipId, acked: 0, total: 0 });

    try {
      await recorder.start((chunk) =>
        client.sendChunk(clipId, chunk.seq, chunk.data, chunk.isFinal),
      );
      recorderRef.current = recorder;
      setIsRecording(true);
    } catch (err) {
      setMicError(
        err instanceof Error ? err.message : 'Could not access microphone.',
      );
      clipIdRef.current = null;
    }
  }, [config.channelId, config.chunkDurationMs, config.bitrate]);

  const stopTalking = useCallback(async () => {
    const recorder = recorderRef.current;
    const client = clientRef.current;
    const clipId = clipIdRef.current;
    if (!recorder || !client || !clipId) return;

    setIsRecording(false);
    const total = await recorder.stop();
    recorderRef.current = null;
    clipIdRef.current = null;
    client.endClip(clipId, total);
    setOutgoing((cur) => (cur ? { ...cur, total } : cur));
  }, []);

  return {
    connection,
    presence,
    isRecording,
    micError,
    outgoing,
    incoming,
    startTalking,
    stopTalking,
  };
}
