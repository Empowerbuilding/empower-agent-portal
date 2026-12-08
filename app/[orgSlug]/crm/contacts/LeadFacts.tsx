'use client';

import { Fragment, useState } from 'react';
import {
  BUYING_SIGNAL_TOTAL,
  NOT_RATED_LABEL,
  getTierInfo,
  labelFor,
  readSalesBrainOutput,
  type DesignConciergeFact,
  type LeadFactKind,
  type SalesBrainRun,
  type SignalFacts,
  type Tier,
} from '@/lib/leadSignals';

// Shared by the Contacts list and the contact page: the buying-signal tier badge,
// fact chips and the facts card. Styles match the existing lead score badge.

const TIER_STYLES: Record<Tier | 'unrated', { bg: string; color: string }> = {
  ready: { bg: '#dcfce7', color: '#15803d' },
  strong: { bg: '#ede9fe', color: '#7c3aed' },
  promising: { bg: '#fef3c7', color: '#b45309' },
  early: { bg: '#f3f4f6', color: '#6b7280' },
  unrated: { bg: '#f3f4f6', color: '#9ca3af' },
};

/** "Ready", "Strong", "Promising", "Early" or "Not rated yet" — sits beside the lead score badge. */
export function TierBadge({ tier, label }: { tier: Tier; label: string }) {
  const s = TIER_STYLES[label === NOT_RATED_LABEL ? 'unrated' : tier];
  return (
    <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: 11, fontWeight: 600, background: s.bg, color: s.color }}>
      {label}
    </span>
  );
}

export function ContactTierBadge({ contact }: { contact: SignalFacts }) {
  const { tier, label } = getTierInfo(contact);
  return <TierBadge tier={tier} label={label} />;
}

/** A short chip for one stored fact ("Owns land"), optionally named ("Land: Owns land"). */
export function FactChip({ label, value }: { label?: string; value: string | null }) {
  const missing = value == null;
  return (
    <span
      style={{
        padding: '3px 9px', borderRadius: 4, fontSize: 11, fontWeight: 500,
        background: 'var(--sidebar-bg)', border: '1px solid var(--border)',
        color: missing ? 'var(--muted)' : 'var(--text)', fontStyle: missing ? 'italic' : 'normal',
      }}
    >
      {label && <span style={{ color: 'var(--muted)', marginRight: 4 }}>{label}:</span>}
      {missing ? '—' : value}
    </span>
  );
}

const FACT_CHIPS: { kind: LeadFactKind; label: string }[] = [
  { kind: 'project_stage', label: 'Stage' },
  { kind: 'land_status', label: 'Land' },
  { kind: 'financing_status', label: 'Financing' },
  { kind: 'budget_range', label: 'Budget' },
  { kind: 'timeline', label: 'Timeline' },
];

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

const shortDate = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** Characters of the Design Concierge summary shown before "Show more" */
const CONCIERGE_PREVIEW_CHARS = 300;

