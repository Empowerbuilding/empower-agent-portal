'use client';

import { useEffect, useRef, useState } from 'react';

interface Props {
  /** The leads-to-call card this button belongs to */
  cardId: string;
  /** The lead's phone number as the card shows it; null when the card has none */
  phone: string | null;
  /** The lead's name, for the button label and the message after the call starts */
  name?: string | null;
  /** Name of the signed-in rep, when that person can start calls from here */
  repName?: string | null;
  /** Called when the call has started: the rep's own phone is ringing */
  onStarted?: () => void;
  /** Called when the button's rest after a started call is over */
  onSettled?: () => void;
}

/** How long the button waits after starting a call before it will start another for the same lead */
const COOLDOWN_MS = 90_000;

/**
 * "Call" on a leads-to-call card. One press has Telnyx call the rep's own phone first; when the
 * rep answers, the lead is called and the two lines are joined, recorded and transcribed
 * (the same call the agents start with make_call.py). The lead is never dialed before the rep
 * answers.
 */
export default function CallButton({ cardId, phone, name, repName, onStarted, onSettled }: Props) {
  const [starting, setStarting] = useState(false);
  const [cooling, setCooling] = useState(false);
  const [message, setMessage] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);

  const firstName = (name || '').trim().split(/\s+/)[0] || 'this lead';

  // The page's callback is read through a ref, so a page that re-renders does not restart the rest timer
  const settledRef = useRef(onSettled);
  useEffect(() => {
    settledRef.current = onSettled;
  }, [onSettled]);

  // After a call starts the button rests, so a second press cannot start a second call. The
  // server refuses a second call for the same card inside this time as well.
  useEffect(() => {
    if (!cooling) return;
    const timer = setTimeout(() => {
      setCooling(false);
      settledRef.current?.();
    }, COOLDOWN_MS);
    return () => clearTimeout(timer);
  }, [cooling]);

  if (!phone) {
    return <span style={{ fontSize: 12, color: 'var(--muted)' }}>No phone number on file</span>;
  }
  // Someone who cannot take the call (not one of the three reps) sees no button
  if (!repName) return null;

  async function call() {
    if (starting || cooling) return;
    setStarting(true);
    setMessage(null);
    try {
      const res = await fetch('/api/calls/bridge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cardId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setMessage({ tone: res.status === 409 ? 'info' : 'error', text: data.error || `Could not start the call (${res.status}).` });
        return;
      }
      setCooling(true);
      onStarted?.();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Could not reach the portal.' });
    } finally {
      setStarting(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <button
        type="button"
        onClick={call}
        disabled={starting || cooling}
        style={{
          padding: '8px 16px',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          background: cooling ? 'var(--sidebar-bg)' : '#16a34a',
          border: cooling ? '1px solid var(--border)' : '1px solid #15803d',
          borderRadius: 6,
          color: cooling ? 'var(--text)' : '#fff',
          cursor: starting || cooling ? 'default' : 'pointer',
          fontSize: 13,
          fontWeight: 700,
          opacity: starting ? 0.7 : 1,
        }}
      >
        {starting ? 'Starting call…' : cooling ? '☎️ Call started' : `📞 Call ${firstName}`}
      </button>
      {cooling && (
        <span style={{ fontSize: 12, color: 'var(--muted)', maxWidth: 420 }}>
          {repName}&apos;s phone is ringing now, from the Barnhaus line. Answer it and the call goes through to {firstName}.
        </span>
      )}
      {message && (
        <span role={message.tone === 'error' ? 'alert' : 'status'} style={{ fontSize: 12, color: message.tone === 'error' ? '#f87171' : 'var(--muted)', maxWidth: 420 }}>
          {message.text}
        </span>
      )}
    </div>
  );
}
