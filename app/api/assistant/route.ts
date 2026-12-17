import { appContext } from '@/lib/session.ts';
import { chat } from '@/lib/ai/agents.ts';
import { friendlyAiError } from '@/lib/ai/client.ts';
import { UserError } from '@/lib/db.ts';

export const maxDuration = 300;

export async function POST(req: Request) {
  const a = await appContext();
  if (a.org.is_practice) return Response.json({ error: 'Open a client organisation to use the assistant.' }, { status: 400 });
  let body: { conversationId?: string; message?: string };
  try { body = await req.json(); } catch { return Response.json({ error: 'Bad request.' }, { status: 400 }); }
  try {
    const out = await chat(a.ctx, body.conversationId || undefined, String(body.message ?? ''));
    return Response.json(out);
  } catch (e) {
    if (e instanceof UserError) return Response.json({ error: e.message }, { status: 400 });
    console.error('assistant', e);
    return Response.json({ error: friendlyAiError(e) }, { status: 502 });
  }
}
