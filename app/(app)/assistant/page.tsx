import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { conversationHistory, latestConversation } from '@/lib/ai/agents.ts';
import { aiConfigured } from '@/lib/ai/client.ts';
import { Chat } from '@/components/Chat';
import { Notice, PageHeader } from '@/components/ui';

export const metadata = { title: 'AI assistant' };

export default async function Assistant({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  const a = await appContext();
  const sp = await searchParams;
  const id = sp.new ? null : latestConversation(a.ctx);
  const history = id ? conversationHistory(a.ctx, id) : [];
  return (
    <>
      <PageHeader title="AI assistant" subtitle="A supervisor agent with document, bookkeeping, reconciliation, tax, compliance and reporting specialists."
        actions={<Link href="/assistant?new=1" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">New conversation</Link>} />
      {!aiConfigured() && <Notice tone="warning">Set ANTHROPIC_API_KEY on the server to enable the assistant. Everything else in TaxPilot works without it.</Notice>}
      <Chat key={id ?? 'new'} initial={history} conversationId={id} enabled={aiConfigured()} />
      <p className="mt-2 text-xs text-slate-500">ID and account numbers are masked before anything is sent to the AI. Tax figures come from the tax engine, not from the AI. AI answers can be wrong – check before acting.</p>
    </>
  );
}
