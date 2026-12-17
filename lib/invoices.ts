// Sales and purchase invoices, direct expenses and invoice payments. Each creates a DRAFT journal entry;
// the invoice becomes "open" only when a person with posting rights posts that entry.
import { all, get, run, tx, uuid, UserError } from './db.ts';
import { audit } from './audit.ts';
import { ownedRow, requireAccess, type Ctx } from './access.ts';
import { accountBySubtype, createDraft, onDiscarded, onPosted, requireAccount, type LineInput } from './ledger.ts';
import { isISODate, todayISO } from './dates.ts';
import { getOrganisation } from './orgs.ts';
import { roundCents } from './money.ts';
import { TAX_CODES } from './reference.ts';

const OUTPUT_CODES = ['S', 'Z', 'ZE', 'E', 'NA'];
const INPUT_CODES = ['IS', 'IC', 'IN', 'ID', 'NA'];
const CODE_RATE = Object.fromEntries(TAX_CODES.map((t) => [t[0], t[4]])) as Record<string, number>;

/** VAT standard rate (basis points) for a date, from the effective VAT rule version. */
export function vatRateBp(date: string): number {
  const r = get<{ parameters: string }>(
    "SELECT parameters FROM tax_rule_versions WHERE tax_type='VAT' AND effective_from<=? AND (effective_to IS NULL OR effective_to>=?) ORDER BY rule_version DESC LIMIT 1", date, date);
  if (!r) throw new UserError(`No VAT rule is configured for ${date}.`);
  return Math.round(JSON.parse(r.parameters).standard_rate * 10000);
}

export type InvoiceLineInput = { description: string; account_id: string; vat_code: string; amount_excl: number; vat_amount?: number | null; quantity?: number };

function upsertParty(orgId: string, table: 'suppliers' | 'customers', name: string, vat: string | null) {
  const n = name.trim();
  if (!n) throw new UserError(table === 'suppliers' ? 'Enter the supplier name.' : 'Enter the customer name.');
  const existing = get<{ id: string; vat_number: string | null }>(`SELECT id, vat_number FROM ${table} WHERE organisation_id=? AND name=? COLLATE NOCASE`, orgId, n);
  if (existing) {
    if (vat && !existing.vat_number) run(`UPDATE ${table} SET vat_number=? WHERE id=?`, vat, existing.id);
    return existing.id;
  }
  const id = uuid();
  run(`INSERT INTO ${table} (id, organisation_id, name, vat_number) VALUES (?,?,?,?)`, id, orgId, n, vat);
  return id;
}

function buildLines(orgId: string, kind: 'sales' | 'purchase', date: string, lines: InvoiceLineInput[]) {
  const vatRegistered = !!getOrganisation(orgId).vat_number;
  const rate = vatRateBp(date);
  if (!lines.length) throw new UserError('Add at least one line.');
  return lines.map((l, i) => {
    let code = l.vat_code || (vatRegistered ? (kind === 'sales' ? 'S' : 'IS') : kind === 'sales' ? 'NA' : 'IN');
    if (!vatRegistered) code = kind === 'sales' ? 'NA' : (code === 'NA' ? 'NA' : 'IN');
    if (!(kind === 'sales' ? OUTPUT_CODES : INPUT_CODES).includes(code)) throw new UserError(`Line ${i + 1}: VAT code ${code} doesn't apply to ${kind}.`);
    if (!Number.isInteger(l.amount_excl) || l.amount_excl === 0) throw new UserError(`Line ${i + 1}: enter the amount.`);
    if (!l.description?.trim()) throw new UserError(`Line ${i + 1}: enter a description.`);
    const hasVat = CODE_RATE[code] > 0 || code === 'ID';
    let vat = 0;
    if (hasVat) vat = l.vat_amount != null ? l.vat_amount : roundCents((l.amount_excl * rate) / 10000);
    return { ...l, vat_code: code, vat_amount: vat, quantity: l.quantity ?? 1 };
  });
}

