'use client';

// Badges shown on CRM contact rows. Shared by the Contacts list and the Call list;
// moved here unchanged from ContactsClient.tsx.

const LEAD_SCORE_STYLES: Record<string, { bg: string; color: string; label: string }> = {
  hot:    { bg: '#fee2e2', color: '#b91c1c', label: 'Hot' },
  medium: { bg: '#fef9c3', color: '#92400e', label: 'Medium' },
  cold:   { bg: '#dbeafe', color: '#1d4ed8', label: 'Cold' },
};

const LIFECYCLE_STYLES: Record<string, { bg: string; color: string }> = {
  subscriber:    { bg: '#f3f4f6', color: '#6b7280' },
  lead:          { bg: '#dbeafe', color: '#1d4ed8' },
  mql:           { bg: '#e0e7ff', color: '#4338ca' },
  sql:           { bg: '#ede9fe', color: '#7c3aed' },
  customer:      { bg: '#dcfce7', color: '#15803d' },
  former_client: { bg: '#f3f4f6', color: '#6b7280' },
  dead:          { bg: '#f3f4f6', color: '#9ca3af' },
};

export function LeadScoreBadge({ score }: { score: string | null }) {
  if (!score) return null;
  const s = LEAD_SCORE_STYLES[score.toLowerCase()] ?? { bg: '#f3f4f6', color: '#6b7280', label: score };
  return (
    <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: 11, fontWeight: 600, background: s.bg, color: s.color }}>{s.label}</span>
  );
}

export function WhaleBadge({ tier, score }: { tier: string | null; score: number | null }) {
  if (!tier || (tier !== 'WHALE' && tier !== 'SOLID' && tier !== 'WARM')) return null;
  const styles: Record<string, { bg: string; color: string }> = {
    WHALE: { bg: '#dbeafe', color: '#1d4ed8' },
    SOLID: { bg: '#e0e7ff', color: '#4338ca' },
    WARM:  { bg: '#f3f4f6', color: '#6b7280' },
  };
  const s = styles[tier];
  return (
    <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: 11, fontWeight: 600, background: s.bg, color: s.color, border: `1px solid ${s.color}33` }}>
      🐋 {tier}{score != null ? ` ${score}` : ''}
    </span>
  );
}

export function LifecyclePill({ stage }: { stage: string | null }) {
  if (!stage) return null;
  const s = LIFECYCLE_STYLES[stage] ?? { bg: '#f3f4f6', color: '#6b7280' };
  const label = stage.replace('_', ' ').replace(/\b\w/g, c => c.toUpperCase());
  return (
    <span style={{ padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 500, background: s.bg, color: s.color }}>
      {label}
    </span>
  );
}

export function OwnerBadge({ ownerId, ownerMap }: { ownerId: string | null; ownerMap: Record<string, string> }) {
  if (!ownerId) return null;
  const name = ownerMap[ownerId];
  if (!name) return null;
  const first = name.split(' ')[0];
  return (
    <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: 11, fontWeight: 500, background: 'var(--sidebar-bg)', color: 'var(--muted)', border: '1px solid var(--border)' }}>
      👤 {first}
    </span>
  );
}
