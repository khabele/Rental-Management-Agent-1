import { appContext } from '@/lib/session.ts';
import { all, get } from '@/lib/db.ts';
import { requireAccess } from '@/lib/access.ts';
import { Badge, Card, Input, PageHeader, Pager, Table, Td } from '@/components/ui';
import { formatDateTime } from '@/lib/dates.ts';

export const metadata = { title: 'Audit trail' };
const PER = 100;

export default async function Audit({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  const a = await appContext();
  requireAccess(a.ctx, 'manage_org');
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  const q = sp.q?.trim() ? `%${sp.q.trim()}%` : '%';
  const rows = all<{ id: string; created_at: string; actor: string; action: string; resource_type: string | null; metadata: string; name: string | null }>(
    `SELECT l.*, p.full_name AS name FROM audit_logs l LEFT JOIN profiles p ON p.id=l.user_id WHERE l.organisation_id=? AND (l.action LIKE ? OR p.full_name LIKE ?)
      ORDER BY l.created_at DESC LIMIT ? OFFSET ?`, a.org.id, q, q, PER, (page - 1) * PER);
  const n = get<{ n: number }>('SELECT COUNT(*) AS n FROM audit_logs l LEFT JOIN profiles p ON p.id=l.user_id WHERE l.organisation_id=? AND (l.action LIKE ? OR p.full_name LIKE ?)', a.org.id, q, q)!.n;
  return (
    <>
      <PageHeader title="Audit trail" subtitle="Every important action – who, what and when. The log is append-only and cannot be edited or deleted." />
      <form className="mb-4 flex gap-2" action="/audit"><Input name="q" defaultValue={sp.q} placeholder="Filter by action or person, e.g. tax_return" /><button className="rounded-lg border border-slate-300 bg-white px-3 text-sm">Filter</button></form>
      <Card>
        <Table head={['When', 'Who', 'Action', 'Details']} empty={!rows.length}>
          {rows.map((r) => (
            <tr key={r.id}>
              <Td>{formatDateTime(r.created_at)}</Td>
              <Td>{r.name ?? '—'} {r.actor !== 'user' && <Badge value="info" label={r.actor === 'agent' ? 'AI' : r.actor} />}</Td>
              <Td className="font-mono text-xs">{r.action}</Td>
              <Td className="max-w-md truncate font-mono text-xs text-slate-500" >{r.metadata === '{}' ? '' : r.metadata}</Td>
            </tr>
          ))}
        </Table>
        <Pager page={page} pages={Math.ceil(n / PER)} makeHref={(p) => `/audit?page=${p}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ''}`} />
      </Card>
    </>
  );
}