/** "Finished a Design Concierge" — the date and the start of the summary note, expandable to all of it */
export function DesignConciergeFactLine({ designConcierge }: { designConcierge: DesignConciergeFact }) {
  const [expanded, setExpanded] = useState(false);
  const full = designConcierge.summary;
  const clipped = full.length > CONCIERGE_PREVIEW_CHARS;
  const shown = clipped && !expanded ? `${full.slice(0, CONCIERGE_PREVIEW_CHARS)}…` : full;

  return (
    <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', fontSize: 12, color: 'var(--muted)' }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>Finished a Design Concierge</span>
        {/* The server and the browser may sit in different time zones */}
        {designConcierge.created_at && <span suppressHydrationWarning>{shortDate(designConcierge.created_at)}</span>}
      </div>
      <div className="contact-row-meta" style={{ fontSize: 13, color: 'var(--text)', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
        {shown}
      </div>
      {clipped && (
        <button type="button" className="call-list-action" onClick={() => setExpanded(v => !v)} aria-expanded={expanded}
          style={{ alignSelf: 'flex-start', padding: '4px 10px', background: 'none', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--accent)', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}

export interface BuyingSignalsCardProps {
  contact: SignalFacts;
  salesBrainRun?: SalesBrainRun | null;
  /** The contact's finished Design Concierge, when it has one */
  designConcierge?: DesignConciergeFact | null;
  /** False hides the five fact chips (for CRMs that have no lead-fact columns) */
  showFactChips?: boolean;
}

/**
 * The budget as the caller put it into words, as Sales Brain wrote it down.
 * A budget stated on a call replaces the form answer (Mitch, 12/7), so the exact
 * words stay visible beside the budget chip.
 */
function StatedBudgetWords({ text }: { text: string }) {
  return (
    <span
      style={{
        padding: '3px 9px', borderRadius: 4, fontSize: 11,
        background: 'var(--sidebar-bg)', border: '1px solid var(--border)',
        color: 'var(--text)', fontStyle: 'italic', overflowWrap: 'anywhere', maxWidth: '100%',
      }}
    >
      <span style={{ color: 'var(--muted)', fontStyle: 'normal' }}>In their words: </span>
      {text}
    </span>
  );
}

/**
 * Facts card for the contact page: tier badge, "n of 5 buying signals", the five
 * form answers as chips (with the caller's own budget wording beside the budget
 * chip), a finished Design Concierge, and the latest graded Sales Brain run when
 * one exists.
 */
export function BuyingSignalsCard({ contact, salesBrainRun, designConcierge = null, showFactChips = true }: BuyingSignalsCardProps) {
  const { tier, label, signals, boosters } = getTierInfo({ ...contact, design_concierge: designConcierge != null });
  const brain = salesBrainRun ? readSalesBrainOutput(salesBrainRun.output) : null;
  const statedBudget = brain?.budgetStated ?? null;

  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden', background: 'var(--surface)' }}>
      <div style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <TierBadge tier={tier} label={label} />
          <span style={{ fontSize: 13, color: 'var(--text)' }}>
            <strong>{signals.length}</strong> of {BUYING_SIGNAL_TOTAL} buying signals
          </span>
        </div>
        {showFactChips && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {FACT_CHIPS.map(f => (
              <Fragment key={f.kind}>
                <FactChip label={f.label} value={labelFor(f.kind, contact[f.kind]) || null} />
                {f.kind === 'budget_range' && statedBudget && <StatedBudgetWords text={statedBudget} />}
              </Fragment>
            ))}
            {/* The boosters beside the facts: one of them lifts a lead with a single buying signal to Promising */}
            {boosters.map(b => <FactChip key={b.key} value={b.label} />)}
          </div>
        )}
        {/* A CRM without fact chips has no chip row to sit beside */}
        {!showFactChips && (statedBudget || boosters.length > 0) && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {statedBudget && <StatedBudgetWords text={statedBudget} />}
            {boosters.map(b => <FactChip key={b.key} value={b.label} />)}
          </div>
        )}

        {designConcierge && <DesignConciergeFactLine designConcierge={designConcierge} />}

        {brain && (
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12, color: 'var(--muted)' }}>
              <span>Sales Brain grade</span>
              <span style={{ padding: '2px 9px', borderRadius: 5, fontSize: 12, fontWeight: 700, background: 'var(--sidebar-bg)', border: '1px solid var(--border)', color: 'var(--text)' }}>
                {text(salesBrainRun?.grade) ?? '—'}
              </span>
              {text(salesBrainRun?.source) && <span>from {String(salesBrainRun?.source).replace(/_/g, ' ')}</span>}
              {salesBrainRun?.created_at && (
                <span suppressHydrationWarning>{shortDate(salesBrainRun.created_at)}</span>
              )}
            </div>
            <div style={{ fontSize: 13, color: 'var(--text)', lineHeight: 1.5 }}>
              <span style={{ color: 'var(--muted)', fontWeight: 600 }}>Reason: </span>
              {brain.reason ?? '—'}
            </div>
            <div style={{ fontSize: 13, color: 'var(--text)', lineHeight: 1.5 }}>
              <span style={{ color: 'var(--muted)', fontWeight: 600 }}>Next step: </span>
              {brain.nextAction ?? '—'}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
