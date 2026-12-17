// Compliance monitoring (deadlines, missing records, outstanding obligations), financial intelligence insights
// and notifications. Deterministic rules – every item points to the records it is based on.
import { all, get, run, uuid } from './db.ts';
import { audit } from './audit.ts';
import { requireAccess, type Ctx } from './access.ts';
import { COMPANY_TYPES, PERSON_TYPES, type ReturnType } from './constants.ts';
import { getOrganisation } from './orgs.ts';
import { addDays, addMonths, endOfMonth, financialYearFor, todayISO } from './dates.ts';
import { dueDate, ruleFor, type TaxReturn } from './tax/returns.ts';
import { cashBalance } from './reports.ts';
import { sendEmail } from './email.ts';

export type Check = { key: string; severity: 'info' | 'warning' | 'error'; area: string; message: string; link: string; count?: number };

// ---------------------------------------------------------------- deadlines
export function ensureDeadlines(orgId: string, today = todayISO()) {
  const org = getOrganisation(orgId);
  if (org.is_practice) return;
  const add = (type: ReturnType, label: string, end: string, start: string, taxYear: number | null) => {
    const d = dueDate({ tax_type: type, period_end: end, tax_period: label, tax_year: taxYear, period_start: start });
    run(`INSERT INTO tax_deadlines (id, organisation_id, tax_type, tax_period, due_date, basis) VALUES (?,?,?,?,?,?)
         ON CONFLICT(organisation_id, tax_type, tax_period) DO NOTHING`, uuid(), orgId, type, label, d.date, d.basis);
  };
  const horizon = addMonths(today, 4);
  const back = addMonths(today, -3);
  // VAT201: periods of 1 or 2 months (bi-monthly periods assumed to end in even months unless earlier returns show otherwise).
  if (org.vat_number) {
    const months = org.vat_period_months ?? 2;
    const odd = months === 2 && get<{ n: number }>("SELECT COUNT(*) AS n FROM tax_returns WHERE organisation_id=? AND tax_type='VAT201' AND CAST(substr(period_end,6,2) AS INTEGER)%2=1", orgId)!.n > 0;
    for (let d = `${back.slice(0, 7)}-01`; d <= horizon; d = addMonths(d, 1)) {
      const m = Number(d.slice(5, 7)), y = Number(d.slice(0, 4));
      if (months === 2 && (m % 2 === 1) !== odd) continue;
      if (months > 2 && m % months !== 0) continue;
      const end = endOfMonth(y, m);
      const start = addMonths(`${d.slice(0, 7)}-01`, -(months - 1));
      add('VAT201', months === 1 ? d.slice(0, 7) : `${start.slice(0, 7)} to ${d.slice(0, 7)}`, end, start, null);
    }
  }
  if (org.paye_reference) {
    for (let d = `${back.slice(0, 7)}-01`; d <= horizon; d = addMonths(d, 1)) {
      const [y, m] = d.split('-').map(Number);
      add('EMP201', d.slice(0, 7), endOfMonth(y, m), d, null);
    }
    const fy = financialYearFor(today, 2);
    add('EMP501', `${fy.year} interim`, `${fy.year - 1}-08-31`, fy.start, fy.year);
    add('EMP501', `${fy.year - 1} annual`, endOfMonth(fy.year - 1, 2), `${fy.year - 2}-03-01`, fy.year - 1);
  }
  const provisional = COMPANY_TYPES.includes(org.entity_type) || org.entity_type === 'sole_proprietor';
  const yem = PERSON_TYPES.includes(org.entity_type) ? 2 : org.financial_year_end_month;
  const fy = financialYearFor(today, yem);
  if (provisional) {
    add('IRP6', `${fy.year}-P1`, fy.end, fy.start, fy.year);
    add('IRP6', `${fy.year}-P2`, fy.end, fy.start, fy.year);
  }
  if (COMPANY_TYPES.includes(org.entity_type)) {
    const prev = financialYearFor(addDays(fy.start, -1), yem);
    add('ITR14', String(prev.year), prev.end, prev.start, prev.year);
  }
  if (PERSON_TYPES.includes(org.entity_type)) {
    const prev = financialYearFor(addDays(fy.start, -1), 2);
    add('ITR12', String(prev.year), prev.end, prev.start, prev.year);
  }
}

