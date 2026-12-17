// Financial statements built from posted journal entries only.
import { all, get } from './db.ts';
import { requireAccess, type Ctx } from './access.ts';
import { balances, natural, type Balance } from './ledger.ts';
import { addDays, addMonths, endOfMonth, financialYearFor, todayISO } from './dates.ts';
import { getOrganisation } from './orgs.ts';

export type Section = { title: string; rows: { code: string; name: string; amount: number; account_id?: string }[]; total: number };

const nonZero = (b: Balance[]) => b.filter((x) => x.balance !== 0);
const sum = (rows: { amount: number }[]) => rows.reduce((s, r) => s + r.amount, 0);
const toRows = (b: Balance[]): Section['rows'] => b.map((x) => ({ code: x.account_code, name: x.account_name, amount: natural(x), account_id: x.account_id }));

export function incomeStatement(ctx: Ctx, from: string, to: string) {
  requireAccess(ctx, 'view');
  const b = nonZero(balances(ctx.orgId, { from, to }));
  const income = toRows(b.filter((x) => x.account_type === 'income'));
  const cos = toRows(b.filter((x) => x.account_type === 'expense' && x.subtype === 'cost_of_sales'));
  const expenses = toRows(b.filter((x) => x.account_type === 'expense' && x.subtype !== 'cost_of_sales' && x.subtype !== 'income_tax_expense'));
  const tax = toRows(b.filter((x) => x.subtype === 'income_tax_expense'));
  const revenue = sum(income), costOfSales = sum(cos);
  const grossProfit = revenue - costOfSales;
  const operatingExpenses = sum(expenses);
  const profitBeforeTax = grossProfit - operatingExpenses;
  const incomeTax = sum(tax);
  return {
    from, to,
    sections: [
      { title: 'Income', rows: income, total: revenue },
      { title: 'Cost of sales', rows: cos, total: costOfSales },
      { title: 'Operating expenses', rows: expenses, total: operatingExpenses },
      { title: 'Income tax', rows: tax, total: incomeTax },
    ] as Section[],
    revenue, costOfSales, grossProfit, operatingExpenses, profitBeforeTax, incomeTax, netProfit: profitBeforeTax - incomeTax,
  };
}

export function balanceSheet(ctx: Ctx, asAt: string) {
  requireAccess(ctx, 'view');
  const org = getOrganisation(ctx.orgId);
  const fy = financialYearFor(asAt, org.financial_year_end_month);
  const all_ = balances(ctx.orgId, { to: asAt });
  const b = nonZero(all_);
  const assets = toRows(b.filter((x) => x.account_type === 'asset'));
  const liabilities = toRows(b.filter((x) => x.account_type === 'liability'));
  const equity = toRows(b.filter((x) => x.account_type === 'equity'));
  // Earnings: prior years roll into retained earnings; the current year is shown separately (no closing entries needed).
  const pl = (bs: Balance[]) => -bs.filter((x) => ['income', 'expense'].includes(x.account_type)).reduce((s, x) => s + x.balance, 0);
  const priorEarnings = pl(balances(ctx.orgId, { to: addDays(fy.start, -1) }));
  const currentEarnings = pl(balances(ctx.orgId, { from: fy.start, to: asAt }));
  if (priorEarnings) equity.push({ code: '', name: 'Retained earnings – prior years', amount: priorEarnings });
  equity.push({ code: '', name: `Profit / (loss) for the year to date (from ${fy.start})`, amount: currentEarnings });
  const totalAssets = sum(assets), totalLiabilities = sum(liabilities), totalEquity = sum(equity);
  return {
    asAt,
    sections: [
      { title: 'Assets', rows: assets, total: totalAssets },
      { title: 'Liabilities', rows: liabilities, total: totalLiabilities },
      { title: 'Equity', rows: equity, total: totalEquity },
    ] as Section[],
    totalAssets, totalLiabilities, totalEquity, balanced: totalAssets === totalLiabilities + totalEquity,
  };
}

