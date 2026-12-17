'use server';
import { redirect } from 'next/navigation';
import { UserError } from '@/lib/db.ts';
import { parseMoney } from '@/lib/money.ts';
import * as docs from '@/lib/documents.ts';
import * as ledger from '@/lib/ledger.ts';
import * as inv from '@/lib/invoices.ts';
import * as bank from '@/lib/bank.ts';
import * as assets from '@/lib/assets.ts';
import { reviewRecommendation } from '@/lib/compliance.ts';
import type { FormState } from '@/components/ActionForm';
import { act, done, has, money, s, stepUp } from './util';

const cents = (v: unknown, label: string) => {
  const c = parseMoney(v);
  if (c == null) throw new UserError(`Enter a valid ${label}.`);
  return c;
};
function payload<T>(fd: FormData): T {
  try { return JSON.parse(String(fd.get('payload') ?? '{}')) as T; } catch { throw new UserError('The form could not be read. Reload the page and try again.'); }
}

// ---------------------------------------------------------------- documents
export async function uploadDocuments(_: FormState, fd: FormData): Promise<FormState> {
  const files = fd.getAll('files').filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) return { error: 'Choose at least one file.' };
  const results: string[] = [];
  let firstId = '';
  for (const f of files.slice(0, 20)) {
    const r = await act(async ({ ctx }) => docs.uploadDocument(ctx, { name: f.name, bytes: Buffer.from(await f.arrayBuffer()), typeHint: s(fd, 'type') || null, taxYear: Number(s(fd, 'tax_year')) || null }));
    if (!r.ok) results.push(`${f.name}: ${r.state?.error}`);
    else {
      firstId ||= r.value.id;
      results.push(r.value.duplicateOf ? `${f.name}: already uploaded (duplicate skipped).` : `${f.name}: uploaded.`);
    }
  }
  if (files.length === 1 && firstId && !results[0].includes('duplicate')) redirect(`/documents/${firstId}`);
  return results.some((x) => !x.endsWith('uploaded.')) ? { error: results.join(' ') } : done(results.join(' '), '/documents');
}

export async function extractDocument(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => docs.extractWithAI(ctx, s(fd, 'id')));
  if (!r.ok) return r.state;
  return done('The AI has read the document. Check every field before confirming.', '/documents');
}

export async function remapStatement(_: FormState, fd: FormData): Promise<FormState> {
  const col = (k: string) => (s(fd, k) === '' ? undefined : Number(s(fd, k)));
  const r = await act(({ ctx }) => docs.remapSpreadsheet(ctx, s(fd, 'id'), {
    headerRow: Number(s(fd, 'headerRow') || -1), date: Number(s(fd, 'date')), description: Number(s(fd, 'description')),
    amount: col('amount'), debit: col('debit'), credit: col('credit'), reference: col('reference'), balance: col('balance'),
  }));
  if (!r.ok) return r.state;
  return done('Columns updated.', '/documents');
}

type ReviewPayload = {
  action: string; party?: string; partyVat?: string; number?: string; date?: string; dueDate?: string; validTaxInvoice?: boolean;
  lines?: { description: string; account_id: string; vat_code: string; amount_excl: string; vat_amount?: string }[];
  supplier?: string; supplierVat?: string; description?: string; account_id?: string; paidFromAccountId?: string; amountIncl?: string; vatAmount?: string; vatCode?: string;
  bankAccountId?: string; certificateType?: string; taxYear?: string; amounts?: { code: string; label: string; amount: string }[]; note?: string;
};