export function listDeadlines(ctx: Ctx, opts: { from?: string; to?: string } = {}) {
  requireAccess(ctx, 'view');
  ensureDeadlines(ctx.orgId);
  return all<{ id: string; tax_type: ReturnType; tax_period: string; due_date: string | null; basis: string | null; notification_status: string; return_id: string | null; return_status: string | null }>(
    `SELECT d.*, r.id AS return_id, r.status AS return_status FROM tax_deadlines d
       LEFT JOIN tax_returns r ON r.organisation_id=d.organisation_id AND r.tax_type=d.tax_type AND r.tax_period=d.tax_period AND r.status!='rejected'
      WHERE d.organisation_id=? AND (d.due_date IS NULL OR d.due_date BETWEEN ? AND ?) ORDER BY d.due_date IS NULL, d.due_date`,
    ctx.orgId, opts.from ?? addMonths(todayISO(), -6), opts.to ?? addMonths(todayISO(), 6));
}

// ---------------------------------------------------------------- checks
export function complianceChecks(ctx: Ctx, today = todayISO()): Check[] {
  requireAccess(ctx, 'view');
  const org = getOrganisation(ctx.orgId);
  const checks: Check[] = [];
  const n = (sql: string, ...p: (string | number)[]) => get<{ n: number }>(sql, ...p)!.n;
  if (org.is_practice) return checks;

  for (const d of listDeadlines(ctx, { from: addDays(today, -365), to: addDays(today, 45) })) {
    if (!d.due_date || ['submitted', 'acknowledged'].includes(d.return_status ?? '')) continue;
    const overdue = d.due_date < today;
    const days = Math.round((Date.parse(d.due_date) - Date.parse(today)) / 86400_000);
    checks.push({
      key: `deadline:${d.tax_type}:${d.tax_period}`, severity: overdue ? 'error' : days <= 14 ? 'warning' : 'info', area: 'SARS deadlines',
      message: overdue ? `${d.tax_type} for ${d.tax_period} was due ${d.due_date} and has not been recorded as submitted.`
        : `${d.tax_type} for ${d.tax_period} is due ${d.due_date} (${days} day${days === 1 ? '' : 's'}).${d.return_id ? ` Return status: ${d.return_status?.replace(/_/g, ' ')}.` : ' Not started.'}`,
      link: d.return_id ? `/tax/${d.return_id}` : '/tax?new=' + d.tax_type,
    });
  }
  const awaiting = n("SELECT COUNT(*) AS n FROM tax_returns WHERE organisation_id=? AND status='awaiting_approval'", ctx.orgId);
  if (awaiting) checks.push({ key: 'returns:awaiting', severity: 'warning', area: 'Approvals', message: `${awaiting} tax return(s) awaiting approval.`, link: '/approvals', count: awaiting });
  const rejected = n("SELECT COUNT(*) AS n FROM tax_returns WHERE organisation_id=? AND status='rejected'", ctx.orgId);
  if (rejected) checks.push({ key: 'returns:rejected', severity: 'error', area: 'SARS', message: `${rejected} return(s) were rejected by SARS and need correction.`, link: '/tax?status=rejected', count: rejected });
  const drafts = n("SELECT COUNT(*) AS n FROM journal_entries WHERE organisation_id=? AND status='draft'", ctx.orgId);
  if (drafts) checks.push({ key: 'journals:draft', severity: 'warning', area: 'Bookkeeping', message: `${drafts} draft journal entr${drafts === 1 ? 'y needs' : 'ies need'} review and posting.`, link: '/approvals', count: drafts });
  const docs = n("SELECT COUNT(*) AS n FROM documents WHERE organisation_id=? AND processing_status IN ('uploaded','needs_review','failed')", ctx.orgId);
  if (docs) checks.push({ key: 'documents:review', severity: 'warning', area: 'Documents', message: `${docs} document(s) need review.`, link: '/documents?status=needs_review', count: docs });
  const unrec = n("SELECT COUNT(*) AS n FROM bank_transactions WHERE organisation_id=? AND status='unmatched' AND transaction_date<=?", ctx.orgId, addDays(today, -3));
  if (unrec) checks.push({ key: 'bank:unreconciled', severity: 'warning', area: 'Bank reconciliation', message: `${unrec} bank transaction(s) are not reconciled.`, link: '/bank', count: unrec });
  const noDocs = n(
    `SELECT COUNT(*) AS n FROM (
       SELECT e.id FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id=e.id JOIN chart_of_accounts a ON a.id=l.account_id AND a.subtype='vat_input'
        WHERE e.organisation_id=? AND e.status='posted' AND e.entry_date>=? AND (
          EXISTS (SELECT 1 FROM expenses x WHERE x.journal_entry_id=e.id AND x.document_id IS NULL)
          OR EXISTS (SELECT 1 FROM invoices i WHERE i.journal_entry_id=e.id AND i.is_valid_tax_invoice=0)
          OR (e.source IN ('bank','manual','agent') AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.journal_entry_id=e.id)))
        GROUP BY e.id)`, ctx.orgId, addMonths(today, -6));
  if (noDocs) checks.push({ key: 'vat:no_invoice', severity: 'warning', area: 'Missing documents', message: `${noDocs} expense(s) with input VAT have no valid tax invoice on file; the VAT can't be claimed until they are uploaded.`, link: '/bookkeeping?missing=1', count: noDocs });

  if (!org.tax_reference) checks.push({ key: 'missing:tax_reference', severity: 'warning', area: 'Registrations', message: 'No income tax reference number is recorded for this organisation.', link: '/settings' });
  if (!org.paye_reference && n("SELECT COUNT(*) AS n FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id JOIN chart_of_accounts a ON a.id=l.account_id WHERE e.organisation_id=? AND e.status='posted' AND a.subtype='salaries' AND e.entry_date>=?", ctx.orgId, addMonths(today, -3)))
    checks.push({ key: 'missing:paye', severity: 'warning', area: 'Registrations', message: 'Salaries are being paid but no PAYE reference is recorded. Employers must register for PAYE if any employee earns above the tax threshold.', link: '/settings' });

  // VAT registration: compulsory when taxable supplies exceed the threshold in any 12-month period.
  if (!org.vat_number) {
    const vat = ruleFor('VAT', { date: today });
    const threshold = vat ? Math.round(JSON.parse(vat.parameters).registration_threshold * 100) : 100000000;
    const turnover = -get<{ b: number }>(
      `SELECT COALESCE(SUM(l.debit-l.credit),0) AS b FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id JOIN chart_of_accounts a ON a.id=l.account_id
        WHERE e.organisation_id=? AND e.status IN ('posted','reversed') AND a.account_type='income' AND a.subtype IN ('sales') AND e.entry_date>?`, ctx.orgId, addMonths(today, -12))!.b;
    if (turnover > threshold) checks.push({ key: 'vat:register', severity: 'error', area: 'Registrations', message: `Sales in the last 12 months (R ${(turnover / 100).toFixed(0)}) exceed the R ${(threshold / 100).toFixed(0)} VAT registration threshold. Registration is compulsory (VAT Act s 23).`, link: '/settings' });
    else if (turnover > threshold * 0.8) checks.push({ key: 'vat:approaching', severity: 'info', area: 'Registrations', message: `Sales in the last 12 months are within 20% of the VAT registration threshold.`, link: '/reports' });
  }

  // Tax payments outstanding on submitted returns
  for (const r of all<TaxReturn & { results: string; paid: number }>(
    `SELECT t.*, (SELECT results FROM tax_calculations c WHERE c.tax_return_id=t.id ORDER BY c.created_at DESC LIMIT 1) AS results,
            (SELECT COALESCE(SUM(amount),0) FROM tax_payments p WHERE p.tax_return_id=t.id) AS paid
       FROM tax_returns t WHERE t.organisation_id=? AND t.status IN ('submitted','acknowledged')`, ctx.orgId)) {
    const due = r.results ? JSON.parse(r.results).result : 0;
    if (due > 0 && r.paid < due)
      checks.push({ key: `payment:${r.id}`, severity: 'warning', area: 'Tax payments', message: `${r.tax_type} ${r.tax_period}: R ${((due - r.paid) / 100).toFixed(2)} not yet recorded as paid to SARS.`, link: `/tax/${r.id}` });
  }
  const assessments = n("SELECT COUNT(*) AS n FROM tax_assessments a JOIN tax_returns r ON r.id=a.tax_return_id WHERE r.organisation_id=? AND a.status IN ('open','disputed')", ctx.orgId);
  if (assessments) checks.push({ key: 'assessments:open', severity: 'warning', area: 'SARS', message: `${assessments} SARS assessment(s) are unresolved.`, link: '/tax', count: assessments });
  const unverified = all<{ tax_type: string; tax_year: number | null }>(
    "SELECT tax_type, tax_year FROM tax_rule_versions WHERE verification_status='unverified' AND (effective_to IS NULL OR effective_to>=?) AND effective_from<=?", addMonths(today, -18), addMonths(today, 3));
  if (unverified.length) checks.push({ key: 'rules:unverified', severity: 'info', area: 'Tax rules', message: `Tax rule versions awaiting verification: ${unverified.map((u) => `${u.tax_type}${u.tax_year ? ' ' + u.tax_year : ''}`).join(', ')}. Returns using them can be estimated but not approved.`, link: '/tax/rules' });
  return checks.sort((a, b) => ['error', 'warning', 'info'].indexOf(a.severity) - ['error', 'warning', 'info'].indexOf(b.severity));
}