/** Direct-method cash flow: movements on bank/cash accounts classified by the other side of each entry. */
export function cashFlow(ctx: Ctx, from: string, to: string) {
  requireAccess(ctx, 'view');
  const rows = all<{ entry_id: string; cash: number; other_type: string; other_subtype: string | null; other_name: string }>(
    `WITH cash AS (
       SELECT l.journal_entry_id AS entry_id, SUM(l.debit - l.credit) AS cash
         FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id JOIN chart_of_accounts a ON a.id=l.account_id
        WHERE e.organisation_id=? AND e.status IN ('posted','reversed') AND e.entry_date BETWEEN ? AND ? AND a.subtype='bank'
        GROUP BY l.journal_entry_id)
     SELECT entry_id, cash, other_type, other_subtype, other_name FROM (
       SELECT c.entry_id, c.cash, a.account_type AS other_type, a.subtype AS other_subtype, a.account_name AS other_name,
              ROW_NUMBER() OVER (PARTITION BY c.entry_id ORDER BY (CASE WHEN a.subtype IN ('vat_input','vat_output') THEN 1 ELSE 0 END), l.debit + l.credit DESC) AS rn
         FROM cash c JOIN journal_lines l ON l.journal_entry_id=c.entry_id JOIN chart_of_accounts a ON a.id=l.account_id
        WHERE a.subtype IS NOT 'bank') WHERE rn = 1`, ctx.orgId, from, to);
  const cls = (t: string, s: string | null) =>
    t === 'asset' && (s === 'fixed_asset' || s === 'loan_receivable') ? 'Investing activities'
      : (t === 'liability' && (s === 'loan' || s === 'credit_card')) || t === 'equity' ? 'Financing activities'
        : 'Operating activities';
  const groups = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const g = cls(r.other_type, r.other_subtype);
    const label = r.other_subtype === 'drawings' ? 'Drawings' : r.other_subtype === 'contributions' ? 'Owner contributions' : r.other_name;
    const m = groups.get(g) ?? new Map();
    m.set(label, (m.get(label) ?? 0) + r.cash);
    groups.set(g, m);
  }
  const sections: Section[] = ['Operating activities', 'Investing activities', 'Financing activities'].map((title) => {
    const m = groups.get(title) ?? new Map();
    const rs = [...m.entries()].map(([name, amount]) => ({ code: '', name, amount })).sort((a, b) => a.amount - b.amount);
    return { title, rows: rs, total: sum(rs) };
  });
  const opening = cashBalance(ctx.orgId, addDays(from, -1));
  const closing = cashBalance(ctx.orgId, to);
  const net = sections.reduce((s, x) => s + x.total, 0);
  return { from, to, sections, net, opening, closing, reconciles: opening + net === closing };
}

export function cashBalance(orgId: string, asAt: string) {
  return get<{ b: number }>(
    `SELECT COALESCE(SUM(l.debit-l.credit),0) AS b FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id JOIN chart_of_accounts a ON a.id=l.account_id
      WHERE e.organisation_id=? AND e.status IN ('posted','reversed') AND e.entry_date<=? AND a.subtype='bank'`, orgId, asAt)!.b;
}

/** Monthly income, expenses and profit for the last N months (dashboard chart). */
export function monthlyPerformance(ctx: Ctx, months = 12, to = todayISO()) {
  requireAccess(ctx, 'view');
  const start = addMonths(`${to.slice(0, 7)}-01`, -(months - 1));
  const rows = all<{ m: string; income: number; expenses: number }>(
    `SELECT substr(e.entry_date,1,7) AS m,
            SUM(CASE WHEN a.account_type='income' THEN l.credit-l.debit ELSE 0 END) AS income,
            SUM(CASE WHEN a.account_type='expense' AND a.subtype IS NOT 'income_tax_expense' THEN l.debit-l.credit ELSE 0 END) AS expenses
       FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id JOIN chart_of_accounts a ON a.id=l.account_id
      WHERE e.organisation_id=? AND e.status IN ('posted','reversed') AND e.entry_date BETWEEN ? AND ? GROUP BY m`, ctx.orgId, start, to);
  const out = [];
  for (let i = 0; i < months; i++) {
    const m = addMonths(start, i).slice(0, 7);
    const r = rows.find((x) => x.m === m);
    out.push({ month: m, income: r?.income ?? 0, expenses: r?.expenses ?? 0, profit: (r?.income ?? 0) - (r?.expenses ?? 0) });
  }
  return out;
}

export function monthRange(ym: string) {
  const [y, m] = ym.split('-').map(Number);
  return { from: `${ym}-01`, to: endOfMonth(y, m) };
}
