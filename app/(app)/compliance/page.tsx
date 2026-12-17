import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { complianceChecks, listDeadlines, listRecommendations, syncRecommendations } from '@/lib/compliance.ts';
import { all } from '@/lib/db.ts';
import { Badge, Card, Empty, Money, PageHeader, Table, Td, link } from '@/components/ui';
import { RETURN_STATUSES } from '@/lib/constants.ts';
import { addMonths, daysBetween, formatDate, todayISO } from '@/lib/dates.ts';
import { reviewRec } from '../../actions/books';

export const metadata = { title: 'Compliance' };

export default async function Compliance() {
  const a = await appContext();
  const today = todayISO();
  const checks = complianceChecks(a.ctx);
  const deadlines = listDeadlines(a.ctx, { from: addMonths(today, -12), to: addMonths(today, 12) });
  syncRecommendations(a.ctx);
  const recs = listRecommendations(a.ctx);
  const payments = all<{ tax_type: string; payment_date: string; amount: number; reference: string | null }>('SELECT * FROM tax_payments WHERE organisation_id=? ORDER BY payment_date DESC LIMIT 20', a.org.id);
  const order = { error: 0, warning: 1, info: 2 } as const;
  return (
    <>
      <PageHeader title="Compliance" subtitle="What needs doing to stay up to date with SARS, ranked by urgency." />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Issues">
          {checks.length ? (
            <ul className="divide-y divide-slate-100">
              {[...checks].sort((x, y) => order[x.severity] - order[y.severity]).map((c) => (
                <li key={c.key} className="flex items-start gap-3 py-2.5 text-sm">
                  <Badge value={c.severity} label={c.severity === 'error' ? 'urgent' : c.severity === 'warning' ? 'review' : 'info'} />
                  <div className="flex-1"><span className="text-xs uppercase text-slate-500">{c.area}</span><br /><Link href={c.link} className="text-slate-800 hover:underline">{c.message}</Link></div>
                </li>
              ))}
            </ul>
          ) : <Empty>Everything is up to date.</Empty>}
        </Card>
        <Card title="AI financial insights" className="scroll-mt-6" >
          <div id="insights" />
          {recs.length ? (
            <ul className="divide-y divide-slate-100">
              {recs.map((r) => (
                <li key={r.id} className="py-3 text-sm">
                  <div className="flex items-start gap-2"><Badge value={r.basis} /><span className="flex-1">{r.recommendation}</span></div>
                  <div className="mt-2 flex items-center gap-3 text-xs">
                    <span className="text-slate-500">Source: {r.source}</span>
                    {r.refs?.link && <Link className={link} href={r.refs.link}>View records</Link>}
                    {a.can('capture') && <>
                      <form action={reviewRec}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="status" value="accepted" /><button className="text-emerald-700 hover:underline">Accept</button></form>
                      <form action={reviewRec}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="status" value="dismissed" /><button className="text-slate-500 hover:underline">Dismiss</button></form>
                    </>}
                  </div>
                </li>
              ))}
            </ul>
          ) : <Empty>No open insights.</Empty>}
          <p className="mt-3 text-xs text-slate-500">Facts come from your records; estimates and assumptions are labelled. Insights never change your books.</p>
        </Card>
      </div>
      <Card title="SARS deadlines" className="mt-6">
        <Table head={['Return', 'Period', 'Due', 'Return status', '']} empty={!deadlines.length}>
          {deadlines.map((d) => {
            const done = ['submitted', 'acknowledged'].includes(d.return_status ?? '');
            const days = d.due_date ? daysBetween(today, d.due_date) : null;
            return (
              <tr key={d.id}>
                <Td>{d.tax_type}</Td><Td>{d.tax_period}</Td>
                <Td>{d.due_date ? formatDate(d.due_date) : <span className="text-slate-500" title={d.basis ?? ''}>Check SARS</span>}</Td>
                <Td>{d.return_status ? <Badge value={d.return_status} label={RETURN_STATUSES[d.return_status as keyof typeof RETURN_STATUSES]} /> : <span className="text-slate-500">Not started</span>}</Td>
                <Td>{done ? <Badge value="done" label="filed" /> : days == null ? '' : <Badge value={days < 0 ? 'overdue' : days <= 14 ? 'due_soon' : 'upcoming'} label={days < 0 ? `${-days} days late` : `in ${days} days`} />}
                  {d.return_id ? <Link className={`ml-2 ${link}`} href={`/tax/${d.return_id}`}>Open</Link> : ''}</Td>
              </tr>
            );
          })}
        </Table>
        <p className="mt-3 text-xs text-slate-500">Due dates follow SARS rules for eFiling; public holidays are not yet taken into account, so file a day early when a due date falls near one. Confirm ITR12 filing season dates on the SARS website each year.</p>
      </Card>
      <Card title="Tax payments recorded" className="mt-6">
        <Table head={['Tax', 'Date', 'Reference', 'Amount']} empty={!payments.length}>
          {payments.map((p, i) => <tr key={i}><Td>{p.tax_type}</Td><Td>{formatDate(p.payment_date)}</Td><Td>{p.reference ?? '—'}</Td><Td className="text-right"><Money cents={p.amount} /></Td></tr>)}
        </Table>
      </Card>
    </>
  );
}
