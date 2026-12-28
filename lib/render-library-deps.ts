import { createClient } from '@supabase/supabase-js';
import type { LibraryDeps } from './render-library';

// The settings of the portal app as the two gallery routes need them: who to ask, and with what.
// A setting that is missing leaves its source out; the gallery then names it as not read.

/** Where the Render Studio keeps its table. */
export const RENDER_TOOL_URL = 'https://weqooskgyaeryoekbhzi.supabase.co';

export function libraryDepsFromEnv(env: Record<string, string | undefined> = process.env): LibraryDeps {
  const cloudName = env.CLOUDINARY_CLOUD_NAME;
  const cloudKey = env.CLOUDINARY_API_KEY;
  const cloudSecret = env.CLOUDINARY_API_SECRET;
  const crmUrl = env.CRM_SUPABASE_URL;
  const crmKey = env.CRM_SUPABASE_KEY;
  return {
    // The portal project with its service key: names the accounts and keeps the marks.
    admin: createClient(env.NEXT_PUBLIC_SUPABASE_URL ?? '', env.SUPABASE_SERVICE_ROLE_KEY ?? '', { auth: { persistSession: false } }),
    renderClient: createClient(RENDER_TOOL_URL, env.RENDER_TOOL_SERVICE_KEY || ''),
    cloudinary: cloudName && cloudKey && cloudSecret ? { cloud: cloudName, key: cloudKey, secret: cloudSecret } : null,
    catalog: crmUrl && crmKey ? { crmUrl, crmKey } : null,
  };
}
