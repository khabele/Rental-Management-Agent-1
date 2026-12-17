import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { generalLedger } from '@/lib/ledger.ts';
import { ActionForm } from '@/components/ActionForm';
import { Card, Field, Input, Money, PageHeader, Select, Table, Td, link } from '@/components/ui';
import { addMonths, financialYearFor, formatDate, todayISO } from '@/lib/dates.ts';
import { updateAccount } from '../../../actions/books';
import { TREATMENTS } from '@/components/accounts';

export const metadata = { title: 'General ledger' };

export default async function AccountPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ from?: string; to?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const a = await appContext();
  const fy = financialYearFor(todayISO(), a.org.financial_year_end_month);
  const from = sp.from ?? fy.start, to = sp.to ?? todayISO();
  const gl = generalLedger(a.ctx, id, from, to);
  return (
    <>
      <PageHeader title={`${gl.account.account_code} ${gl.account.account_name}`} subtitle={<Link className={link} href="/accounts">← Chart of accounts</Link>}
        actions={<a className="inline-flex rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm" href={`/api/export?report=gl&account=${id}&from=${from}&to=${to}&format=xlsx`}>Export to Excel</a>} />
      <form className="mb-4 flex flex-wrap items-end gap-2" action={`/accounts/${id}`}>
        <Field label="From"><Input type="date" name="from" defaultValue={from} /></Field>
        <Field label="To"><Input type="date" name="to" defaultValue={to} /></Field>
        <button className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">Show</button>
        <Link className="px-2 py-2 text-sm text-slate-500 hover:underline" href={`/accounts/${id}?from=${addMonths(to, -1)}&to=${to}`}>Last month</Link>
      </form>
      <Card>
        <Table head={['Date', 'Entry', 'Description', 'VAT', 'Debit', 'Credit', 'Balance']}>
          <tr className="bg-slate-50"><Td>{formatDate(from)}</Td><Td>{''}</Td><Td className="font-medium">Opening balance</Td><Td>{''}</Td><Td>{''}</Td><Td>{''}</Td><Td className="text-right"><Money cents={gl.opening} /></Td></tr>
          {gl.lines.map((l, i) => (
            <tr key={i}>
              <Td>{formatDate(l.entry_date)}</Td>
              <Td><Link className={link} href={`/journals/${l.entry_id}`}>#{l.entry_number}</Link></Td>
              <Td className="whitespace-normal">{l.description}{l.line_description ? ` – ${l.line_description}` : ''}</Td>
              <Td>{l.tax_code ?? ''}</Td>
              <Td className="text-right">{l.debit ? <Money cents={l.debit} /> : ''}</Td>
              <Td className="text-right">{l.credit ? <Money cents={l.credit} /> : ''}</Td>
              <Td className="text-right"><Money cents={l.running} /></Td>
            </tr>
          ))}
          <tr className="bg-slate-50 font-semibold"><Td>{formatDate(to)}</Td><Td>{''}</Td><Td>Closing balance (debit positive)</Td><Td>{''}</Td><Td>{''}</Td><Td>{''}</Td><Td className="text-right"><Money cents={gl.closing} /></Td></tr>
        </Table>
      </Card>
      {a.can('post') && (
        <Card title="Edit account" className="mt-6">
          <ActionForm action={updateAccount}>
            <input type="hidden" name="id" value={id} />
            <Field label="Name"><Input name="name" defaultValue={gl.account.account_name} /></Field>
            <Field label="Income-tax treatment"><Select name="tax_treatment" defaultValue={gl.account.tax_treatment}>{Object.entries(TREATMENTS).map(([k, v]) => <option key={k} value={k}>{v === '—' ? 'Not applicable' : v}</option>)}</Select></Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={!!gl.account.active} /> Active</label>
          </ActionForm>
        </Card>
      )}
    </>
  );
}