// ---------------------------------------------------------------- financial intelligence
export type Insight = { key: string; kind: string; message: string; basis: 'fact' | 'estimate' | 'assumption'; refs: string[]; link: string };

export function financialInsights(ctx: Ctx, today = todayISO()): Insight[] {
  requireAccess(ctx, 'view');
  const out: Insight[] = [];
  const thisMonth = today.slice(0, 7);
  const lastMonth = addMonths(`${thisMonth}-01`, -1).slice(0, 7);
  const prevMonth = addMonths(`${thisMonth}-01`, -2).slice(0, 7);
  const exp = (ym: string) => get<{ s: number }>(
    `SELECT COALESCE(SUM(l.debit-l.credit),0) AS s FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id JOIN chart_of_accounts a ON a.id=l.account_id
      WHERE e.organisation_id=? AND e.status IN ('posted','reversed') AND a.account_type='expense' AND a.subtype IS NOT 'income_tax_expense' AND substr(e.entry_date,1,7)=?`, ctx.orgId, ym)!.s;
  // Compare the last two complete months.
  const a = exp(lastMonth), b = exp(prevMonth);
  if (b > 0 && a > 0) {
    const pct = Math.round(((a - b) / b) * 100);
    if (Math.abs(pct) >= 15)
      out.push({ key: `expenses:${lastMonth}`, kind: 'trend', basis: 'fact', link: '/reports?report=income&from=' + prevMonth + '-01',
        message: `Your expenses ${pct > 0 ? 'increased' : 'decreased'} by ${Math.abs(pct)}% in ${lastMonth} (R ${(a / 100).toFixed(0)}) compared with ${prevMonth} (R ${(b / 100).toFixed(0)}).`,
        refs: [`Posted expense lines ${prevMonth} and ${lastMonth}`] });
  }
  // Deposits recorded straight to income without an invoice (VAT-registered businesses should issue tax invoices).
  const deposits = all<{ entry_number: number; amount: number; entry_date: string }>(
    `SELECT e.entry_number, l.credit AS amount, e.entry_date FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id=e.id JOIN chart_of_accounts a ON a.id=l.account_id
      WHERE e.organisation_id=? AND e.status='posted' AND e.source='bank' AND a.account_type='income' AND a.subtype='sales' AND e.entry_date>=?`, ctx.orgId, addDays(today, -90));
  if (deposits.length)
    out.push({ key: `deposits_no_invoice:${today.slice(0, 7)}`, kind: 'records', basis: 'fact', link: '/bank',
      message: `${deposits.length} payment(s) received in the last 90 days were recorded as sales without a matching customer invoice.`,
      refs: deposits.slice(0, 8).map((d) => `Journal #${d.entry_number} (${d.entry_date})`) });
  // Possible capital items expensed (SARS allows items under R7 000 to be written off in full; larger items are usually capital).
  const capital = all<{ entry_number: number; account_name: string; amount: number; description: string }>(
    `SELECT e.entry_number, a.account_name, l.debit AS amount, COALESCE(l.description, e.description) AS description
       FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id JOIN chart_of_accounts a ON a.id=l.account_id
      WHERE e.organisation_id=? AND e.status='posted' AND a.account_type='expense' AND a.account_code IN ('6030','6110','6160','6190') AND l.debit>=700000 AND e.entry_date>=?`,
    ctx.orgId, addMonths(today, -12));
  if (capital.length)
    out.push({ key: `capital:${capital.map((c) => c.entry_number).join(',')}`, kind: 'classification', basis: 'assumption', link: '/bookkeeping',
      message: `${capital.length} expense(s) of R7 000 or more may be capital purchases (equipment, computers, furniture) that should be added to the fixed asset register instead of expensed.`,
      refs: capital.slice(0, 8).map((c) => `#${c.entry_number} ${c.description} – ${c.account_name} R ${(c.amount / 100).toFixed(2)}`) });
  // Cash versus tax due soon (estimates from the latest calculations).
  const dueSoon = all<{ tax_type: string; tax_period: string; results: string }>(
    `SELECT t.tax_type, t.tax_period, (SELECT results FROM tax_calculations c WHERE c.tax_return_id=t.id ORDER BY created_at DESC LIMIT 1) AS results
       FROM tax_returns t JOIN tax_deadlines d ON d.organisation_id=t.organisation_id AND d.tax_type=t.tax_type AND d.tax_period=t.tax_period
      WHERE t.organisation_id=? AND t.status NOT IN ('submitted','acknowledged') AND d.due_date BETWEEN ? AND ?`, ctx.orgId, today, addDays(today, 60));
  const taxDue = dueSoon.reduce((s, r) => s + Math.max(0, r.results ? JSON.parse(r.results).result : 0), 0);
  const cash = cashBalance(ctx.orgId, today);
  if (taxDue > 0 && cash < taxDue)
    out.push({ key: `cash_vs_tax:${today.slice(0, 7)}`, kind: 'cash', basis: 'estimate', link: '/compliance',
      message: `Your bank balance (R ${(cash / 100).toFixed(0)}) may be insufficient for estimated tax payments of R ${(taxDue / 100).toFixed(0)} due in the next 60 days.`,
      refs: dueSoon.map((r) => `${r.tax_type} ${r.tax_period}`) });
  // Provisional tax estimate drift between periods
  const irp6 = all<{ tax_period: string; inputs: string }>("SELECT tax_period, inputs FROM tax_returns WHERE organisation_id=? AND tax_type='IRP6' ORDER BY tax_period DESC LIMIT 2", ctx.orgId);
  if (irp6.length === 2) {
    const [p2, p1] = irp6.map((r) => Number(JSON.parse(r.inputs).estimated_taxable_income) || 0);
    if (p1 > 0 && Math.abs(p2 - p1) / p1 > 0.2)
      out.push({ key: `irp6_drift:${irp6[0].tax_period}`, kind: 'tax', basis: 'estimate', link: '/tax?type=IRP6',
        message: `Your provisional tax estimate for ${irp6[0].tax_period} (R ${(p2 / 100).toFixed(0)}) differs by ${Math.round(((p2 - p1) / p1) * 100)}% from ${irp6[1].tax_period} (R ${(p1 / 100).toFixed(0)}).`,
        refs: irp6.map((r) => `IRP6 ${r.tax_period}`) });
  }
  return out;
}

