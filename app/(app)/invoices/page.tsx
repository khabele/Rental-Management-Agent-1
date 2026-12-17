import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { listInvoices } from '@/lib/invoices.ts';
import { Badge, Card, Input, Money, PageHeader, Table, Td, Tabs, link } from '@/components/ui';
import { formatDate, todayISO } from '@/lib/dates.ts';

export const metadata = { title: 'Invoices' };

export default async function Invoices({ searchParams }: { searchParams: Promise<{ kind?: string; q?: string }> }) {
  const a = await appContext();
  const sp = await searchParams;
  const kind = sp.kind === 'purchase' ? 'purchase' : 'sales';
  const rows = listInvoices(a.ctx, { kind, q: sp.q }).filter((i) => i.status !== 'void');
  const today = todayISO();
  return (
    <>
      <PageHeader title="Invoices" subtitle="Sales invoices and supplier bills. Each creates a draft journal that is posted after review."
        actions={a.can('capture') && <Link className="inline-flex rounded-lg bg-forest-800 px-4 py-2 text-sm font-medium text-white hover:bg-forest-900" href={`/invoices/new?kind=${kind}`}>New {kind === 'sales' ? 'sales invoice' : 'supplier invoice'}</Link>} />
      <Tabs current={kind} items={[{ key: 'sales', label: 'Sales (customers)', href: '/invoices?kind=sales' }, { key: 'purchase', label: 'Supplier invoices', href: '/invoices?kind=purchase' }]} />
      <form className="mb-4 flex gap-2" action="/invoices"><input type="hidden" name="kind" value={kind} /><Input name="q" defaultValue={sp.q} placeholder="Search number or name" /><button className="rounded-lg border border-slate-300 bg-white px-3 text-sm">Search</button></form>
      <Card>
        <Table head={['Number', kind === 'sales' ? 'Customer' : 'Supplier', 'Date', 'Due', 'Total', 'Outstanding', 'Status']} empty={!rows.length}>
          {rows.map((i) => {
            const overdue = i.status === 'open' && i.due_date && i.due_date < today;
            return (
              <tr key={i.id}>
                <Td><Link className={link} href={`/invoices/${i.id}`}>{i.invoice_number}</Link></Td>
                <Td>{i.party}</Td><Td>{formatDate(i.invoice_date)}</Td><Td>{formatDate(i.due_date)}</Td>
                <Td className="text-right"><Money cents={i.total} /></Td>
                <Td className="text-right">{i.status === 'draft' ? '—' : <Money cents={i.total - i.paid} />}</Td>
                <Td><Badge value={overdue ? 'overdue' : i.status} /></Td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </>
  );
}
