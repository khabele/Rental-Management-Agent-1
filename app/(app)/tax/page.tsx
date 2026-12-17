import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { listReturns } from '@/lib/tax/returns.ts';
import { ActionForm } from '@/components/ActionForm';
import { Badge, Card, Field, Input, Money, Notice, PageHeader, Select, Table, Td, link } from '@/components/ui';
import { RETURN_TYPES, RETURN_STATUSES, PERSON_TYPES, COMPANY_TYPES } from '@/lib/constants.ts';
import { financialYearFor, formatDate, todayISO, addMonths } from '@/lib/dates.ts';
import { createReturn } from '../../actions/tax';

export const metadata = { title: 'Tax returns' };

export default async function Tax() {
  const a = await appContext();
  const rows = listReturns(a.ctx);
  const person = PERSON_TYPES.includes(a.org.entity_type), company = COMPANY_TYPES.includes(a.org.entity_type);
  const types = Object.entries(RETURN_TYPES).filter(([k]) => (k !== 'ITR12' || person) && (k !== 'ITR14' || company) && (!['VAT201'].includes(k) || a.org.vat_number) && (!['EMP201', 'EMP501'].includes(k) || a.org.paye_reference));
  const fy = financialYearFor(todayISO(), a.org.financial_year_end_month);
  const awaiting = rows.filter((r) => r.status === 'awaiting_approval');
  return (
    <>
      <PageHeader title="Tax returns" subtitle="Prepared from your records by a version-controlled tax engine. A person approves; you or your practitioner file on SARS eFiling."
        actions={<Link className="text-sm text-forest-700 underline" href="/tax/rules">Tax rules &amp; rates</Link>} />
      <Notice tone="info">TaxPilot never logs in to SARS eFiling and never asks for your eFiling password or OTP. After approval, file the return on eFiling yourself and record the submission here.</Notice>
      {awaiting.length > 0 && a.can('approve_tax') && <Notice tone="warning">{awaiting.length} return{awaiting.length > 1 ? 's are' : ' is'} waiting for your approval.</Notice>}
      {a.can('prepare_tax') && (
        <Card title="Prepare a return" className="mb-6">
          <ActionForm action={createReturn} submitLabel="Prepare draft" pendingLabel="Gathering figures…">
            <Field label="Return"><Select name="type">{types.map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}</Select></Field>
            <Field label="Year of assessment" hint="ITR12, ITR14, IRP6 and EMP501: the year ending in that calendar year"><Input name="tax_year" inputMode="numeric" defaultValue={String(fy.year)} /></Field>
            <Field label="Month" hint="VAT201: the last month of the VAT period. EMP201: the payroll month."><Input type="month" name="month" defaultValue={addMonths(todayISO(), -1).slice(0, 7)} /></Field>
            <Field label="IRP6 period"><Select name="provisional_period"><option value="1">First (6 months)</option><option value="2">Second (year end)</option></Select></Field>
            <Field label="EMP501 reconciliation"><Select name="emp501"><option value="annual">Annual (to February)</option><option value="interim">Interim (to August)</option></Select></Field>
          </ActionForm>
          {!a.org.vat_number && <p className="mt-3 text-xs text-slate-500">VAT201 appears once a VAT number is added in Settings; EMP201/EMP501 once a PAYE reference is added.</p>}
        </Card>
      )}
      <Card title="Returns">
        <Table head={['Return', 'Period', 'Due', 'Result', 'Prepared by', 'Status']} empty={!rows.length}>
          {rows.map((r) => {
            const res = r.result ? (JSON.parse(r.result) as { result: number }).result : null;
            return (
              <tr key={r.id}>
                <Td><Link className={link} href={`/tax/${r.id}`}>{r.tax_type}</Link></Td>
                <Td>{r.tax_period}</Td><Td>{formatDate(r.due_date)}</Td>
                <Td className="text-right">{res == null ? '—' : <span>{res < 0 ? 'Refund ' : 'Payable '}<Money cents={Math.abs(res)} /></span>}</Td>
                <Td>{r.prepared_by_name}</Td>
                <Td><Badge value={r.status} label={RETURN_STATUSES[r.status]} /></Td>
              </tr>
            );
          })}
        </Table>
      </Card>
    </>
  );
}