/** Store insights as recommendations (deduplicated) so they can be accepted or dismissed. */
export function syncRecommendations(ctx: Ctx) {
  for (const i of financialInsights(ctx))
    run(`INSERT INTO agent_recommendations (id, organisation_id, source, kind, recommendation, basis, record_refs, dedupe_key, confidence) VALUES (?,?,?,?,?,?,?,?,?)
         ON CONFLICT(organisation_id, dedupe_key) DO NOTHING`, uuid(), ctx.orgId, 'insights', i.kind, i.message, i.basis, JSON.stringify({ refs: i.refs, link: i.link }), i.key, i.basis === 'fact' ? 1 : 0.6);
}

export function listRecommendations(ctx: Ctx, status = 'open') {
  requireAccess(ctx, 'view');
  return all<{ id: string; source: string; kind: string; recommendation: string; basis: string; record_refs: string; created_at: string }>(
    'SELECT * FROM agent_recommendations WHERE organisation_id=? AND review_status=? ORDER BY created_at DESC LIMIT 50', ctx.orgId, status)
    .map((r) => ({ ...r, refs: JSON.parse(r.record_refs) as { refs?: string[]; link?: string } }));
}

export function reviewRecommendation(ctx: Ctx, id: string, status: 'accepted' | 'dismissed') {
  requireAccess(ctx, 'capture');
  run('UPDATE agent_recommendations SET review_status=?, reviewed_by=? WHERE id=? AND organisation_id=?', status, ctx.userId, id, ctx.orgId);
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: `recommendation.${status}`, resourceType: 'recommendation', resourceId: id });
}

