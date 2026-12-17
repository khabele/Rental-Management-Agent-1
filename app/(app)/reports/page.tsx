import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { buildReport, REPORTS } from '@/lib/reportTables.ts';
import { Card, Field, Input, Money, Notice, PageHeader, Tabs } from '@/components/ui';
import { PrintButton } from '@/components/PrintButton';
import { financialYearFor, todayISO, isISODate } from '@/lib/dates.ts';

export const metadata = { title: 'Reports' };

export default async function Reports({ searchParams }: { searchParams: Promise<{ type?: string; from?: string; to?: string }> }) {
  const a = await appContext();
  const sp = await searchParams;
  const type = (sp.type && sp.type in REPORTS && sp.type !== 'gl' ? sp.type : 'pl') as keyof typeof REPORTS;
  const fy = financialYearFor(todayISO(), a.org.financial_year_end_month);
  const from = isISODate(sp.from) ? sp.from : fy.start, to = isISODate(sp.to) ? sp.to : todayISO();
  const report = buildReport(a.ctx, type, from, to);
  const pointInTime = ['bs', 'tb', 'ar', 'ap', 'fa'].includes(type);
  const q = `from=${from}&to=${to}`;
  return (
    <>
      <PageHeader title="Reports" subtitle="Built from posted entries only."
        actions={<div className="no-print flex gap-2">
          {a.can('export') && <a className="inline-flex rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" href={`/api/export?report=${type}&${q}&format=xlsx`}>Excel</a>}
          {a.can('export') && <a className="inline-flex rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" href={`/api/export?report=${type}&${q}&format=csv`}>CSV</a>}
          <PrintButton />
        </div>} />
      <div className="no-print">
        <Tabs current={type} items={Object.entries(REPORTS).filter(([k]) => k !== 'gl').map(([k, v]) => ({ key: k, label: v, href: `/reports?type=${k}&${q}` }))} />
        <form className="mb-4 flex flex-wrap items-end gap-2" action="/reports">
          <input type="hidden" name="type" value={type} />
          {!pointInTime && <Field label="From"><Input type="date" name="from" defaultValue={from} /></Field>}
          <Field label={pointInTime ? 'As at' : 'To'}><Input type="date" name="to" defaultValue={to} /></Field>
          <button className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm">Update</button>
          <Link className="px-2 py-2 text-sm text-slate-500 hover:underline" href={`/reports?type=${type}&from=${fy.start}&to=${todayISO()}`}>This financial year</Link>
        </form>
      </div>
      {report.checks.map((c, i) => <Notice key={i} tone={c.ok ? 'ok' : 'error'}>{c.message}</Notice>)}
      {report.sheets.map((s) => (
        <Card key={s.name} title={<span>{report.title}{report.sheets.length > 1 ? ` – ${s.name}` : ''} <span className="block text-xs font-normal text-slate-500">{report.subtitle}</span></span>} className="mb-6">
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <tbody>
                {s.rows.map((r, i) => (
                  <tr key={i} className={`${s.boldRows.includes(i) ? 'font-semibold' : ''} ${i === 0 ? 'border-b border-slate-300 text-xs uppercase text-slate-500' : 'border-b border-slate-100'}`}>
                    {r.map((c, j) => (
                      <td key={j} className={`px-3 py-1.5 ${s.moneyCols.includes(j) ? 'text-right' : ''} whitespace-nowrap`}>
                        {i > 0 && typeof c === 'number' && s.moneyCols.includes(j) ? <Money cents={c} /> : c}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {s.rows.length <= 1 && <p className="py-6 text-center text-sm text-slate-500">No posted transactions for this period.</p>}
          </div>
        </Card>
      ))}
    </>
  );
}