export function createInvoice(ctx: Ctx, input: {
  kind: 'sales' | 'purchase'; party: string; partyVat?: string | null; number: string; date: string; dueDate?: string | null;
  lines: InvoiceLineInput[]; documentId?: string | null; validTaxInvoice?: boolean;
}): { invoiceId: string; entryId: string } {
  requireAccess(ctx, 'capture');
  if (!isISODate(input.date)) throw new UserError('Enter a valid invoice date.');
  if (input.dueDate && !isISODate(input.dueDate)) throw new UserError('Enter a valid due date.');
  const number = input.number.trim();
  if (!number) throw new UserError('Enter the invoice number.');
  const table = input.kind === 'sales' ? 'customers' : 'suppliers';
  const lines = buildLines(ctx.orgId, input.kind, input.date, input.lines);
  for (const l of lines) requireAccount(ctx, l.account_id);
  if (input.documentId) ownedRow('documents', input.documentId, ctx.orgId, 'Document');

  return tx(() => {
    const partyId = upsertParty(ctx.orgId, table, input.party, input.partyVat?.replace(/\s/g, '') || null);
    const dup = get<{ id: string }>(
      `SELECT id FROM invoices WHERE organisation_id=? AND kind=? AND invoice_number=? AND ${input.kind === 'sales' ? 'customer_id' : 'supplier_id'}=? AND status!='void'`,
      ctx.orgId, input.kind, number, partyId);
    if (dup) throw new UserError(`Invoice ${number} from this ${input.kind === 'sales' ? 'customer' : 'supplier'} is already recorded (possible duplicate).`);

    const subtotal = lines.reduce((s, l) => s + l.amount_excl, 0);
    // Non-claimable VAT (code ID) is part of the cost, not input tax.
    const vatTotal = lines.reduce((s, l) => s + l.vat_amount, 0);
    const total = subtotal + vatTotal;
    const invoiceId = uuid();
    const validTax = input.kind === 'purchase' ? (input.validTaxInvoice ? 1 : 0) : 1;
    run(
      `INSERT INTO invoices (id, organisation_id, kind, supplier_id, customer_id, invoice_number, invoice_date, due_date, subtotal, vat_amount, total,
         is_valid_tax_invoice, document_id, status, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?)`,
      invoiceId, ctx.orgId, input.kind, input.kind === 'purchase' ? partyId : null, input.kind === 'sales' ? partyId : null, number, input.date,
      input.dueDate || null, subtotal, vatTotal, total, validTax, input.documentId ?? null, ctx.userId);
    for (const l of lines)
      run('INSERT INTO invoice_lines (id, invoice_id, description, quantity, unit_price, line_total, vat_code, vat_amount, account_id) VALUES (?,?,?,?,?,?,?,?,?)',
        uuid(), invoiceId, l.description.trim(), l.quantity, Math.round(l.amount_excl / (l.quantity || 1)), l.amount_excl, l.vat_code, l.vat_amount, l.account_id);

    const control = accountBySubtype(ctx.orgId, input.kind === 'sales' ? 'receivable' : 'payable');
    const vatAcc = accountBySubtype(ctx.orgId, input.kind === 'sales' ? 'vat_output' : 'vat_input');
    if (!control || !vatAcc) throw new UserError('The chart of accounts is missing a debtors/creditors or VAT control account.');
    const jl: LineInput[] = [];
    if (input.kind === 'sales') {
      jl.push({ account_id: control.id, debit: total, description: `Invoice ${number}` });
      for (const l of lines) {
        jl.push(side('credit', l.amount_excl, l.account_id, l.description, l.vat_code));
        if (l.vat_amount) jl.push(side('credit', l.vat_amount, vatAcc.id, `VAT on ${l.description}`, l.vat_code));
      }
    } else {
      for (const l of lines) {
        const expenseAmount = l.vat_code === 'ID' ? l.amount_excl + l.vat_amount : l.amount_excl;
        jl.push(side('debit', expenseAmount, l.account_id, l.description, l.vat_code));
        if (l.vat_amount && l.vat_code !== 'ID') jl.push(side('debit', l.vat_amount, vatAcc.id, `VAT on ${l.description}`, l.vat_code));
      }
      jl.push({ account_id: control.id, credit: total, description: `Invoice ${number}` });
    }
    const entryId = createDraft(ctx, {
      date: input.date, description: `${input.kind === 'sales' ? 'Sales invoice' : 'Supplier invoice'} ${number} – ${input.party.trim()}`,
      lines: mergeNegative(jl), source: 'invoice', sourceReference: invoiceId,
    });
    run('UPDATE invoices SET journal_entry_id=? WHERE id=?', entryId, invoiceId);
    audit({ orgId: ctx.orgId, userId: ctx.userId, actor: ctx.agent ? 'agent' : 'user', action: 'invoice.created', resourceType: 'invoice', resourceId: invoiceId,
      metadata: { kind: input.kind, number, total, document: input.documentId ?? null } });
    return { invoiceId, entryId };
  });
}

