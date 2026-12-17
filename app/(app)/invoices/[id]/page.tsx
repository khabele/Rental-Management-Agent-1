import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { getInvoice } from '@/lib/invoices.ts';
import { listAccounts } from '@/lib/ledger.ts';
import { ActionForm } from '@/components/ActionForm';
import { Badge, Card, DL, Field, Input, Money, Notice, PageHeader, Select, Table, Td, link } from '@/components/ui';
import { formatDate, todayISO } from '@/lib/dates.ts';
import { recordPayment } from '../../../actions/books';

export const metadata = { title: 'Invoice' };

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const a = await appContext();
  const { invoice: i, party, lines, payments, outstanding } = getInvoice(a.ctx, id);
  const banks = listAccounts(a.ctx, { activeOnly: true }).filter((x) => x.subtype === 'bank');
  return (
    <>
      <PageHeader title={`${i.kind === 'sales' ? 'Sales invoice' : 'Supplier invoice'} ${i.invoice_number}`} subtitle={<Link className={link} href={`/invoices?kind=${i.kind}`}>← Invoices</Link>}
        actions={<><Badge value={i.status} />{i.document_id && <Link className="ml-2 text-sm text-forest-700 underline" href={`/documents/${i.document_id}`}>Source document</Link>}</>} />
      {i.status === 'draft' && i.journal_entry_id && <Notice tone="warning">Draft. <Link className="underline" href={`/journals/${i.journal_entry_id}`}>Review and post its journal</Link> to add it to the books.</Notice>}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Lines" className="lg:col-span-2">
          <Table head={['Description', 'Account', 'VAT code', 'Excl. VAT', 'VAT']}>
            {lines.map((l, n) => (
              <tr key={n}><Td className="whitespace-normal">{l.description}</Td><Td>{l.account_code} {l.account_name}</Td><Td>{l.vat_code}</Td>
                <Td className="text-right"><Money cents={l.line_total} /></Td><Td className="text-right"><Money cents={l.vat_amount} /></Td></tr>
            ))}
            <tr className="font-semibold"><Td>Total</Td><Td>{''}</Td><Td>{''}</Td><Td className="text-right"><Money cents={i.subtotal} /></Td><Td className="text-right"><Money cents={i.vat_amount} /></Td></tr>
          </Table>
          <div className="mt-4 text-right text-lg font-semibold">Total <Money cents={i.total} /></div>
        </Card>
        <div className="space-y-6">
          <Card title="Details">
            <DL items={[
              [i.kind === 'sales' ? 'Customer' : 'Supplier', party?.name], ['VAT number', party?.vat_number ?? '—'],
              ['Date', formatDate(i.invoice_date)], ['Due', formatDate(i.due_date)],
              ['Valid tax invoice', i.kind === 'purchase' ? (i.is_valid_tax_invoice ? 'Yes' : 'No – input VAT not claimed') : '—'],
              ['Outstanding', <Money key="o" cents={i.status === 'draft' ? i.total : outstanding} />],
              ['Journal', i.journal_entry_id ? <Link key="j" className={link} href={`/journals/${i.journal_entry_id}`}>View entry</Link> : '—'],
            ]} />
          </Card>
          <Card title="Payments">
            {payments.length ? (
              <ul className="space-y-1 text-sm">{payments.map((p, n) => <li key={n}>{formatDate(p.paid_on)} · <Money cents={p.amount} /> · <Link className={link} href={`/journals/${p.journal_entry_id}`}>#{p.entry_number}</Link> <Badge value={p.status} /></li>)}</ul>
            ) : <p className="text-sm text-slate-500">No payments recorded.</p>}
            {i.status === 'open' && a.can('capture') && (
              <div className="mt-4 border-t border-slate-100 pt-4">
                <ActionForm action={recordPayment} submitLabel="Record payment" grid={false}>
                  <input type="hidden" name="id" value={i.id} />
                  <div className="space-y-3">
                    <Field label="Date"><Input type="date" name="date" defaultValue={todayISO()} /></Field>
                    <Field label="Amount (R)"><Input name="amount" inputMode="decimal" defaultValue={(outstanding / 100).toFixed(2)} /></Field>
                    <Field label={i.kind === 'sales' ? 'Received into' : 'Paid from'}><Select name="bank_account_id">{banks.map((b) => <option key={b.id} value={b.id}>{b.account_code} {b.account_name}</option>)}</Select></Field>
                  </div>
                </ActionForm>
                <p className="mt-2 text-xs text-slate-500">Tip: if the payment is on an imported bank statement, match it from the Bank page instead so it reconciles.</p>
              </div>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
