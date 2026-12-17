'use client';
import { useActionState, useMemo, useState } from 'react';
import { useFormStatus } from 'react-dom';
import type { FormState } from './ActionForm';
import { Field, Input, Select, btnPrimary, btnSecondary, btnSmall } from './ui';

export type AccountOpt = { id: string; code: string; name: string; type: string; subtype: string | null };
export type BankOpt = { id: string; name: string };
type Action = (s: FormState, fd: FormData) => Promise<FormState>;

import { VAT_CODES } from './vatCodes';
export { VAT_CODES };

const num = (s: string) => {
  const t = s.replace(/[R\s]/g, '').replace(/,(\d{1,2})$/, '.$1').replace(/,/g, '');
  const n = Number(t);
  return Number.isFinite(n) ? n : 0;
};
const fmt = (n: number) => `R ${n.toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function Messages({ state }: { state: FormState }) {
  return <>
    {state?.error && <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{state.error}</div>}
    {state?.ok && <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700" role="status">{state.ok}</div>}
  </>;
}
function Submit({ label, disabled }: { label: string; disabled?: boolean }) {
  const { pending } = useFormStatus();
  return <button type="submit" className={btnPrimary} disabled={pending || disabled}>{pending ? 'Working…' : label}</button>;
}

function AccountSelect({ accounts, value, onChange, filter, label = 'Account' }: { accounts: AccountOpt[]; value: string; onChange: (v: string) => void; filter?: (a: AccountOpt) => boolean; label?: string }) {
  const list = filter ? accounts.filter(filter) : accounts;
  const groups = ['asset', 'liability', 'equity', 'income', 'expense'].map((t) => [t, list.filter((a) => a.type === t)] as const).filter(([, l]) => l.length);
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose…</option>
      {groups.map(([t, l]) => <optgroup key={t} label={t[0].toUpperCase() + t.slice(1)}>{l.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</optgroup>)}
    </Select>
  );
}

// ---------------------------------------------------------------- journal
type JLine = { account_id: string; debit: string; credit: string; description: string; tax_code: string };
export function JournalEditor({ action, accounts, initial, id }: {
  action: Action; accounts: AccountOpt[]; id?: string; initial?: { date: string; description: string; lines: JLine[] };
}) {
  const [state, formAction] = useActionState(action, undefined);
  const [date, setDate] = useState(initial?.date ?? new Date().toISOString().slice(0, 10));
  const [description, setDescription] = useState(initial?.description ?? '');
  const blank = (): JLine => ({ account_id: '', debit: '', credit: '', description: '', tax_code: '' });
  const [lines, setLines] = useState<JLine[]>(initial?.lines?.length ? initial.lines : [blank(), blank()]);
  const set = (i: number, patch: Partial<JLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const dr = lines.reduce((s, l) => s + num(l.debit), 0), cr = lines.reduce((s, l) => s + num(l.credit), 0);
  const balanced = Math.round(dr * 100) === Math.round(cr * 100) && dr > 0;
  return (
    <form action={formAction}>
      <Messages state={state} />
      {id && <input type="hidden" name="id" value={id} />}
      <input type="hidden" name="payload" value={JSON.stringify({ date, description, lines })} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
        <div className="sm:col-span-2"><Field label="Description"><Input value={description} onChange={(e) => setDescription(e.target.value)} required placeholder="What does this entry record?" /></Field></div>
      </div>
      <div className="mt-4 overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead><tr className="text-left text-xs uppercase text-slate-500"><th className="p-1">Account</th><th className="p-1">Line note</th><th className="p-1">VAT code</th><th className="p-1 text-right">Debit (R)</th><th className="p-1 text-right">Credit (R)</th><th /></tr></thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i}>
                <td className="min-w-[220px] p-1"><AccountSelect accounts={accounts} value={l.account_id} onChange={(v) => set(i, { account_id: v })} /></td>
                <td className="min-w-[160px] p-1"><Input value={l.description} onChange={(e) => set(i, { description: e.target.value })} aria-label="Line note" /></td>
                <td className="w-28 p-1"><Select value={l.tax_code} onChange={(e) => set(i, { tax_code: e.target.value })} aria-label="VAT code"><option value="">—</option>{VAT_CODES.map(([c]) => <option key={c}>{c}</option>)}</Select></td>
                <td className="w-32 p-1"><Input inputMode="decimal" className="text-right" value={l.debit} onChange={(e) => set(i, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} aria-label="Debit" /></td>
                <td className="w-32 p-1"><Input inputMode="decimal" value={l.credit} onChange={(e) => set(i, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} aria-label="Credit" /></td>
                <td className="p-1">{lines.length > 2 && <button type="button" className={btnSmall} onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="Remove line">✕</button>}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-slate-200 font-medium">
              <td className="p-1" colSpan={3}><button type="button" className={btnSmall} onClick={() => setLines([...lines, blank()])}>+ Add line</button></td>
              <td className="num p-1">{fmt(dr)}</td><td className="num p-1">{fmt(cr)}</td><td />
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Submit label={id ? 'Save draft' : 'Create draft'} disabled={!balanced} />
        <span className={`text-sm ${balanced ? 'text-emerald-700' : 'text-orange-700'}`}>{balanced ? 'Balanced' : `Debits and credits differ by ${fmt(Math.abs(dr - cr))}`}</span>
      </div>
      <p className="mt-2 text-xs text-slate-500">Saved entries are drafts. They affect the books only once a person with posting rights posts them.</p>
    </form>
  );
}

// ---------------------------------------------------------------- invoice lines
export type ILine = { description: string; account_id: string; vat_code: string; amount_excl: string; vat_amount?: string };
function InvoiceLines({ lines, setLines, accounts, kind, vatRegistered }: { lines: ILine[]; setLines: (l: ILine[]) => void; accounts: AccountOpt[]; kind: 'sales' | 'purchase'; vatRegistered: boolean }) {
  const set = (i: number, patch: Partial<ILine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const codes = kind === 'sales' ? ['S', 'Z', 'ZE', 'E', 'NA'] : ['IS', 'IC', 'IN', 'ID', 'NA'];
  const filter = (a: AccountOpt) => (kind === 'sales' ? a.type === 'income' : a.type === 'expense' || a.subtype === 'fixed_asset' || a.subtype === 'inventory');
  const vatOf = (l: ILine) => (l.vat_amount?.trim() ? num(l.vat_amount) : ['S', 'IS', 'IC'].includes(l.vat_code) && vatRegistered ? Math.round(num(l.amount_excl) * 15) / 100 : 0);
  const excl = lines.reduce((s, l) => s + num(l.amount_excl), 0), vat = lines.reduce((s, l) => s + vatOf(l), 0);
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead><tr className="text-left text-xs uppercase text-slate-500"><th className="p-1">Description</th><th className="p-1">{kind === 'sales' ? 'Income account' : 'Expense / asset account'}</th><th className="p-1">VAT</th><th className="p-1 text-right">Excl. VAT (R)</th><th className="p-1 text-right">VAT (R)</th><th /></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td className="min-w-[160px] p-1"><Input value={l.description} onChange={(e) => set(i, { description: e.target.value })} aria-label="Description" /></td>
              <td className="min-w-[200px] p-1"><AccountSelect accounts={accounts} filter={filter} value={l.account_id} onChange={(v) => set(i, { account_id: v })} /></td>
              <td className="w-24 p-1"><Select value={l.vat_code} onChange={(e) => set(i, { vat_code: e.target.value })} aria-label="VAT code">{codes.map((c) => <option key={c}>{c}</option>)}</Select></td>
              <td className="w-32 p-1"><Input inputMode="decimal" value={l.amount_excl} onChange={(e) => set(i, { amount_excl: e.target.value })} aria-label="Amount excluding VAT" /></td>
              <td className="w-28 p-1"><Input inputMode="decimal" placeholder={vatOf({ ...l, vat_amount: '' }).toFixed(2)} value={l.vat_amount ?? ''} onChange={(e) => set(i, { vat_amount: e.target.value })} aria-label="VAT amount (leave blank to calculate)" /></td>
              <td className="p-1">{lines.length > 1 && <button type="button" className={btnSmall} onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="Remove line">✕</button>}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-slate-200 font-medium">
            <td className="p-1" colSpan={3}><button type="button" className={btnSmall} onClick={() => setLines([...lines, { description: '', account_id: '', vat_code: codes[0], amount_excl: '' }])}>+ Add line</button></td>
            <td className="num p-1">{fmt(excl)}</td><td className="num p-1">{fmt(vat)}</td><td />
          </tr>
          <tr><td colSpan={3} className="p-1 text-right text-slate-500">Total including VAT</td><td colSpan={2} className="num p-1 font-semibold">{fmt(excl + vat)}</td><td /></tr>
        </tfoot>
      </table>
    </div>
  );
}

export function InvoiceForm({ action, accounts, vatRegistered, defaultKind = 'sales' }: { action: Action; accounts: AccountOpt[]; vatRegistered: boolean; defaultKind?: 'sales' | 'purchase' }) {
  const [state, formAction] = useActionState(action, undefined);
  const [kind, setKind] = useState<'sales' | 'purchase'>(defaultKind);
  const [f, setF] = useState({ party: '', partyVat: '', number: '', date: new Date().toISOString().slice(0, 10), dueDate: '', validTaxInvoice: true });
  const [lines, setLines] = useState<ILine[]>([{ description: '', account_id: '', vat_code: vatRegistered ? (defaultKind === 'sales' ? 'S' : 'IS') : (defaultKind === 'sales' ? 'NA' : 'IN'), amount_excl: '' }]);
  return (
    <form action={formAction}>
      <Messages state={state} />
      <input type="hidden" name="payload" value={JSON.stringify({ kind, ...f, lines })} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Type">
          <Select value={kind} onChange={(e) => { const k = e.target.value as 'sales' | 'purchase'; setKind(k); setLines(lines.map((l) => ({ ...l, account_id: '', vat_code: vatRegistered ? (k === 'sales' ? 'S' : 'IS') : (k === 'sales' ? 'NA' : 'IN') }))); }}>
            <option value="sales">Sales invoice (to a customer)</option><option value="purchase">Supplier invoice (a bill to pay)</option>
          </Select>
        </Field>
        <Field label={kind === 'sales' ? 'Customer' : 'Supplier'}><Input value={f.party} onChange={(e) => setF({ ...f, party: e.target.value })} required /></Field>
        <Field label={`${kind === 'sales' ? 'Customer' : 'Supplier'} VAT number (optional)`}><Input value={f.partyVat} onChange={(e) => setF({ ...f, partyVat: e.target.value })} /></Field>
        <Field label="Invoice number"><Input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} required /></Field>
        <Field label="Invoice date"><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} required /></Field>
        <Field label="Due date (optional)"><Input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
      </div>
      <div className="mt-4"><InvoiceLines lines={lines} setLines={setLines} accounts={accounts} kind={kind} vatRegistered={vatRegistered} /></div>
      {kind === 'purchase' && vatRegistered && (
        <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.validTaxInvoice} onChange={(e) => setF({ ...f, validTaxInvoice: e.target.checked })} />
          I have a valid tax invoice from the supplier (required to claim input VAT)</label>
      )}
      <div className="mt-4"><Submit label="Create draft invoice" /></div>
      <p className="mt-2 text-xs text-slate-500">The invoice and its journal are drafts until posted.</p>
    </form>
  );
}

// ---------------------------------------------------------------- document review
type Fields = Record<string, { value: string | number | null; confidence: number } | undefined>;
export type ReviewProps = {
  action: Action; id: string; accounts: AccountOpt[]; banks: BankOpt[]; vatRegistered: boolean; defaultMode: string;
  ai?: { fields: Fields; line_items: { description: string; amount_excl_vat: number | null; vat_amount: number | null; total: number | null }[]; certificate_amounts: { code: string | null; label: string; amount: number }[]; tax_invoice_checks?: { says_tax_invoice: boolean; has_supplier_vat_number: boolean } } | null;
  certificateTypes: [string, string][]; taxYear: number;
};

export function ReviewForm(p: ReviewProps) {
  const [state, formAction] = useActionState(p.action, undefined);
  const [mode, setMode] = useState(p.defaultMode);
  const v = (k: string) => (p.ai?.fields[k]?.value == null ? '' : String(p.ai.fields[k]!.value));
  const conf = (k: string) => p.ai?.fields[k]?.confidence;
  const kind: 'sales' | 'purchase' = mode === 'sales_invoice' ? 'sales' : 'purchase';
  const initialLines = useMemo<ILine[]>(() => {
    const items = p.ai?.line_items?.filter((l) => l.amount_excl_vat != null || l.total != null) ?? [];
    const code = p.vatRegistered ? 'IS' : 'IN';
    if (items.length) return items.map((l) => ({ description: l.description, account_id: '', vat_code: code, amount_excl: String(l.amount_excl_vat ?? (l.total != null && l.vat_amount != null ? l.total - l.vat_amount : l.total ?? '')), vat_amount: l.vat_amount == null ? '' : String(l.vat_amount) }));
    return [{ description: v('description'), account_id: '', vat_code: code, amount_excl: v('amount_excl_vat'), vat_amount: v('vat_amount') }];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [lines, setLines] = useState<ILine[]>(initialLines);
  const [f, setF] = useState({
    party: mode === 'sales_invoice' ? v('customer_name') : v('supplier_name'), partyVat: mode === 'sales_invoice' ? v('customer_vat_number') : v('supplier_vat_number'),
    number: v('invoice_number'), date: v('invoice_date'), dueDate: v('due_date'),
    validTaxInvoice: !!(p.ai?.tax_invoice_checks?.says_tax_invoice && p.ai.tax_invoice_checks.has_supplier_vat_number),
    description: v('description'), account_id: '', paidFromAccountId: '', amountIncl: v('total_amount'), vatAmount: v('vat_amount'), vatCode: p.vatRegistered ? 'IS' : 'IN',
    bankAccountId: p.banks[0]?.id ?? '', certificateType: p.certificateTypes[0]?.[0] ?? 'irp5', taxYear: String(v('tax_year') || p.taxYear), note: '',
  });
  const [amounts, setAmounts] = useState((p.ai?.certificate_amounts ?? []).map((a) => ({ code: a.code ?? '', label: a.label, amount: String(a.amount) })).concat(p.ai?.certificate_amounts?.length ? [] : [{ code: '', label: '', amount: '' }]));
  const Conf = ({ k }: { k: string }) => {
    const c = conf(k);
    if (c == null) return null;
    return <span className={`ml-1 text-xs ${c >= 0.9 ? 'text-emerald-700' : c >= 0.6 ? 'text-orange-700' : 'text-red-700'}`}>AI {Math.round(c * 100)}%</span>;
  };
  const payload = mode === 'sales_invoice' || mode === 'purchase_invoice' ? { action: mode, ...f, lines }
    : mode === 'expense' ? { action: mode, supplier: f.party, supplierVat: f.partyVat, date: f.date, description: f.description, account_id: f.account_id, paidFromAccountId: f.paidFromAccountId, amountIncl: f.amountIncl, vatAmount: f.vatAmount, vatCode: f.vatCode }
      : mode === 'bank_statement' ? { action: mode, bankAccountId: f.bankAccountId }
        : mode === 'certificate' ? { action: mode, certificateType: f.certificateType, taxYear: f.taxYear, amounts }
          : { action: 'archive', note: f.note };
  return (
    <form action={formAction}>
      <Messages state={state} />
      <input type="hidden" name="id" value={p.id} />
      <input type="hidden" name="payload" value={JSON.stringify(payload)} />
      <Field label="What is this document?">
        <Select value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="purchase_invoice">Supplier invoice (to pay later)</option>
          <option value="expense">Receipt / already paid</option>
          <option value="sales_invoice">Our invoice to a customer</option>
          <option value="bank_statement">Bank statement</option>
          <option value="certificate">Tax certificate (IRP5, medical aid, RA, donations, interest)</option>
          <option value="archive">Other – keep as supporting document only</option>
        </Select>
      </Field>

      {(mode === 'purchase_invoice' || mode === 'sales_invoice') && (
        <div className="mt-4 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={mode === 'sales_invoice' ? 'Customer' : 'Supplier'}><Input value={f.party} onChange={(e) => setF({ ...f, party: e.target.value })} /></Field>
            <Field label="VAT number"><Input value={f.partyVat} onChange={(e) => setF({ ...f, partyVat: e.target.value })} /></Field>
            <Field label="Invoice number"><Input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} /></Field>
            <Field label="Invoice date"><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
            <Field label="Due date"><Input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
          </div>
          <div className="text-xs text-slate-500">AI confidence: supplier<Conf k="supplier_name" /> · number<Conf k="invoice_number" /> · date<Conf k="invoice_date" /> · total<Conf k="total_amount" /></div>
          <InvoiceLines lines={lines} setLines={setLines} accounts={p.accounts} kind={kind} vatRegistered={p.vatRegistered} />
          {mode === 'purchase_invoice' && p.vatRegistered && (
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.validTaxInvoice} onChange={(e) => setF({ ...f, validTaxInvoice: e.target.checked })} />
              This is a valid tax invoice (says &quot;Tax Invoice&quot;, shows the supplier&apos;s VAT number{p.ai?.tax_invoice_checks && !p.ai.tax_invoice_checks.has_supplier_vat_number ? ' – the AI could not find one' : ''})</label>
          )}
        </div>
      )}

      {mode === 'expense' && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Supplier"><Input value={f.party} onChange={(e) => setF({ ...f, party: e.target.value })} /></Field>
          <Field label="Supplier VAT number"><Input value={f.partyVat} onChange={(e) => setF({ ...f, partyVat: e.target.value })} /></Field>
          <Field label="Date"><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Description"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          <Field label="Expense account"><AccountSelect accounts={p.accounts} filter={(a) => a.type === 'expense' || a.subtype === 'fixed_asset'} value={f.account_id} onChange={(x) => setF({ ...f, account_id: x })} /></Field>
          <Field label="Paid from"><AccountSelect accounts={p.accounts} filter={(a) => ['bank', 'credit_card', 'contributions'].includes(a.subtype ?? '')} value={f.paidFromAccountId} onChange={(x) => setF({ ...f, paidFromAccountId: x })} /></Field>
          <Field label="Total paid incl. VAT (R)"><Input inputMode="decimal" value={f.amountIncl} onChange={(e) => setF({ ...f, amountIncl: e.target.value })} /></Field>
          <Field label="VAT on the slip (R, optional)"><Input inputMode="decimal" value={f.vatAmount} onChange={(e) => setF({ ...f, vatAmount: e.target.value })} /></Field>
          {p.vatRegistered && <Field label="VAT treatment"><Select value={f.vatCode} onChange={(e) => setF({ ...f, vatCode: e.target.value })}>{VAT_CODES.filter(([c]) => ['IS', 'IC', 'IN', 'ID'].includes(c)).map(([c, l]) => <option key={c} value={c}>{l}</option>)}</Select></Field>}
        </div>
      )}

      {mode === 'bank_statement' && (
        <div className="mt-4">
          {p.banks.length ? (
            <Field label="Bank account"><Select value={f.bankAccountId} onChange={(e) => setF({ ...f, bankAccountId: e.target.value })}>{p.banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
          ) : <p className="text-sm text-orange-800">Add a bank account under Bank first.</p>}
          <p className="mt-2 text-xs text-slate-500">Transactions already imported are skipped automatically.</p>
        </div>
      )}

      {mode === 'certificate' && (
        <div className="mt-4 space-y-3">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Certificate type"><Select value={f.certificateType} onChange={(e) => setF({ ...f, certificateType: e.target.value })}>{p.certificateTypes.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
            <Field label="Year of assessment" hint="The tax year ending in February, e.g. 2026 for March 2025 – February 2026."><Input inputMode="numeric" value={f.taxYear} onChange={(e) => setF({ ...f, taxYear: e.target.value })} /></Field>
          </div>
          <table className="min-w-full text-sm">
            <thead><tr className="text-left text-xs uppercase text-slate-500"><th className="p-1">SARS code</th><th className="p-1">Description</th><th className="p-1">Amount (R)</th><th /></tr></thead>
            <tbody>{amounts.map((a, i) => (
              <tr key={i}>
                <td className="w-28 p-1"><Input value={a.code} onChange={(e) => setAmounts(amounts.map((x, j) => (j === i ? { ...x, code: e.target.value } : x)))} aria-label="Code" placeholder="3601" /></td>
                <td className="p-1"><Input value={a.label} onChange={(e) => setAmounts(amounts.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} aria-label="Description" /></td>
                <td className="w-36 p-1"><Input inputMode="decimal" value={a.amount} onChange={(e) => setAmounts(amounts.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} aria-label="Amount" /></td>
                <td className="p-1"><button type="button" className={btnSmall} onClick={() => setAmounts(amounts.filter((_, j) => j !== i))} aria-label="Remove">✕</button></td>
              </tr>
            ))}</tbody>
          </table>
          <button type="button" className={btnSmall} onClick={() => setAmounts([...amounts, { code: '', label: '', amount: '' }])}>+ Add amount</button>
          <p className="text-xs text-slate-500">IRP5 codes used: 3601–3810 income, 4102 PAYE, 4001/4003/4006 retirement contributions, 4005 medical aid. Reviewed certificates pre-fill the ITR12.</p>
        </div>
      )}

      {mode === 'archive' && <div className="mt-4"><Field label="Note (optional)"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field></div>}

      <div className="mt-5 flex items-center gap-3">
        <Submit label={mode === 'archive' ? 'Archive document' : mode === 'bank_statement' ? 'Import transactions' : mode === 'certificate' ? 'Confirm certificate' : 'Confirm and create draft'} />
        <span className="text-xs text-slate-500">You confirm the details; nothing is posted until someone posts the draft.</span>
      </div>
    </form>
  );
}

export { btnSecondary };