/** Expense paid directly (receipt), e.g. from the bank or petty cash. */
export function createExpense(ctx: Ctx, input: {
  date: string; supplier?: string | null; supplierVat?: string | null; description: string; account_id: string; paidFromAccountId: string;
  amountIncl: number; vatAmount?: number | null; vatCode?: string | null; documentId?: string | null;
}) {
  requireAccess(ctx, 'capture');
  if (!isISODate(input.date)) throw new UserError('Enter a valid date.');
  if (!Number.isInteger(input.amountIncl) || input.amountIncl <= 0) throw new UserError('Enter the amount paid.');
  const acc = requireAccount(ctx, input.account_id);
  const from = requireAccount(ctx, input.paidFromAccountId);
  if (!['bank', 'credit_card'].includes(from.subtype ?? '') && from.account_type !== 'liability' && from.subtype !== 'contributions')
    throw new UserError('Choose the bank, cash, credit card or owner contribution account the expense was paid from.');
  const vatRegistered = !!getOrganisation(ctx.orgId).vat_number;
  let code = input.vatCode || (vatRegistered ? 'IS' : 'IN');
  if (!vatRegistered) code = 'IN';
  if (!INPUT_CODES.includes(code)) throw new UserError('Choose a purchase VAT code.');
  const rate = vatRateBp(input.date);
  const hasVat = code === 'IS' || code === 'IC' || code === 'ID';
  const vat = hasVat ? (input.vatAmount ?? roundCents((input.amountIncl * rate) / (10000 + rate))) : 0;
  if (vat < 0 || vat >= input.amountIncl) throw new UserError('The VAT amount is not valid for this total.');
  const vatAcc = accountBySubtype(ctx.orgId, 'vat_input')!;
  return tx(() => {
    const supplierId = input.supplier?.trim() ? upsertParty(ctx.orgId, 'suppliers', input.supplier, input.supplierVat || null) : null;
    const lines: LineInput[] = code === 'ID' || !vat
      ? [{ account_id: acc.id, debit: input.amountIncl, description: input.description, tax_code: code }]
      : [{ account_id: acc.id, debit: input.amountIncl - vat, description: input.description, tax_code: code },
         { account_id: vatAcc.id, debit: vat, description: `VAT on ${input.description}`, tax_code: code }];
    lines.push({ account_id: from.id, credit: input.amountIncl, description: input.description });
    const id = uuid();
    const entryId = createDraft(ctx, { date: input.date, description: `Expense: ${input.description}${input.supplier ? ` – ${input.supplier}` : ''}`, lines, source: 'expense', sourceReference: id });
    run(
      `INSERT INTO expenses (id, organisation_id, supplier_id, expense_date, description, category_id, paid_from_account_id, amount, vat_amount, vat_code, document_id, journal_entry_id, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, ctx.orgId, supplierId, input.date, input.description.trim(), acc.id, from.id, input.amountIncl, code === 'ID' ? 0 : vat, code, input.documentId ?? null, entryId, ctx.userId);
    audit({ orgId: ctx.orgId, userId: ctx.userId, actor: ctx.agent ? 'agent' : 'user', action: 'expense.created', resourceType: 'expense', resourceId: id, metadata: { amount: input.amountIncl } });
    return { expenseId: id, entryId };
  });
}

function side(which: 'debit' | 'credit', amount: number, account_id: string, description: string, tax_code: string | null): LineInput {
  // A negative line (credit note line) flips sides.
  if (amount < 0) which = which === 'debit' ? 'credit' : 'debit';
  return { account_id, [which]: Math.abs(amount), description, tax_code };
}
function mergeNegative(lines: LineInput[]) {
  return lines.filter((l) => (l.debit ?? 0) > 0 || (l.credit ?? 0) > 0);
}

// ---------------------------------------------------------------- payments
export function recordInvoicePayment(ctx: Ctx, invoiceId: string, input: { date: string; amount: number; bankAccountId: string }) {
  requireAccess(ctx, 'capture');
  const inv = ownedRow<Invoice>('invoices', invoiceId, ctx.orgId, 'Invoice');
  if (inv.status !== 'open') throw new UserError('Payments can only be recorded against open (posted) invoices.');
  if (!isISODate(input.date)) throw new UserError('Enter a valid payment date.');
  const outstanding = invoiceOutstanding(invoiceId, true);
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw new UserError('Enter the amount paid.');
  if (input.amount > outstanding) throw new UserError(`The payment is more than the ${(outstanding / 100).toFixed(2)} still owed on this invoice.`);
  const bank = requireAccount(ctx, input.bankAccountId);
  const control = accountBySubtype(ctx.orgId, inv.kind === 'sales' ? 'receivable' : 'payable')!;
  return tx(() => {
    const lines: LineInput[] = inv.kind === 'sales'
      ? [{ account_id: bank.id, debit: input.amount }, { account_id: control.id, credit: input.amount }]
      : [{ account_id: control.id, debit: input.amount }, { account_id: bank.id, credit: input.amount }];
    const entryId = createDraft(ctx, { date: input.date, description: `Payment ${inv.kind === 'sales' ? 'received for' : 'made for'} invoice ${inv.invoice_number}`, lines, source: 'payment', sourceReference: invoiceId });
    run('INSERT INTO invoice_payments (id, invoice_id, journal_entry_id, amount, paid_on) VALUES (?,?,?,?,?)', uuid(), invoiceId, entryId, input.amount, input.date);
    audit({ orgId: ctx.orgId, userId: ctx.userId, actor: ctx.agent ? 'agent' : 'user', action: 'invoice.payment_drafted', resourceType: 'invoice', resourceId: invoiceId, metadata: { amount: input.amount } });
    return entryId;
  });
}

/** Amount still owed. includePending counts draft payment entries too (to stop double-recording). */
export function invoiceOutstanding(invoiceId: string, includePending = false): number {
  const inv = get<{ total: number }>('SELECT total FROM invoices WHERE id=?', invoiceId)!;
  const paid = get<{ p: number }>(
    `SELECT COALESCE(SUM(ip.amount),0) AS p FROM invoice_payments ip JOIN journal_entries e ON e.id=ip.journal_entry_id
      WHERE ip.invoice_id=? AND e.status IN (${includePending ? "'draft','posted'" : "'posted'"})`, invoiceId)!.p;
  return inv.total - paid;
}

// Keep invoice status in step with its journal entries.
onPosted((ctx, entryId) => {
  run("UPDATE invoices SET status='open' WHERE journal_entry_id=? AND organisation_id=? AND status='draft'", entryId, ctx.orgId);
  const pay = get<{ invoice_id: string }>('SELECT invoice_id FROM invoice_payments WHERE journal_entry_id=?', entryId);
  if (pay && invoiceOutstanding(pay.invoice_id) <= 0) run("UPDATE invoices SET status='paid' WHERE id=?", pay.invoice_id);
});

export type Invoice = {
  id: string; organisation_id: string; kind: 'sales' | 'purchase'; supplier_id: string | null; customer_id: string | null; invoice_number: string;
  invoice_date: string; due_date: string | null; subtotal: number; vat_amount: number; total: number; is_valid_tax_invoice: number;
  document_id: string | null; journal_entry_id: string | null; status: string; created_at: string;
};

export function listInvoices(ctx: Ctx, f: { kind?: string; status?: string; q?: string } = {}) {
  requireAccess(ctx, 'view');
  const where = ['i.organisation_id=?'];
  const params: string[] = [ctx.orgId];
  if (f.kind) { where.push('i.kind=?'); params.push(f.kind); }
  if (f.status) { where.push('i.status=?'); params.push(f.status); }
  if (f.q) { where.push('(i.invoice_number LIKE ? OR COALESCE(s.name,c.name) LIKE ?)'); params.push(`%${f.q}%`, `%${f.q}%`); }
  return all<Invoice & { party: string; paid: number }>(
    `SELECT i.*, COALESCE(s.name, c.name) AS party,
            (SELECT COALESCE(SUM(ip.amount),0) FROM invoice_payments ip JOIN journal_entries e ON e.id=ip.journal_entry_id AND e.status='posted' WHERE ip.invoice_id=i.id) AS paid
       FROM invoices i LEFT JOIN suppliers s ON s.id=i.supplier_id LEFT JOIN customers c ON c.id=i.customer_id
      WHERE ${where.join(' AND ')} ORDER BY i.invoice_date DESC LIMIT 300`, ...params);
}

export function getInvoice(ctx: Ctx, id: string) {
  requireAccess(ctx, 'view');
  const inv = ownedRow<Invoice>('invoices', id, ctx.orgId, 'Invoice');
  const party = get<{ name: string; vat_number: string | null }>(
    `SELECT name, vat_number FROM ${inv.kind === 'sales' ? 'customers' : 'suppliers'} WHERE id=?`, (inv.kind === 'sales' ? inv.customer_id : inv.supplier_id)!);
  const lines = all<{ description: string; quantity: number; line_total: number; vat_code: string; vat_amount: number; account_code: string; account_name: string }>(
    `SELECT il.description, il.quantity, il.line_total, il.vat_code, il.vat_amount, a.account_code, a.account_name FROM invoice_lines il
       JOIN chart_of_accounts a ON a.id=il.account_id WHERE il.invoice_id=?`, id);
  const payments = all<{ amount: number; paid_on: string; journal_entry_id: string; status: string; entry_number: number }>(
    `SELECT ip.amount, ip.paid_on, ip.journal_entry_id, e.status, e.entry_number FROM invoice_payments ip JOIN journal_entries e ON e.id=ip.journal_entry_id WHERE ip.invoice_id=?`, id);
  return { invoice: inv, party, lines, payments, outstanding: invoiceOutstanding(id) };
}

onDiscarded((ctx, entryId) => {
  run("UPDATE invoices SET status='void' WHERE journal_entry_id=? AND organisation_id=? AND status='draft'", entryId, ctx.orgId);
});

/** Aged receivables / payables as at a date, from posted invoices and posted payments. */
export function aged(ctx: Ctx, kind: 'sales' | 'purchase', asAt = todayISO()) {
  requireAccess(ctx, 'view');
  const rows = all<{ id: string; invoice_number: string; party: string; invoice_date: string; due_date: string | null; total: number; paid: number }>(
    `SELECT i.id, i.invoice_number, COALESCE(s.name,c.name) AS party, i.invoice_date, i.due_date, i.total,
            (SELECT COALESCE(SUM(ip.amount),0) FROM invoice_payments ip JOIN journal_entries e ON e.id=ip.journal_entry_id
              WHERE ip.invoice_id=i.id AND e.status='posted' AND ip.paid_on<=?) AS paid
       FROM invoices i JOIN journal_entries je ON je.id=i.journal_entry_id AND je.status='posted'
       LEFT JOIN suppliers s ON s.id=i.supplier_id LEFT JOIN customers c ON c.id=i.customer_id
      WHERE i.organisation_id=? AND i.kind=? AND i.invoice_date<=? AND i.status!='void'`, asAt, ctx.orgId, kind, asAt);
  const buckets = ['current', '1-30', '31-60', '61-90', '90+'] as const;
  const out = rows.map((r) => {
    const outstanding = r.total - r.paid;
    const due = r.due_date ?? r.invoice_date;
    const days = Math.floor((Date.parse(asAt) - Date.parse(due)) / 86400_000);
    const bucket = days <= 0 ? 'current' : days <= 30 ? '1-30' : days <= 60 ? '31-60' : days <= 90 ? '61-90' : '90+';
    return { ...r, outstanding, days_overdue: Math.max(days, 0), bucket };
  }).filter((r) => r.outstanding !== 0);
  const byParty = new Map<string, Record<string, number>>();
  for (const r of out) {
    const p = byParty.get(r.party) ?? Object.fromEntries([...buckets, 'total'].map((b) => [b, 0]));
    p[r.bucket] += r.outstanding;
    p.total += r.outstanding;
    byParty.set(r.party, p);
  }
  const totals = Object.fromEntries([...buckets, 'total'].map((b) => [b, out.filter((r) => b === 'total' || r.bucket === b).reduce((s, r) => s + r.outstanding, 0)]));
  return { asAt, invoices: out, parties: [...byParty.entries()].map(([party, v]) => ({ party, ...v })), totals, buckets };
}