// ---------------------------------------------------------------- notifications
const lastSync = new Map<string, number>();

/** Turn warnings/errors into notifications for every member (at most every 10 minutes per organisation). */
export async function syncNotifications(ctx: Ctx, force = false) {
  const t = lastSync.get(ctx.orgId) ?? 0;
  if (!force && Date.now() - t < 10 * 60_000) return;
  lastSync.set(ctx.orgId, Date.now());
  const checks = complianceChecks(ctx).filter((c) => c.severity !== 'info');
  syncRecommendations(ctx);
  const users = all<{ user_id: string; email: string; full_name: string }>(
    `SELECT DISTINCT m.user_id, p.email, p.full_name FROM organisation_members m JOIN profiles p ON p.id=m.user_id WHERE m.organisation_id=? AND m.status='active'
     UNION SELECT DISTINCT ca.authorised_user_id, p.email, p.full_name FROM client_authorisations ca JOIN clients c ON c.id=ca.client_id JOIN profiles p ON p.id=ca.authorised_user_id
      WHERE c.client_organisation_id=? AND c.engagement_status='active' AND ca.revoked_at IS NULL`, ctx.orgId, ctx.orgId);
  const org = getOrganisation(ctx.orgId);
  for (const u of users) {
    const fresh: string[] = [];
    for (const c of checks) {
      const dedupe = `${ctx.orgId}:${c.key}:${c.message.length}`;
      const r = run(`INSERT INTO notifications (id, user_id, organisation_id, notification_type, severity, message, link, dedupe_key) VALUES (?,?,?,?,?,?,?,?)
                     ON CONFLICT(user_id, dedupe_key) DO NOTHING`, uuid(), u.user_id, ctx.orgId, c.area, c.severity, c.message, c.link, dedupe);
      if (r.changes) fresh.push(`• ${c.message}`);
    }
    if (fresh.length) await sendEmail(u.email, `TaxPilot SA: ${fresh.length} item(s) need attention for ${org.name}`,
      `Hello ${u.full_name},\n\n${fresh.join('\n')}\n\nSign in to TaxPilot SA to review them.`).catch(() => undefined);
  }
}

export function listNotifications(userId: string, limit = 30) {
  return all<{ id: string; organisation_id: string | null; org_name: string | null; notification_type: string; severity: string; message: string; link: string | null; read_at: string | null; created_at: string }>(
    `SELECT n.*, o.name AS org_name FROM notifications n LEFT JOIN organisations o ON o.id=n.organisation_id WHERE n.user_id=? ORDER BY n.read_at IS NOT NULL, n.created_at DESC LIMIT ?`, userId, limit);
}
export function unreadCount(userId: string) {
  return get<{ n: number }>('SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND read_at IS NULL', userId)!.n;
}
export function markNotificationsRead(userId: string, id?: string) {
  if (id) run('UPDATE notifications SET read_at=? WHERE id=? AND user_id=?', new Date().toISOString(), id, userId);
  else run('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL', new Date().toISOString(), userId);
}
