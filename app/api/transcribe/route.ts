import { NextRequest, NextResponse } from 'next/server';
import { createClient as createPortalClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';

export const maxDuration = 60;

// Domain vocabulary — steers the transcription model toward our terms
const VOCAB_PROMPT =
  'You are a speech-to-text engine. Transcribe the attached audio verbatim into plain English text. ' +
  'Output ONLY the transcription — no commentary, no labels, no quotes. ' +
  'If there is no discernible speech, output nothing at all. ' +
  'Context: portal chat for a custom home design company. Common terms: Barnhaus, barndominium, ' +
  'Empower Building, Showcase Builders, CW Custom Builders, Modern Dwellings, ' +
  'Juanito, Vanessa, Atlas, Esry, Finley, Relay, Codie, Blueprint, ' +
  'Michael, Mitch, Mitchell, Larry, Shannon, Zunaira, Arooba, ' +
  'render, Revit, floor plan, elevation, D1, D2, D3 revision, punch list, ' +
  'steel frame, Spring Mountain, study set, design concierge, CRM, lead, deal.';

// gemini-3-flash-preview intermittently stalled 40s+ on audio (verified 2026-08-27) —
// 2.5-flash transcribes the same clips in ~1s with identical accuracy. Stay on stable.
const GEMINI_MODEL = 'gemini-2.5-flash';
const GEMINI_TIMEOUT_MS = 20_000; // per attempt; normal transcription is ~1-3s

export async function POST(req: NextRequest) {
  const supabase = await createPortalClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let audio: File | null = null;
  let durationSec = 0;
  try {
    const formData = await req.formData();
    audio = formData.get('audio') as File | null;
    durationSec = parseFloat((formData.get('duration') as string) ?? '') || 0;
  } catch {
    return NextResponse.json({ error: 'Invalid form data' }, { status: 400 });
  }
  if (!audio || audio.size === 0) {
    return NextResponse.json({ error: 'Missing audio' }, { status: 400 });
  }
  if (audio.size > 20 * 1024 * 1024) {
    return NextResponse.json({ error: 'Audio too large (max 20 MB)' }, { status: 413 });
  }

  const mimeType = audio.type?.split(';')[0] || 'audio/webm';
  const raw = Buffer.from(await audio.arrayBuffer());

  // Retention (Michael directive 2026-12-05): every voice recording is saved to
  // the private `voice-notes` bucket for ≥7 days BEFORE transcription is
  // attempted — a failed transcription can never lose the audio again. The
  // 2026-12-04 S-26 20-min walkthrough died unrecoverable because nothing ever
  // hit disk. Save failures are logged, never blocking transcription.
  let savedPath: string | null = null;
  try {
    const admin = createAdminClient();
    const ext = mimeType.includes('mp4') || mimeType.includes('m4a') ? 'm4a' : 'webm';
    savedPath = `${Date.now()}-${user.id}-${Math.round(durationSec)}s.${ext}`;
    const { error: upErr } = await admin.storage
      .from('voice-notes')
      .upload(savedPath, raw, { contentType: mimeType });
    if (upErr) {
      console.error('[transcribe] voice-note retention save failed:', upErr.message);
      savedPath = null;
    } else {
      void purgeOldVoiceNotes(admin).catch(() => {});
    }
  } catch (e) {
    console.error('[transcribe] voice-note retention threw:', e);
    savedPath = null;
  }

  const apiKey = process.env.GOOGLE_AI_STUDIO_KEY;
  if (!apiKey) {
    console.error('[transcribe] GOOGLE_AI_STUDIO_KEY not set');
    return NextResponse.json({ error: 'Transcription failed', savedPath }, { status: 502 });
  }

  const bytes = raw.toString('base64');

  const body = JSON.stringify({
    contents: [
      {
        parts: [
          { text: VOCAB_PROMPT },
          { inlineData: { mimeType, data: bytes } },
        ],
      },
    ],
    generationConfig: { temperature: 0, thinkingConfig: { thinkingBudget: 0 } },
  });

  // Two attempts with a hard timeout each — the preview model occasionally hangs
  // or returns an empty candidate; without this the request stalled indefinitely.
  for (let attempt = 1; attempt <= 2; attempt++) {
    let r: Response;
    try {
      r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          // Long clips (>4 min) need more than the 20s short-clip budget —
          // audio processing time scales with duration.
          signal: AbortSignal.timeout(durationSec > 240 ? 45_000 : GEMINI_TIMEOUT_MS),
        }
      );
    } catch (e) {
      console.error(`[transcribe] Gemini attempt ${attempt} failed:`, e instanceof Error ? e.message : e);
      continue;
    }

    if (!r.ok) {
      const errText = await r.text().catch(() => '');
      console.error(`[transcribe] Gemini error (attempt ${attempt})`, r.status, errText.slice(0, 300));
      // 4xx other than 429 won't get better on retry
      if (r.status >= 400 && r.status < 500 && r.status !== 429) break;
      continue;
    }

    const d = await r.json().catch(() => null);
    const text: string =
      d?.candidates?.[0]?.content?.parts
        ?.map((p: { text?: string }) => p.text ?? '')
        .join('')
        .trim() ?? '';

    const finishReason: string | undefined = d?.candidates?.[0]?.finishReason;
    if (!text && finishReason && finishReason !== 'STOP') {
      console.error(`[transcribe] empty result, finishReason=${finishReason} (attempt ${attempt})`);
      continue; // flaky/blocked candidate — retry once
    }

    // Hallucination guard: speech tops out around ~3 words/sec sustained.
    // A transcript far denser than the clip could physically contain means
    // the model invented text from silence/noise (e.g. an accidental mic tap
    // produced a full fabricated meeting monologue on 2026-09-18).
    if (text && durationSec > 0) {
      const words = text.split(/\s+/).filter(Boolean).length;
      if (words > 12 && words / durationSec > 4.5) {
        console.warn(
          `[transcribe] rejected likely hallucination: ${words} words from ${durationSec}s clip ` +
          `(${(words / durationSec).toFixed(1)} wps): "${text.slice(0, 80)}…"`
        );
        return NextResponse.json({ text: '', savedPath });
      }
    }

    return NextResponse.json({ text, savedPath });
  }

  return NextResponse.json({ error: 'Transcription failed', savedPath }, { status: 502 });
}

/** 7-day retention cleanup — opportunistic, runs after each successful save. */
const VOICE_NOTE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
async function purgeOldVoiceNotes(admin: ReturnType<typeof createAdminClient>) {
  const { data, error } = await admin.storage.from('voice-notes').list('', { limit: 1000 });
  if (error || !data) return;
  // storage-js's FileObject typing varies by version — the REST response
  // carries created/updated, but not every version types them. Treat loosely.
  const objs = data as Array<{ name?: string; updated?: string | null; created?: string | null }>;
  const cutoff = Date.now() - VOICE_NOTE_RETENTION_MS;
  const stale = objs
    .filter((o) => {
      // Path format is <epoch_ms>-<userId>-<duration>s.<ext> — name-parsed time
      // is primary; storage `updated`/`created` is the fallback.
      const fromName = Number((o.name ?? '').split('-')[0]);
      const t = fromName > 1e12 ? fromName : Date.parse(o.updated ?? o.created ?? '') || 0;
      return t > 0 && t < cutoff;
    })
    .map((o) => o.name as string);
  if (stale.length > 0) {
    const { error: delErr } = await admin.storage.from('voice-notes').remove(stale);
    if (!delErr) console.log(`[transcribe] purged ${stale.length} voice note(s) past 7-day retention`);
  }
}
