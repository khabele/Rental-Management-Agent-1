import { appContext } from '@/lib/session.ts';
import { assetSchedule } from '@/lib/assets.ts';
import { listAccounts } from '@/lib/ledger.ts';
import { ActionForm } from '@/components/ActionForm';
import { Card, Field, Input, Money, PageHeader, Select, Table, Td } from '@/components/ui';
import { financialYearFor, formatDate, todayISO } from '@/lib/dates.ts';
import { addAsset, runDepreciation } from '../../actions/books';

export const metadata = { title: 'Fixed assets' };

export default async function Assets() {
  const a = await appContext();
  const today = todayISO();
  const fy = financialYearFor(today, a.org.financial_year_end_month);
  const list = assetSchedule(a.ctx, today, fy.start, fy.end);
  const accounts = listAccounts(a.ctx, { activeOnly: true }).filter((x) => x.subtype === 'fixed_asset');
  return (
    <>
      <PageHeader title="Fixed assets" subtitle="Accounting depreciation (straight line) and the SARS wear-and-tear allowance (s 11(e), Interpretation Note 47) are tracked separately." />
      <Card title="Register">
        <Table head={['Asset', 'Acquired', 'Account', 'Cost', 'Accumulated depreciation', 'Carrying amount', 'Wear and tear this year']} empty={!list.length}>
          {list.map((x) => (
            <tr key={x.id}>
              <Td>{x.description}</Td><Td>{formatDate(x.acquisition_date)}</Td><Td>{x.account_name}</Td>
              <Td className="text-right"><Money cents={x.cost} /></Td><Td className="text-right"><Money cents={x.accumulated} /></Td>
              <Td className="text-right"><Money cents={x.carrying} /></Td><Td className="text-right"><Money cents={x.wearAndTear} /></Td>
            </tr>
          ))}
        </Table>
      </Card>
      {a.can('capture') && (
        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <Card title="Add an asset">
            <ActionForm action={addAsset} submitLabel="Add to register">
              <Field label="Description" wide><Input name="description" required /></Field>
              <Field label="Acquisition date"><Input type="date" name="date" required /></Field>
              <Field label="Cost excl. claimable VAT (R)"><Input name="cost" inputMode="decimal" required /></Field>
              <Field label="Asset account"><Select name="account_id">{accounts.map((x) => <option key={x.id} value={x.id}>{x.account_code} {x.account_name}</option>)}</Select></Field>
              <Field label="Useful life (months)" hint="For accounting depreciation"><Input name="life_months" inputMode="numeric" defaultValue="36" required /></Field>
              <Field label="SARS write-off period (years)" hint="From Interpretation Note 47, e.g. computers 3, vehicles 5, furniture 6"><Input name="wear_years" inputMode="numeric" /></Field>
            </ActionForm>
            <p className="mt-3 text-xs text-slate-500">Adding an asset does not record the purchase. Record the purchase invoice or expense to the asset account as usual.</p>
          </Card>
          <Card title="Monthly depreciation">
            <ActionForm action={runDepreciation} submitLabel="Prepare depreciation journal" inline>
              <Field label="Month"><Input type="month" name="period" defaultValue={today.slice(0, 7)} /></Field>
            </ActionForm>
            <p className="mt-3 text-xs text-slate-500">Creates a draft journal (debit depreciation, credit accumulated depreciation) for review and posting. Depreciation is not deductible for tax; the wear-and-tear allowance is used in the ITR14 instead.</p>
          </Card>
        </div>
      )}
    </>
  );
}
