'use client';

import { useState } from 'react';
import type { CardText } from '@/lib/leadCardText';

interface Props {
  /** The leads-to-call card this button belongs to */
  cardId: string;
  /** The lead's phone number as the card shows it */
  phone: string | null;
  /** The lead's name, for the button label and the draft box */
  name?: string | null;
  /** Name of the signed-in rep, when that person can text from here */
  repName?: string | null;
  /** Whether the signed-in rep has a text inbox on the portal */
  canText?: boolean;
  /** Called once the text has been sent */
  onSent?: () => void;
}

/** The longest text the send route accepts */
const MAX_CHARS = 600;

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
 * "Text" on a leads-to-call card. One press has a draft written for this lead; the rep reads it,
 * can change it, and only a press on "Send text" sends it. The lead is never texted without that.
 * The texts the lead and we already exchanged are shown above the draft, because our automatic
 * line may be in the middle of that conversation (12/19).
 */
export default function TextButton({ cardId, phone, name, repName, canText, onSent }: Props) {
  const [step, setStep] = useState<'idle' | 'drafting' | 'review' | 'sending' | 'sent'>('idle');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [thread, setThread] = useState<CardText[]>([]);

  const firstName = (name || '').trim().split(/\s+/)[0] || 'this lead';
  const busy = step === 'drafting' || step === 'sending';

  // A card without a phone number already says so; someone who cannot text from here sees no button
  if (!phone || !repName || !canText) return null;

  async function makeDraft() {
    if (busy) return;
    setStep('drafting');
    setError(null);
    try {
      const res = await fetch('/api/sms/card-draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cardId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setError(data.error || `The draft could not be written (${res.status}).`);
        setStep('idle');
        return;
      }
      setText(String(data.draft ?? ''));
      setThread(Array.isArray(data.thread) ? data.thread : []);
      setStep('review');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reach the portal.');
      setStep('idle');
    }
  }

  async function send() {
    if (busy || !text.trim()) return;
    setStep('sending');
    setError(null);
    try {
      const res = await fetch('/api/sms/card-send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cardId, body: text }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setError(data.error || `The text was not sent (${res.status}).`);
        setStep('review');
        return;
      }
      setStep('sent');
      onSent?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reach the portal.');
      setStep('review');
    }
  }

  const reviewing = step === 'review' || step === 'sending';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
      {reviewing ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, border: '1px solid var(--border)', borderRadius: 8, background: 'var(--surface)', width: 'min(440px, 100%)' }}>
          <span style={{ fontSize: 12, color: 'var(--muted)' }}>Text to {firstName} · {phone}</span>
          {thread.length > 0 && (
            <div aria-label="Texts so far with this lead" style={{ display: 'flex', flexDirection: 'column', gap: 3, padding: '8px 10px', background: 'var(--background)', border: '1px solid var(--border)', borderRadius: 6, maxHeight: 170, overflowY: 'auto' }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted)' }}>Texts so far, oldest first</span>
              {thread.map((item, i) => (
                <span key={i} style={{ fontSize: 12, lineHeight: 1.45, color: 'var(--text)' }}>
                  <strong>{item.who}:</strong> {item.text}
                </span>
              ))}
            </div>
          )}
          <textarea
            value={text}
            onChange={e => setText(e.target.value)}
            rows={3}
            maxLength={MAX_CHARS}
            disabled={step === 'sending'}
            aria-label={`Text to ${firstName}`}
            style={{ width: '100%', boxSizing: 'border-box', padding: '8px 10px', fontSize: 13, lineHeight: 1.45, color: 'var(--text)', background: 'var(--background)', border: '1px solid var(--border)', borderRadius: 6, resize: 'vertical' }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>{text.trim().length}/{MAX_CHARS}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" onClick={() => { setText(''); setThread([]); setStep('idle'); }} disabled={step === 'sending'} className="text-button" style={{ ...buttonStyle, background: 'none' }}>
                Discard
              </button>
              <button type="button" onClick={send} disabled={step === 'sending' || !text.trim()} className="text-button"
                style={{ ...buttonStyle, background: '#16a34a', borderColor: '#15803d', color: '#fff', opacity: step === 'sending' ? 0.7 : 1 }}>
                {step === 'sending' ? 'Sending…' : 'Send text'}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" onClick={makeDraft} disabled={step === 'drafting' || step === 'sent'} className="text-button" style={{ ...buttonStyle, opacity: step === 'drafting' ? 0.7 : 1 }}>
            {step === 'drafting' ? 'Drafting…' : `💬 Text ${firstName}`}
          </button>
          {step === 'sent' && (
            <span role="status" style={{ fontSize: 12, color: '#16a34a', fontWeight: 600 }}>✅ Text sent to {firstName}</span>
          )}
        </div>
      )}
      {error && (
        <span role="alert" style={{ fontSize: 12, color: '#f87171', maxWidth: 420 }}>{error}</span>
      )}
    </div>
  );
}