export async function reviewDocument(_: FormState, fd: FormData): Promise<FormState> {
  const id = s(fd, 'id');
  const r = await act(({ ctx }) => {
    const p = payload<ReviewPayload>(fd);
    let input: docs.ReviewInput;
    switch (p.action) {
      case 'purchase_invoice': case 'sales_invoice':
        input = {
          action: p.action, party: p.party ?? '', partyVat: p.partyVat ?? '', number: p.number ?? '', date: p.date ?? '', dueDate: p.dueDate ?? '', validTaxInvoice: !!p.validTaxInvoice,
          lines: (p.lines ?? []).filter((l) => l.amount_excl.trim()).map((l) => ({
            description: l.description, account_id: l.account_id, vat_code: l.vat_code, amount_excl: cents(l.amount_excl, 'line amount'),
            vat_amount: l.vat_amount?.trim() ? cents(l.vat_amount, 'VAT amount') : null,
          })),
        };
        if (!input.lines.length) throw new UserError('Add at least one line with an amount.');
        break;
      case 'expense':
        input = { action: 'expense', supplier: p.supplier ?? '', supplierVat: p.supplierVat ?? '', date: p.date ?? '', description: p.description ?? '', account_id: p.account_id ?? '',
          paidFromAccountId: p.paidFromAccountId ?? '', amountIncl: cents(p.amountIncl, 'amount paid'), vatAmount: p.vatAmount?.trim() ? cents(p.vatAmount, 'VAT amount') : null, vatCode: p.vatCode ?? '' };
        break;
      case 'bank_statement':
        input = { action: 'bank_statement', bankAccountId: p.bankAccountId ?? '' };
        if (!input.bankAccountId) throw new UserError('Choose the bank account this statement belongs to.');
        break;
      case 'certificate':
        input = { action: 'certificate', certificateType: p.certificateType ?? '', taxYear: Number(p.taxYear),
          amounts: (p.amounts ?? []).filter((a) => a.amount.trim()).map((a) => ({ code: a.code.trim(), label: a.label.trim(), amount: cents(a.amount, `amount for ${a.label || a.code}`) })) };
        break;
      case 'archive':
        input = { action: 'archive', note: p.note ?? '' };
        break;
      default:
        throw new UserError('Choose what this document is.');
    }
    return docs.reviewDocument(ctx, id, input);
  });
  if (!r.ok) return r.state;
  const v = r.value as { entryId?: string; imported?: number; duplicates?: number; autoMatched?: number };
  if (v.entryId) redirect(`/journals/${v.entryId}?from=document`);
  if (v.imported != null) return done(`Imported ${v.imported} transactions (${v.duplicates ?? 0} duplicates skipped, ${v.autoMatched ?? 0} matched automatically).`, '/documents');
  return done('Saved.', '/documents');
}

// ---------------------------------------------------------------- journals
type JournalPayload = { date: string; description: string; lines: { account_id: string; debit: string; credit: string; description: string; tax_code: string }[] };
const journalLines = (p: JournalPayload) => p.lines
  .filter((l) => l.account_id && (l.debit.trim() || l.credit.trim()))
  .map((l) => ({ account_id: l.account_id, debit: l.debit.trim() ? cents(l.debit, 'debit') : 0, credit: l.credit.trim() ? cents(l.credit, 'credit') : 0, description: l.description, tax_code: l.tax_code || null }));

export async function saveJournal(_: FormState, fd: FormData): Promise<FormState> {
  const id = s(fd, 'id');
  const r = await act(({ ctx }) => {
    const p = payload<JournalPayload>(fd);
    const input = { date: p.date, description: p.description, lines: journalLines(p) };
    if (id) { ledger.updateDraft(ctx, id, input); return id; }
    return ledger.createDraft(ctx, input);
  });
  if (!r.ok) return r.state;
  redirect(`/journals/${r.value}`);
}

export async function postJournal(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => ledger.postEntry(ctx, s(fd, 'id'), s(fd, 'comments') || undefined));
  if (!r.ok) return r.state;
  return done('Posted to the ledger.', '/journals');
}
export async function discardJournal(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => ledger.discardDraft(ctx, s(fd, 'id')));
  if (!r.ok) return r.state;
  redirect('/journals');
}
export async function reverseJournal(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => ledger.reverseEntry(ctx, s(fd, 'id'), s(fd, 'date'), s(fd, 'reason')));
  if (!r.ok) return r.state;
  redirect(`/journals/${r.value}`);
}
export async function postAllDrafts(_: FormState, fd: FormData): Promise<FormState> {
  const ids = fd.getAll('ids').map(String);
  if (!ids.length) return { error: 'Tick the drafts to post.' };
  const errors: string[] = [];
  let n = 0;
  for (const id of ids) {
    const r = await act(({ ctx }) => ledger.postEntry(ctx, id));
    if (r.ok) n++; else errors.push(r.state?.error ?? '');
  }
  return errors.length ? { error: `Posted ${n}. ${errors.join(' ')}` } : done(`Posted ${n} entries.`, '/journals');
}

// ---------------------------------------------------------------- accounts
export async function createAccount(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => ledger.createAccount(ctx, { code: s(fd, 'code'), name: s(fd, 'name'), type: s(fd, 'type'), tax_treatment: s(fd, 'tax_treatment') || undefined }));
  if (!r.ok) return r.state;
  return done('Account added.', '/accounts');
}
export async function updateAccount(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => ledger.updateAccount(ctx, s(fd, 'id'), { name: s(fd, 'name'), tax_treatment: s(fd, 'tax_treatment'), active: has(fd, 'active') }));
  if (!r.ok) return r.state;
  return done('Account saved.', '/accounts');
}

