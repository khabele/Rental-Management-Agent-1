import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { listEntries } from '@/lib/ledger.ts';
import { Badge, Card, Money, PageHeader, Pager, Tabs, Input, link, Notice } from '@/components/ui';
import { BulkPost } from '@/components/BulkPost';
import { formatDate } from '@/lib/dates.ts';

export const metadata = { title: 'Journals' };
const PER = 50;

export default async function Journals({ searchParams }: { searchParams: Promise<{ status?: string; q?: string; page?: string }> }) {
  const a = await appContext();
  const sp = await searchParams;
  const status = sp.status ?? 'draft';
  const page = Math.max(1, Number(sp.page) || 1);
  const { rows, count } = listEntries(a.ctx, { status, q: sp.q, limit: PER, offset: (page - 1) * PER });
  const drafts = listEntries(a.ctx, { status: 'draft', limit: 1 }).count;
  const qs = (p: number) => `/journals?status=${status}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ''}&page=${p}`;
  return (
    <>
      <PageHeader title="Journals" subtitle="Every transaction is a balanced double entry. Drafts become part of the books only when posted."
        actions={a.can('capture') && <Link className="inline-flex rounded-lg bg-forest-800 px-4 py-2 text-sm font-medium text-white hover:bg-forest-900" href="/journals/new">New journal</Link>} />
      <Tabs current={status} items={[
        { key: 'draft', label: `Drafts to post (${drafts})`, href: '/journals?status=draft' },
        { key: 'posted', label: 'Posted', href: '/journals?status=posted' },
        { key: 'reversed', label: 'Reversed', href: '/journals?status=reversed' },
        { key: 'all', label: 'All', href: '/journals?status=all' },
      ]} />
      {status === 'draft' && drafts > 0 && !a.can('post') && <Notice tone="info">Your role can prepare drafts. An owner or accountant must post them.</Notice>}
      <form className="mb-4 flex gap-2" action="/journals"><input type="hidden" name="status" value={status} /><Input name="q" defaultValue={sp.q} placeholder="Search description or entry number" /><button className="rounded-lg border border-slate-300 bg-white px-3 text-sm">Search</button></form>
      <Card>
        <BulkPost enabled={status === 'draft' && a.can('post')} rows={rows.map((e) => ({
          id: e.id,
          cells: [
            <Link key="n" className={link} href={`/journals/${e.id}`}>#{e.entry_number}</Link>,
            formatDate(e.entry_date),
            <span key="d">{e.description}{e.created_by_agent && <span className="ml-2 rounded bg-sky-50 px-1.5 text-xs text-sky-800">AI {e.created_by_agent}</span>}</span>,
            e.source,
            <Money key="m" cents={e.total} />,
            <Badge key="s" value={e.status} />,
          ],
        }))} head={['Entry', 'Date', 'Description', 'Source', 'Amount', 'Status']} />
        <Pager page={page} pages={Math.ceil(count / PER)} makeHref={qs} />
      </Card>
    </>
  );
}
