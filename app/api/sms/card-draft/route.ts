import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServiceClient } from '@supabase/supabase-js';
import { leadsCardRequest } from '@/lib/leadCardRequest';
import { dialablePhone, LEADS_COMPANY } from '@/lib/reps';
import { readCardTexts, type TextActivity } from '@/lib/leadCardText';

export const runtime = 'nodejs';

/** The model the portal's other text drafts use */
const MODEL = 'gemini-3-flash-preview';

/** Where the model puts the consultation's booking link, so that it never writes a long address itself */
const BOOK_LINK = '{{BOOK}}';
const WEB_ADDRESS = /https?:\/\/[^\s<>"')\]]+/i;

/** The free 30-minute consultation's booking link, as the playbook gives it */
function bookingLink(playbook: string): string | null {
  const exact = playbook.match(/https:\/\/crm\.empowerbuilding\.ai\/book\/30-minute-consultation\b/);
  if (exact) return exact[0];
  const any = playbook.match(/https:\/\/[^\s<>"')\]]*\/book\/[^\s<>"')\]]+/);
  return any ? any[0] : null;
}

/**
 * The finished draft, or null when the model wrote a web address itself (they come out wrong too
 * often; only the booking link from the playbook is ever put in a text).
 */
function finishDraft(raw: string, link: string | null): string | null {
  const out = cleanDraft(raw);
  if (WEB_ADDRESS.test(out)) return null;
  return out.split(BOOK_LINK).join(link ?? '').trim();
}

/** A draft that came back wrapped in quotes or a code block is unwrapped here */
function cleanDraft(text: string): string {
  let out = text.trim();
  const fenced = out.match(/^```[a-z]*\n([\s\S]*?)\n```$/i);
  if (fenced) out = fenced[1].trim();
  out = out.replace(/^(text|message|sms)\s*:\s*/i, '').trim();
  if (out.length >= 2 && /^["“'‘]/.test(out) && /["”'’]$/.test(out)) out = out.slice(1, -1).trim();
  return out.replace(/\s+\n\s+/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
}

/**
 * POST { cardId } — draft the text a rep could send to the lead on one leads-to-call card.
 *
 * The rep reads and can change the draft before it is sent (app/api/sms/card-send). Nothing is
 * sent or written here.
 */
export async function POST(req: NextRequest) {
  try {
    const ask = await leadsCardRequest(req, 'sms:card-draft', 12);
    if (!ask.ok) return ask.response;
    const phone = dialablePhone(ask.meta.contact_phone);
    if (!phone) {
      return NextResponse.json({ ok: false, error: 'This lead has no phone number that can be texted.' }, { status: 400 });
    }

    const { data: org } = await ask.portal
      .from('organizations')
      .select('crm_supabase_url, crm_supabase_key, sms_playbook')
      .eq('id', ask.orgId)
      .maybeSingle();
    const playbook = String(org?.sms_playbook ?? '');

    // What the lead and we have texted so far, newest last (best effort: the card quotes the last text).
    // Our automatic line's texts are in the same thread as a rep's, so the draft knows what was already said.
    let thread = '';
    let exchange: ReturnType<typeof readCardTexts> = [];
    if (org?.crm_supabase_url && org.crm_supabase_key) {
      try {
        const crm = createServiceClient(org.crm_supabase_url, org.crm_supabase_key, { auth: { persistSession: false } });
        const { data: texts } = await crm
          .from('activities')
          .select('activity_type, title, description, metadata, created_at')
          .eq('contact_id', ask.contactId)
          .in('activity_type', ['sms_received', 'sms_sent'])
          .order('created_at', { ascending: false })
          .limit(8);
        exchange = readCardTexts(texts as TextActivity[] | null);
        thread = exchange.map(t => `- ${t.who === 'Automatic line' ? 'Our automatic line' : t.who}: "${t.text}"`).join('\n');
      } catch (err) {
        console.error('[sms/card-draft] text history could not be read:', err instanceof Error ? err.message : String(err));
      }
    }

    const cardText = ask.cardText
      .split('\n')
      .filter(line => !line.startsWith('CRM: '))
      .join('\n')
      .trim();
    const firstName = ask.leadName.split(/\s+/)[0] || 'the lead';

    const systemPrompt = `You draft one short text message for ${ask.rep.name}, a sales rep at ${LEADS_COMPANY}, to send to a lead. ${ask.rep.name} found the lead on a call list and will usually call them after sending it.

Rules:
- Write ONLY the message text: no labels, no quotes, no formatting, no emojis, no hashtags.
- Under 300 characters. One or two short sentences are usually enough.
- Read "Texts so far" first. What our side already said there was said to this lead.
- When the lead has not written back yet, start by saying who is texting: ${ask.rep.name}'s first name and the company, for example "Larry with ${LEADS_COMPANY}".
- When the lead has written back, this text continues that conversation. Do not introduce ${ask.rep.name} or the company again, and do not repeat anything our side already said. End with ${ask.rep.name}'s first name, like "— ${ask.rep.name.split(/\s+/)[0]}".
- Never ask again for an answer our latest text already asked for. When the lead has not answered our latest text, ${ask.rep.name} can say they will call, and ask nothing.
- Build on what the lead asked or said in the notes and in the texts. If they asked a question that is still open, answer it first, and only with facts found in the playbook or the notes. If the answer is not there, have ${ask.rep.name} say they will follow up with the answer; never guess a price, a size, a plan or a date.
- End with a question or a clear next step, and ask for only one thing.
- The playbook says when a consultation may be offered. Offer it in one sentence, and then do not also ask for a call. Do not offer it when the notes show no earlier text from us to this lead, and never offer it again when our side offered it in the texts so far.
- Never write a web address. When the consultation is offered with its booking link, write ${BOOK_LINK} exactly where the link goes and nothing else in its place. No other link is ever put in a text.
- Sound like a person texting: plain, warm and brief. No sales pressure and no buzzwords.
- Never mention AI, automation or that this was drafted for ${ask.rep.name}.
${playbook ? `
# ${LEADS_COMPANY} sales playbook: follow it exactly
${playbook}` : ''}`;

    const userPrompt = [
      `Notes about the lead from ${ask.rep.name}'s call list:`,
      cardText,
      thread ? `\nTexts so far (oldest first):\n${thread}` : '',
      `\nDraft the text ${ask.rep.name} will send to ${firstName}.`,
    ].filter(Boolean).join('\n\n');

    const key = process.env.GOOGLE_AI_STUDIO_KEY;
    if (!key) {
      return NextResponse.json({ ok: false, error: 'Text drafting is not set up on the portal.' }, { status: 500 });
    }
    const geminiKey: string = key;

    /** One draft from the model, as it came back (still to be finished) */
    async function write(reminder: string): Promise<string> {
      const aiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt + reminder }] }],
            generationConfig: { maxOutputTokens: 1024, temperature: 0.7, thinkingConfig: { thinkingBudget: 0 } },
          }),
          cache: 'no-store',
        },
      );
      if (!aiRes.ok) {
        console.error('[sms/card-draft] drafting model returned', aiRes.status);
        throw new Error(`drafting model returned ${aiRes.status}`);
      }
      const aiData = await aiRes.json().catch(() => null);
      return ((aiData?.candidates?.[0]?.content?.parts ?? []) as Array<{ text?: string; thought?: boolean }>)
        .filter(part => part.text && !part.thought)
        .map(part => part.text)
        .join('');
    }

    let draft: string | null;
    try {
      const link = bookingLink(playbook);
      const first = await write('');
      draft = finishDraft(first, link);
      if (draft === null) {
        // The model wrote an address itself: one more try with the rule repeated
        const second = await write(`\n\nReminder: never write a web address. Where the booking link goes, write ${BOOK_LINK}.`);
        draft = finishDraft(second, link);
        if (draft === null) {
          // Last resort: the text goes out without the address
          draft = cleanDraft(second).replace(/https?:\/\/[^\s<>"')\]]+/g, '').replace(/\s*{{BOOK}}\s*$/, '').trim();
        }
      }
    } catch {
      return NextResponse.json(
        { ok: false, error: 'The draft could not be written just now. Try again.' },
        { status: 502 },
      );
    }
    if (!draft) {
      return NextResponse.json({ ok: false, error: 'No draft came back. Try again.' }, { status: 502 });
    }

    return NextResponse.json({ ok: true, draft: draft.slice(0, 600), to: phone, name: ask.leadName, thread: exchange.slice(-6) });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: `Could not draft the text: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 },
    );
  }
}
