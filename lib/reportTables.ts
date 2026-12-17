// Turns financial reports into plain tables, used both for display and for Excel / CSV export.
import { UserError } from './db.ts';
import type { Ctx } from './access.ts';
import { incomeStatement, balanceSheet, cashFlow, type Section } from './reports.ts';
import { trialBalance, generalLedger } from './ledger.ts';
import { aged } from './invoices.ts';
import { assetSchedule } from './assets.ts';
import { getOrganisation } from './orgs.ts';
import { financialYearFor } from './dates.ts';

export type Cell = string | number | null;
export type Sheet = { name: string; rows: Cell[][]; moneyCols: number[]; boldRows: number[] };
export type ReportTable = { title: string; subtitle: string; sheets: Sheet[]; checks: { ok: boolean; message: string }[] };

export const REPORTS = {
  pl: 'Income statement',
  bs: 'Balance sheet',
  cf: 'Cash flow statement',
  tb: 'Trial balance',
  ar: 'Aged receivables',
  ap: 'Aged payables',
  fa: 'Fixed asset register',
  gl: 'General ledger',
} as const;
export type ReportKey = keyof typeof REPORTS;

function sectionsSheet(name: string, sections: Section[], totals: [string, number][]): Sheet {
  const rows: Cell[][] = [['Code', 'Account', 'Amount']];
  const bold: number[] = [0];
  for (const s of sections) {
    if (!s.rows.length && !s.total) continue;
    rows.push([null, s.title, null]); bold.push(rows.length - 1);
    for (const r of s.rows) rows.push([r.code, r.name, r.amount]);
    rows.push([null, `Total ${s.title.toLowerCase()}`, s.total]); bold.push(rows.length - 1);
  }
  for (const [label, v] of totals) { rows.push([null, label, v]); bold.push(rows.length - 1); }
  return { name, rows, moneyCols: [2], boldRows: bold };
}

export function buildReport(ctx: Ctx, key: string, from: string, to: string, opts: { account?: string } = {}): ReportTable {
  const org = getOrganisation(ctx.orgId);
  const period = `${from} to ${to}`;
  switch (key as ReportKey) {
    case 'pl': {
      const r = incomeStatement(ctx, from, to);
      return { title: REPORTS.pl, subtitle: `${org.name} · ${period}`, checks: [],
        sheets: [sectionsSheet('Income statement', r.sections, [['Gross profit', r.grossProfit], ['Profit before tax', r.profitBeforeTax], ['Net profit / (loss)', r.netProfit]])] };
    }
    case 'bs': {
      const r = balanceSheet(ctx, to);
      return { title: REPORTS.bs, subtitle: `${org.name} · as at ${to}`,
        checks: [{ ok: r.balanced, message: r.balanced ? 'Assets equal liabilities plus equity.' : 'The balance sheet does not balance – check for posting errors.' }],
        sheets: [sectionsSheet('Balance sheet', r.sections, [['Total liabilities and equity', r.totalLiabilities + r.totalEquity]])] };
    }
    case 'cf': {
      const r = cashFlow(ctx, from, to);
      const s = sectionsSheet('Cash flow', r.sections, [['Net change in cash', r.net], ['Opening cash', r.opening], ['Closing cash', r.closing]]);
      return { title: REPORTS.cf, subtitle: `${org.name} · ${period} · direct method`, sheets: [s],
        checks: [{ ok: r.reconciles, message: r.reconciles ? 'Opening cash plus net movement equals closing cash.' : 'Cash flow does not reconcile to the bank balances.' }] };
    }
    case 'tb': {
      const r = trialBalance(ctx, to);
      const rows: Cell[][] = [['Code', 'Account', 'Type', 'Debit', 'Credit']];
      for (const b of r.rows) rows.push([b.account_code, b.account_name, b.account_type, b.balance > 0 ? b.balance : null, b.balance < 0 ? -b.balance : null]);
      rows.push([null, 'Total', null, r.totalDebit, r.totalCredit]);
      return { title: REPORTS.tb, subtitle: `${org.name} · as at ${to}`, checks: [{ ok: r.balanced, message: r.balanced ? 'Debits equal credits.' : 'The trial balance does not balance.' }],
        sheets: [{ name: 'Trial balance', rows, moneyCols: [3, 4], boldRows: [0, rows.length - 1] }] };
    }
    case 'ar': case 'ap': {
      const r = aged(ctx, key === 'ar' ? 'sales' : 'purchase', to);
      const head = [key === 'ar' ? 'Customer' : 'Supplier', ...r.buckets.map((b) => (b === 'current' ? 'Current' : `${b} days`)), 'Total'];
      const rows: Cell[][] = [head, ...r.parties.map((p) => [p.party, ...r.buckets.map((b) => (p as unknown as Record<string, number>)[b]), (p as unknown as Record<string, number>).total])];
      rows.push(['Total', ...r.buckets.map((b) => r.totals[b]), r.totals.total]);
      const detail: Cell[][] = [['Invoice', key === 'ar' ? 'Customer' : 'Supplier', 'Date', 'Due', 'Days overdue', 'Outstanding'], ...r.invoices.map((i) => [i.invoice_number, i.party, i.invoice_date, i.due_date, i.days_overdue, i.outstanding])];
      return { title: REPORTS[key as 'ar' | 'ap'], subtitle: `${org.name} · as at ${to}`, checks: [],
        sheets: [{ name: 'Summary', rows, moneyCols: [1, 2, 3, 4, 5, 6], boldRows: [0, rows.length - 1] }, { name: 'Invoices', rows: detail, moneyCols: [5], boldRows: [0] }] };
    }
    case 'fa': {
      const fy = financialYearFor(to, org.financial_year_end_month);
      const list = assetSchedule(ctx, to, fy.start, fy.end);
      const rows: Cell[][] = [['Asset', 'Acquired', 'Account', 'Cost', 'Accumulated depreciation', 'Carrying amount', `Wear-and-tear allowance ${fy.start} – ${fy.end}`]];
      for (const x of list) rows.push([x.description, x.acquisition_date, x.account_name, x.cost, x.accumulated, x.carrying, x.wearAndTear]);
      rows.push(['Total', null, null, list.reduce((s, x) => s + x.cost, 0), list.reduce((s, x) => s + x.accumulated, 0), list.reduce((s, x) => s + x.carrying, 0), list.reduce((s, x) => s + x.wearAndTear, 0)]);
      return { title: REPORTS.fa, subtitle: `${org.name} · as at ${to}`, checks: [], sheets: [{ name: 'Fixed assets', rows, moneyCols: [3, 4, 5, 6], boldRows: [0, rows.length - 1] }] };
    }
    case 'gl': {
      if (!opts.account) throw new UserError('Choose an account.');
      const g = generalLedger(ctx, opts.account, from, to);
      const rows: Cell[][] = [['Date', 'Entry', 'Description', 'VAT code', 'Debit', 'Credit', 'Balance'], [from, null, 'Opening balance', null, null, null, g.opening]];
      for (const l of g.lines) rows.push([l.entry_date, l.entry_number, l.description + (l.line_description ? ` – ${l.line_description}` : ''), l.tax_code, l.debit || null, l.credit || null, l.running]);
      rows.push([to, null, 'Closing balance', null, null, null, g.closing]);
      return { title: `${REPORTS.gl}: ${g.account.account_code} ${g.account.account_name}`, subtitle: `${org.name} · ${period}`, checks: [], sheets: [{ name: 'Ledger', rows, moneyCols: [4, 5, 6], boldRows: [0, 1, rows.length - 1] }] };
    }
  }
  throw new UserError('Unknown report.');
}
