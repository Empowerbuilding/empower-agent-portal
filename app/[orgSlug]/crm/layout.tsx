import { createClient } from '@/lib/supabase/server';
import { crmHasLeadFactColumns } from '@/lib/callList';
import CrmSubNav from './CrmSubNav';

interface Props {
  children: React.ReactNode;
  params: Promise<{ orgSlug: string }>;
}

export default async function CrmLayout({ children, params }: Props) {
  const { orgSlug } = await params;
  const supabase = await createClient();
  const { data: org } = await supabase.from('organizations').select('slug, id, crm_mode, cross_sell_enabled, monetization_enabled, crm_supabase_url, crm_supabase_key').eq('slug', orgSlug).single();

  const crmMode = org?.crm_mode ?? 'b2b';
  const crossSellEnabled = org?.cross_sell_enabled ?? false;

  // The Call list reads lead-fact columns that only some CRMs have, so its tab is
  // shown only where they exist. The probe that decides cannot fail this layout:
  // only the missing-column error hides the tab.
  const callListEnabled =
    crmMode === 'b2c' && !!org?.crm_supabase_url && !!org?.crm_supabase_key
      ? await crmHasLeadFactColumns(org.crm_supabase_url, org.crm_supabase_key)
      : false;

  // Monetization cockpit: org flag + owner/admin role (referral economics above the sales floor)
  let monetizationEnabled = false;
  if (org?.monetization_enabled && org?.id) {
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const { data: pu } = await supabase.from('portal_users').select('role').eq('supabase_auth_id', user.id).eq('org_id', org.id).maybeSingle();
      monetizationEnabled = !!pu && ['owner', 'admin'].includes(pu.role);
    }
  }

  const b2cTabs = [
    { label: 'Contacts', href: `/${orgSlug}/crm/contacts` },
    ...(callListEnabled ? [{ label: 'Call list', href: `/${orgSlug}/crm/call-list` }] : []),
    { label: 'Pipeline', href: `/${orgSlug}/crm/pipeline` },
    { label: 'Deals', href: `/${orgSlug}/crm/deals` },
    { label: 'Tasks', href: `/${orgSlug}/crm/tasks` },
    { label: 'Companies', href: `/${orgSlug}/crm/companies` },
    ...(crossSellEnabled ? [{ label: 'Cross-sell', href: `/${orgSlug}/crm/cross-sell` }] : []),
    ...(monetizationEnabled ? [{ label: 'Monetization', href: `/${orgSlug}/crm/monetization` }] : []),
  ];

  const b2bTabs = [
    { label: 'Companies', href: `/${orgSlug}/crm`, exact: true },
    { label: 'Contacts', href: `/${orgSlug}/crm/contacts` },
    { label: 'Pipeline', href: `/${orgSlug}/crm/deals` },
    { label: 'Tasks', href: `/${orgSlug}/crm/tasks` },
  ];

  const tabs = crmMode === 'b2c' ? b2cTabs : b2bTabs;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <CrmSubNav tabs={tabs} orgSlug={orgSlug} />
      <div style={{ flex: 1, overflow: 'auto' }}>
        {children}
      </div>
    </div>
  );
}
