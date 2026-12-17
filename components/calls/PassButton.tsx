'use client';

import { useState } from 'react';

interface Props {
  /** The leads-to-call card this button belongs to */
  cardId: string;
  /** The lead's name, for the question and the message after the pass */
  name?: string | null;
  /** Name of the signed-in rep, when that person can pass on a card from here */
  repName?: string | null;
  /** Called once the card has left the channel */
  onPassed?: () => void;
}

const buttonStyle: React.CSSProperties = {
  padding: '8px 14px',
  display: 'inline-flex',
  alignItems: 'center',
  background: 'var(--sidebar-bg)',
  border: '1px solid var(--border)',
  borderRadius: 6,
  color: 'var(--text)',
  cursor: 'pointer',
  fontSize: 13,
  fontWeight: 600,
  whiteSpace: 'nowrap',
};

/**
 * "Pass" on a leads-to-call card. The rep does not want to call this lead. One press asks first;
 * confirming takes the card out of the channel at once and writes a note on the lead's CRM record.
 * Nothing else about the lead changes.
 */
export default function PassButton({ cardId, name, repName, onPassed }: Props) {
  const [asking, setAsking] = useState(false);
  const [passing, setPassing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const firstName = (name || '').trim().split(/\s+/)[0] || 'this lead';

  // Someone who cannot pass on a card (not one of the three reps) sees no button
  if (!repName) return null;

  async function pass() {
    if (passing) return;
    setPassing(true);
    setError(null);
    try {
      const res = await fetch('/api/calls/pass', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cardId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setError(data.error || `Could not pass on ${firstName} (${res.status}).`);
        setPassing(false);
        return;
      }
      onPassed?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reach the portal.');
      setPassing(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {asking && (
        <span style={{ fontSize: 12, color: 'var(--muted)', maxWidth: 420 }}>
          Pass on {firstName}? Their card is taken out of this channel.
        </span>
      )}
      <div style={{ display: 'flex', gap: 6 }}>
        {asking ? (
          <>
            <button type="button" onClick={pass} disabled={passing} className="pass-button" style={{ ...buttonStyle, opacity: passing ? 0.7 : 1 }}>
              {passing ? 'Passing…' : 'Yes, pass'}
            </button>
            <button type="button" onClick={() => setAsking(false)} disabled={passing} className="pass-button" style={{ ...buttonStyle, background: 'none' }}>
              Keep
            </button>
          </>
        ) : (
          <button type="button" onClick={() => { setAsking(true); setError(null); }} className="pass-button" style={buttonStyle}>
            Pass
          </button>
        )}
      </div>
      {error && (
        <span role="alert" style={{ fontSize: 12, color: '#f87171', maxWidth: 420 }}>{error}</span>
      )}
    </div>
  );
}