// ---------------------------------------------------------------- invoices & expenses
type InvoicePayload = { kind: 'sales' | 'purchase'; party: string; partyVat: string; number: string; date: string; dueDate: string; validTaxInvoice: boolean;
  lines: { description: string; account_id: string; vat_code: string; amount_excl: string }[] };
export async function createInvoice(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => {
    const p = payload<InvoicePayload>(fd);
    return inv.createInvoice(ctx, {
      kind: p.kind, party: p.party, partyVat: p.partyVat || null, number: p.number, date: p.date, dueDate: p.dueDate || null, validTaxInvoice: p.validTaxInvoice,
      lines: p.lines.filter((l) => l.amount_excl.trim()).map((l) => ({ description: l.description, account_id: l.account_id, vat_code: l.vat_code, amount_excl: cents(l.amount_excl, 'line amount') })),
    });
  });
  if (!r.ok) return r.state;
  redirect(`/invoices/${r.value.invoiceId}`);
}
export async function recordPayment(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => inv.recordInvoicePayment(ctx, s(fd, 'id'), { date: s(fd, 'date'), amount: money(fd, 'amount'), bankAccountId: s(fd, 'bank_account_id') }));
  if (!r.ok) return r.state;
  redirect(`/journals/${r.value}`);
}

// ---------------------------------------------------------------- bank
export async function addBankAccount(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(async (a) => {
    await stepUp(a, fd); // banking details are sensitive
    return bank.createBankAccount(a.ctx, { bankName: s(fd, 'bank_name'), accountName: s(fd, 'account_name'), accountNumber: s(fd, 'account_number'), ledgerCode: s(fd, 'ledger_code') });
  });
  if (!r.ok) return r.state;
  return done('Bank account added.', '/bank');
}
export async function bankTxnAction(_: FormState, fd: FormData): Promise<FormState> {
  const op = s(fd, 'op'), id = s(fd, 'txn');
  const r = await act(({ ctx }) => {
    switch (op) {
      case 'confirm': return bank.confirmMatch(ctx, id, s(fd, 'line'));
      case 'unmatch': return bank.unmatch(ctx, id);
      case 'exclude': return bank.setExcluded(ctx, id, true, s(fd, 'reason'));
      case 'include': return bank.setExcluded(ctx, id, false, 'Included again');
      case 'categorise': return bank.categorise(ctx, id, { account_id: s(fd, 'account_id'), vat_code: s(fd, 'vat_code') || null, description: s(fd, 'description') || undefined });
      case 'invoice': return bank.matchToInvoice(ctx, id, s(fd, 'invoice_id'));
      default: throw new UserError('Unknown action.');
    }
  });
  if (!r.ok) return r.state;
  return done(op === 'categorise' || op === 'invoice' ? 'Draft entry created and linked. Post it to complete the match.' : 'Saved.', '/bank');
}
export async function completeReconciliation(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => bank.completeReconciliation(ctx, s(fd, 'bank_account_id'), s(fd, 'from'), s(fd, 'as_at'), money(fd, 'statement_balance', 'statement balance', { allowNegative: true })));
  if (!r.ok) return r.state;
  return done('Reconciliation completed and recorded.', '/bank');
}

// ---------------------------------------------------------------- assets
export async function addAsset(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => assets.addAsset(ctx, {
    description: s(fd, 'description'), date: s(fd, 'date'), cost: money(fd, 'cost', 'cost'), accountId: s(fd, 'account_id'),
    lifeMonths: Number(s(fd, 'life_months')), wearYears: s(fd, 'wear_years') ? Number(s(fd, 'wear_years')) : null,
  }));
  if (!r.ok) return r.state;
  return done('Asset added to the register.', '/assets');
}
export async function runDepreciation(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => assets.runDepreciation(ctx, s(fd, 'period')));
  if (!r.ok) return r.state;
  redirect(`/journals/${r.value}`);
}

// ---------------------------------------------------------------- recommendations
export async function reviewRec(fd: FormData) {
  await act(({ ctx }) => reviewRecommendation(ctx, s(fd, 'id'), s(fd, 'status') === 'accepted' ? 'accepted' : 'dismissed'));
  done('', '/compliance');
}
