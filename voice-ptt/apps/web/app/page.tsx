'use client';

import { useMemo, useState } from 'react';
import { PttButton } from '@/components/PttButton';
import { usePtt } from '@/lib/use-ptt';
import { clientConfig } from '@/lib/client-config';

interface Session {
  token: string;
  userId: string;
  displayName: string;
  channelIds: string[];
}

export default function Home() {
  const [session, setSession] = useState<Session | null>(null);

  if (!session) return <Login onLogin={setSession} />;
  return <Room session={session} onLogout={() => setSession(null)} />;
}

// ---------------------------------------------------------------------------

function Login({ onLogin }: { onLogin: (s: Session) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const login = async (handle: string) => {
    setBusy(handle);
    setError(null);
    try {
      const res = await fetch('/api/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ handle }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `login failed (${res.status})`);
      }
      onLogin((await res.json()) as Session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'login failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="shell">
      <div className="login">
        <h1>Voice PTT</h1>
        <p className="muted">
          Walkie-talkie over a bad network. Pick a demo user to sign in
          (seed creates <code>alice</code> and <code>bob</code>).
        </p>
        <div className="choices">
          {['alice', 'bob'].map((h) => (
            <button
              key={h}
              className="primary"
              disabled={busy !== null}
              onClick={() => login(h)}
            >
              {busy === h ? 'Signing in…' : `Sign in as ${h}`}
            </button>
          ))}
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    </main>
  );
}

// ---------------------------------------------------------------------------

function Room({
  session,
  onLogout,
}: {
  session: Session;
  onLogout: () => void;
}) {
  const channelId = session.channelIds[0];

  const ptt = usePtt({
    signalingUrl: clientConfig.signalingUrl,
    token: session.token,
    userId: session.userId,
    channelId: channelId ?? '',
    chunkDurationMs: clientConfig.chunkDurationMs,
    bitrate: clientConfig.bitrate,
  });

  const peerOnline = useMemo(
    () =>
      Object.entries(ptt.presence).some(
        ([id, status]) => id !== session.userId && status === 'online',
      ),
    [ptt.presence, session.userId],
  );

  const noChannel = !channelId;

  return (
    <main className="shell">
      <div className="row">
        <strong>{session.displayName}</strong>
        <button className="primary" onClick={onLogout}>
          Sign out
        </button>
      </div>

      <div className="panel">
        <div className="row">
          <span className={`badge`}>
            <span className={`dot ${ptt.connection}`} />
            {labelFor(ptt.connection)}
          </span>
          <span className="badge">
            <span className={`dot ${peerOnline ? 'online' : ''}`} />
            {peerOnline ? 'Peer online' : 'Peer offline'}
          </span>
        </div>
      </div>

      {noChannel ? (
        <p className="error">
          You are not a member of any channel. Run the seed first.
        </p>
      ) : (
        <>
          <PttButton
            disabled={ptt.connection === 'closed'}
            recording={ptt.isRecording}
            onStart={() => void ptt.startTalking()}
            onStop={() => void ptt.stopTalking()}
          />
          <p className="hint">Hold the button (or Space) to talk. Release to send.</p>

          {ptt.micError && <p className="error">{ptt.micError}</p>}

          <DeliveryStatus ptt={ptt} />
        </>
      )}
    </main>
  );
}

function DeliveryStatus({ ptt }: { ptt: ReturnType<typeof usePtt> }) {
  const { outgoing, incoming } = ptt;
  return (
    <div className="panel">
      <div className="muted">
        {outgoing && outgoing.total > 0 ? (
          outgoing.acked >= outgoing.total ? (
            <span>✓ Sent — fully delivered to the server buffer.</span>
          ) : (
            <span>
              Delivering… {outgoing.acked}/{outgoing.total} chunks confirmed
            </span>
          )
        ) : ptt.isRecording ? (
          <span>Recording…</span>
        ) : (
          <span>Idle</span>
        )}
      </div>

      <div className="muted" style={{ marginTop: 8 }}>
        {incoming ? (
          incoming.done ? (
            <span>▣ Played incoming clip.</span>
          ) : (
            <span>
              ◖ Incoming clip… {incoming.received}
              {incoming.total ? `/${incoming.total}` : ''} chunks
            </span>
          )
        ) : (
          <span>No incoming clip.</span>
        )}
      </div>
    </div>
  );
}

function labelFor(state: string): string {
  switch (state) {
    case 'connected':
      return 'Connected';
    case 'connecting':
      return 'Connecting…';
    case 'reconnecting':
      return 'Reconnecting…';
    default:
      return 'Disconnected';
  }
}
