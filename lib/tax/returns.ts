// Tax return preparation workflow:
// DRAFT → VALIDATION → AWAITING APPROVAL → APPROVED → READY FOR SUBMISSION → SUBMITTED → ACKNOWLEDGED (or REJECTED → correction → DRAFT)
// The deterministic engine calculates; people approve and submit. The AI can prepare drafts only.
import crypto from 'node:crypto';
import { all, get, run, tx, uuid, UserError, AccessDenied } from '../db.ts';
import { audit } from '../audit.ts';
import { ownedRow, requireAccess, type Ctx } from '../access.ts';
import { COMPANY_TYPES, PERSON_TYPES, RETURN_TYPES, TAXPAYER_ROLES, type ReturnStatus, type ReturnType } from '../constants.ts';
import { getOrganisation, type Organisation } from '../orgs.ts';
import { balances } from '../ledger.ts';
import { addDays, addMonths, endOfMonth, financialYear, isISODate, lastBusinessDayOfMonth, lastBusinessDayOnOrBefore } from '../dates.ts';
import { reviewedCertificates } from '../documents.ts';
import { listAssets, wearAndTear } from '../assets.ts';
import * as engine from './engine.ts';
import type { CompanyParams, IndividualParams, SbcParams, VatParams } from '../reference.ts';

export type TaxReturn = {
  id: string; organisation_id: string; tax_type: ReturnType; tax_year: number | null; tax_period: string; period_start: string; period_end: string;
  status: ReturnStatus; inputs: string; rule_version_id: string | null; validation: string | null; prepared_by: string | null;
  assigned_practitioner_id: string | null; created_at: string; updated_at: string;
};
export type RuleVersion = {
  id: string; tax_type: string; tax_year: number | null; rule_version: number; effective_from: string; effective_to: string | null; parameters: string;
  legislative_reference: string | null; source_url: string | null; verification_status: 'unverified' | 'verified' | 'superseded'; verified_by: string | null;
  verified_at: string | null; notes: string | null;
};
export type Validation = { errors: string[]; warnings: string[]; checked_at: string };

const EDITABLE: ReturnStatus[] = ['draft', 'validation'];
const now = () => new Date().toISOString();

// ---------------------------------------------------------------- rule versions
export function listRuleVersions() {
  return all<RuleVersion & { verified_by_name: string | null }>(
    'SELECT r.*, p.full_name AS verified_by_name FROM tax_rule_versions r LEFT JOIN profiles p ON p.id=r.verified_by ORDER BY r.tax_type, r.tax_year DESC, r.rule_version DESC');
}

/** The rule version for a tax type that is effective on a date (latest non-superseded version). */
export function ruleFor(taxType: string, opts: { taxYear?: number | null; date: string }): RuleVersion | undefined {
  return get<RuleVersion>(
    `SELECT * FROM tax_rule_versions WHERE tax_type=? AND verification_status!='superseded'
       AND (? IS NULL OR tax_year IS NULL OR tax_year=?) AND effective_from<=? AND (effective_to IS NULL OR effective_to>=?)
     ORDER BY (verification_status='verified') DESC, rule_version DESC LIMIT 1`,
    taxType, opts.taxYear ?? null, opts.taxYear ?? null, opts.date, opts.date);
}

function canManageRules(userId: string) {
  const p = get<{ admin: number; practitioner: number }>(
    `SELECT is_platform_admin AS admin,
            EXISTS (SELECT 1 FROM organisation_members WHERE user_id=? AND role='tax_practitioner' AND status='active') AS practitioner FROM profiles WHERE id=?`, userId, userId);
  return !!p && (p.admin === 1 || p.practitioner === 1);
}

export function verifyRuleVersion(userId: string, id: string, note: string) {
  if (!canManageRules(userId)) throw new AccessDenied('Only a tax practitioner or platform administrator can verify tax rules.');
  const r = get<RuleVersion>('SELECT * FROM tax_rule_versions WHERE id=?', id);
  if (!r) throw new UserError('Rule version not found.');
  if (r.verification_status === 'verified') throw new UserError('Already verified.');
  if (!note.trim()) throw new UserError('Say which source you checked the figures against.');
  run("UPDATE tax_rule_versions SET verification_status='verified', verified_by=?, verified_at=?, notes=? WHERE id=?", userId, now(), `${r.notes ?? ''}\nVerified: ${note.trim()}`.trim(), id);
  audit({ userId, action: 'tax_rule.verified', resourceType: 'tax_rule_version', resourceId: id, metadata: { tax_type: r.tax_type, tax_year: r.tax_year, version: r.rule_version, note } });
}

/** Create a new (unverified) version with changed parameters; the old version is superseded once the new one is verified. */
export function createRuleVersion(userId: string, baseId: string, parametersJson: string, input: { from: string; to: string | null; reference: string; url: string; note: string }) {
  if (!canManageRules(userId)) throw new AccessDenied('Only a tax practitioner or platform administrator can change tax rules.');
  const base = get<RuleVersion>('SELECT * FROM tax_rule_versions WHERE id=?', baseId);
  if (!base) throw new UserError('Rule version not found.');
  let params: unknown;
  try { params = JSON.parse(parametersJson); } catch { throw new UserError('The parameters are not valid JSON.'); }
  if (!isISODate(input.from) || (input.to && !isISODate(input.to))) throw new UserError('Enter valid effective dates.');
  const version = get<{ v: number }>('SELECT MAX(rule_version)+1 AS v FROM tax_rule_versions WHERE tax_type=? AND tax_year IS ?', base.tax_type, base.tax_year)!.v;
  const id = uuid();
  run(`INSERT INTO tax_rule_versions (id, tax_type, tax_year, rule_version, effective_from, effective_to, parameters, legislative_reference, source_url, notes, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`, id, base.tax_type, base.tax_year, version, input.from, input.to, JSON.stringify(params), input.reference || base.legislative_reference,
    input.url || base.source_url, input.note || null, userId);
  audit({ userId, action: 'tax_rule.version_created', resourceType: 'tax_rule_version', resourceId: id, metadata: { base: baseId, version } });
  return id;
}

export function supersedeOlder(userId: string, id: string) {
  if (!canManageRules(userId)) throw new AccessDenied('Not allowed.');
  const r = get<RuleVersion>('SELECT * FROM tax_rule_versions WHERE id=?', id);
  if (!r || r.verification_status !== 'verified') throw new UserError('Verify the new version first.');
  run("UPDATE tax_rule_versions SET verification_status='superseded' WHERE tax_type=? AND tax_year IS ? AND rule_version<? AND verification_status!='superseded'", r.tax_type, r.tax_year, r.rule_version);
  audit({ userId, action: 'tax_rule.superseded_older', resourceType: 'tax_rule_version', resourceId: id });
}

// ---------------------------------------------------------------- periods & deadlines
export function periodFor(org: Organisation, type: ReturnType, p: { taxYear?: number; month?: string; provisionalPeriod?: number; emp501?: 'interim' | 'annual' }) {
  switch (type) {
    case 'ITR12': {
      const y = p.taxYear!;
      return { taxYear: y, label: String(y), start: `${y - 1}-03-01`, end: endOfMonth(y, 2) };
    }
    case 'ITR14': {
      const fy = financialYear(p.taxYear!, org.financial_year_end_month);
      return { taxYear: p.taxYear!, label: String(p.taxYear), start: fy.start, end: fy.end };
    }
    case 'IRP6': {
      const fy = financialYear(p.taxYear!, PERSON_TYPES.includes(org.entity_type) ? 2 : org.financial_year_end_month);
      const n = p.provisionalPeriod ?? 1;
      if (![1, 2, 3].includes(n)) throw new UserError('Choose provisional period 1, 2 or 3.');
      return { taxYear: p.taxYear!, label: `${p.taxYear}-P${n}`, start: fy.start, end: fy.end, provisionalPeriod: n };
    }
    case 'VAT201': {
      if (!/^\d{4}-\d{2}$/.test(p.month ?? '')) throw new UserError('Choose the last month of the VAT period.');
      const [y, m] = p.month!.split('-').map(Number);
      const months = org.vat_period_months ?? 2;
      const start = addMonths(`${p.month}-01`, -(months - 1));
      return { taxYear: null, label: months === 1 ? p.month! : `${start.slice(0, 7)} to ${p.month}`, start, end: endOfMonth(y, m) };
    }
    case 'EMP201': {
      if (!/^\d{4}-\d{2}$/.test(p.month ?? '')) throw new UserError('Choose the month.');
      const [y, m] = p.month!.split('-').map(Number);
      return { taxYear: null, label: p.month!, start: `${p.month}-01`, end: endOfMonth(y, m) };
    }
    case 'EMP501': {
      const y = p.taxYear!;
      const interim = p.emp501 === 'interim';
      return { taxYear: y, label: `${y} ${interim ? 'interim' : 'annual'}`, start: `${y - 1}-03-01`, end: interim ? `${y - 1}-08-31` : endOfMonth(y, 2) };
    }
  }
}

/** Due date for a return. Public holidays are not modelled; check SARS's published dates near holidays. */
export function dueDate(r: Pick<TaxReturn, 'tax_type' | 'period_end' | 'tax_period' | 'tax_year' | 'period_start'>): { date: string | null; basis: string } {
  const [y, m] = r.period_end.split('-').map(Number);
  const next = m === 12 ? [y + 1, 1] : [y, m + 1];
  switch (r.tax_type) {
    case 'VAT201':
      return { date: lastBusinessDayOfMonth(next[0], next[1]), basis: 'eFiling: last business day of the month after the VAT period' };
    case 'EMP201':
      return { date: lastBusinessDayOnOrBefore(`${next[0]}-${String(next[1]).padStart(2, '0')}-07`), basis: '7th of the following month (earlier if it falls on a weekend)' };
    case 'EMP501':
      return r.tax_period.includes('interim')
        ? { date: `${(r.tax_year ?? y) - 1}-10-31`, basis: 'Interim reconciliation: 31 October' }
        : { date: `${r.tax_year ?? y}-05-31`, basis: 'Annual reconciliation: 31 May after the tax year' };
    case 'IRP6': {
      const n = Number(r.tax_period.split('-P')[1]);
      if (n === 1) {
        const d = addMonths(r.period_start, 5);
        const [yy, mm] = d.split('-').map(Number);
        return { date: lastBusinessDayOfMonth(yy, mm), basis: 'First period: last business day of the 6th month of the year' };
      }
      if (n === 2) return { date: lastBusinessDayOnOrBefore(r.period_end), basis: 'Second period: last business day of the year of assessment' };
      const d = addMonths(addDays(r.period_end, 1), m === 2 ? 6 : 5);
      const [yy, mm] = d.split('-').map(Number);
      return { date: lastBusinessDayOfMonth(yy, mm), basis: 'Voluntary third period: 7 months after a February year-end (6 months otherwise)' };
    }
    case 'ITR14': {
      const d = addMonths(r.period_end, 12);
      return { date: lastBusinessDayOnOrBefore(d), basis: 'Within 12 months after the financial year-end' };
    }
    case 'ITR12': {
      const rule = ruleFor('INDIVIDUAL', { taxYear: r.tax_year, date: r.period_end });
      const dl = rule ? (JSON.parse(rule.parameters) as IndividualParams).filing_deadline?.non_provisional : null;
      return { date: dl ?? null, basis: dl ? 'SARS filing season deadline (from the tax rule version)' : 'Filing season dates are announced by SARS each year – add them to the tax rule version' };
    }
  }
}

// ---------------------------------------------------------------- create / read
export function createReturn(ctx: Ctx, input: { type: string; taxYear?: number; month?: string; provisionalPeriod?: number; emp501?: 'interim' | 'annual' }) {
  requireAccess(ctx, 'prepare_tax');
  const type = input.type as ReturnType;
  if (!(type in RETURN_TYPES)) throw new UserError('Choose a return type.');
  const org = getOrganisation(ctx.orgId);
  if (org.is_practice) throw new UserError('Prepare returns inside the client\'s workspace, not the practice workspace.');
  if (type === 'ITR12' && !PERSON_TYPES.includes(org.entity_type)) throw new UserError('ITR12 is for individuals and sole proprietors.');
  if (type === 'ITR14' && !COMPANY_TYPES.includes(org.entity_type)) throw new UserError('ITR14 is for companies and close corporations.');
  if (['ITR12', 'ITR14', 'IRP6', 'EMP501'].includes(type) && !(input.taxYear && input.taxYear >= 2000 && input.taxYear <= 2100)) throw new UserError('Enter the year of assessment.');
  const p = periodFor(org, type, input);
  const existing = get<{ id: string }>("SELECT id FROM tax_returns WHERE organisation_id=? AND tax_type=? AND tax_period=? AND status NOT IN ('rejected')", ctx.orgId, type, p.label);
  if (existing) throw new UserError(`A ${type} return for ${p.label} already exists.`);
  const id = uuid();
  tx(() => {
    run(`INSERT INTO tax_returns (id, organisation_id, tax_type, tax_year, tax_period, period_start, period_end, prepared_by, inputs) VALUES (?,?,?,?,?,?,?,?,?)`,
      id, ctx.orgId, type, p.taxYear, p.label, p.start, p.end, ctx.userId, JSON.stringify({ provisional_period: (p as { provisionalPeriod?: number }).provisionalPeriod ?? null }));
    const due = dueDate({ tax_type: type, period_end: p.end, tax_period: p.label, tax_year: p.taxYear, period_start: p.start });
    run(`INSERT INTO tax_deadlines (id, organisation_id, tax_type, tax_period, due_date, basis) VALUES (?,?,?,?,?,?)
         ON CONFLICT(organisation_id, tax_type, tax_period) DO NOTHING`, uuid(), ctx.orgId, type, p.label, due.date, due.basis);
    audit({ orgId: ctx.orgId, userId: ctx.userId, actor: ctx.agent ? 'agent' : 'user', action: 'tax_return.created', resourceType: 'tax_return', resourceId: id, metadata: { type, period: p.label } });
  });
  refreshInputs(ctx, id);
  return id;
}

export function getReturn(ctx: Ctx, id: string) {
  requireAccess(ctx, 'view');
  return ownedRow<TaxReturn>('tax_returns', id, ctx.orgId, 'Tax return');
}

export function listReturns(ctx: Ctx, f: { type?: string; status?: string } = {}) {
  requireAccess(ctx, 'view');
  return all<TaxReturn & { prepared_by_name: string | null; result: string | null; due_date: string | null }>(
    `SELECT r.*, p.full_name AS prepared_by_name,
            (SELECT results FROM tax_calculations c WHERE c.tax_return_id=r.id ORDER BY c.created_at DESC LIMIT 1) AS result,
            (SELECT due_date FROM tax_deadlines d WHERE d.organisation_id=r.organisation_id AND d.tax_type=r.tax_type AND d.tax_period=r.tax_period) AS due_date
       FROM tax_returns r LEFT JOIN profiles p ON p.id=r.prepared_by
      WHERE r.organisation_id=? ${f.type ? 'AND r.tax_type=?' : ''} ${f.status ? 'AND r.status=?' : ''} ORDER BY r.period_end DESC, r.created_at DESC`,
    ...[ctx.orgId, f.type, f.status].filter((x): x is string => !!x));
}

export function returnDetail(ctx: Ctx, id: string) {
  const r = getReturn(ctx, id);
  const calc = get<{ id: string; inputs: string; results: string; rule_version_id: string; engine_version: string; created_at: string }>(
    'SELECT * FROM tax_calculations WHERE tax_return_id=? ORDER BY created_at DESC LIMIT 1', id);
  const items = all<{ field_code: string; label: string; amount: number; source_reference: string | null }>('SELECT * FROM tax_return_items WHERE tax_return_id=? ORDER BY sort_order', id);
  const approvals = all<{ id: string; decision: string; comments: string | null; declaration: string | null; approved_at: string; approver: string; approver_role: string; resource_hash: string | null }>(
    `SELECT a.*, p.full_name AS approver FROM approval_records a JOIN profiles p ON p.id=a.approver_id WHERE a.resource_type='tax_return' AND a.resource_id=? ORDER BY a.approved_at`, id);
  const submissions = all<{ id: string; submission_method: string; submission_reference: string | null; submission_status: string; response: string | null; submitted_at: string; submitted_by_name: string }>(
    `SELECT s.*, p.full_name AS submitted_by_name FROM sars_submissions s JOIN profiles p ON p.id=s.submitted_by WHERE s.tax_return_id=? ORDER BY s.submitted_at`, id);
  const assessments = all<{ id: string; assessment_reference: string | null; assessed_amount: number; assessment_date: string; status: string }>('SELECT * FROM tax_assessments WHERE tax_return_id=? ORDER BY assessment_date', id);
  const payments = all<{ id: string; payment_date: string; amount: number; reference: string | null }>('SELECT * FROM tax_payments WHERE tax_return_id=? ORDER BY payment_date', id);
  const rule = r.rule_version_id ? get<RuleVersion>('SELECT * FROM tax_rule_versions WHERE id=?', r.rule_version_id) : undefined;
  const deadline = get<{ due_date: string | null; basis: string | null }>('SELECT due_date, basis FROM tax_deadlines WHERE organisation_id=? AND tax_type=? AND tax_period=?', ctx.orgId, r.tax_type, r.tax_period);
  return {
    ret: r, inputs: JSON.parse(r.inputs) as Record<string, unknown>, validation: r.validation ? (JSON.parse(r.validation) as Validation) : null,
    calc: calc ? { ...calc, results: JSON.parse(calc.results) as engine.Computation & { sources?: Record<string, string> } } : null,
    items, approvals, submissions, assessments, payments, rule, deadline,
  };
}

// ---------------------------------------------------------------- inputs from records
type Sources = Record<string, string>;

function postedTotals(orgId: string, from: string, to: string) {
  return balances(orgId, { from, to });
}

/** Gather inputs from the ledger, documents and payments. Keeps any values the user has confirmed manually. */
export function gatherInputs(ctx: Ctx, r: TaxReturn): { inputs: Record<string, unknown>; sources: Sources; notes: string[] } {
  const org = getOrganisation(ctx.orgId);
  const prev = JSON.parse(r.inputs) as Record<string, unknown>;
  const b = postedTotals(ctx.orgId, r.period_start, r.period_end);
  const sources: Sources = {};
  const notes: string[] = [];
  const bySub = (sub: string) => b.filter((x) => x.subtype === sub);
  const incomeOf = (rows: typeof b) => rows.reduce((s, x) => s - x.balance, 0);
  const expenseOf = (rows: typeof b) => rows.reduce((s, x) => s + x.balance, 0);
  const range = `${r.period_start} to ${r.period_end}`;
  const paid = (type: string) => get<{ s: number }>(
    'SELECT COALESCE(SUM(amount),0) AS s FROM tax_payments WHERE organisation_id=? AND tax_type=? AND payment_date BETWEEN ? AND ?', ctx.orgId, type, r.period_start, addMonths(r.period_end, 7))!.s;

  switch (r.tax_type) {
    case 'ITR12': {
      const certs = reviewedCertificates(ctx.orgId, r.tax_year!);
      const sumCodes = (pred: (code: string) => boolean, types?: string[]) => certs.filter((c) => !types || types.includes(c.document_type))
        .flatMap((c) => c.data.amounts).filter((a) => pred(a.code ?? '')).reduce((s, a) => s + a.amount, 0);
      const employment = sumCodes((c) => /^3[678]\d\d$/.test(c) && !['3701', '3702', '3703', '3704'].includes(c), ['irp5']);
      const paye = sumCodes((c) => c === '4102', ['irp5']);
      const retirement = sumCodes((c) => ['4001', '4003', '4006'].includes(c), ['irp5']) + sumCodes(() => true, ['retirement_annuity_certificate']);
      const medical = sumCodes(() => true, ['medical_aid_certificate']) || sumCodes((c) => c === '4005', ['irp5']);
      const donations = sumCodes(() => true, ['donation_certificate']);
      const interestCert = sumCodes((c) => c === '4201' || c === '', ['investment_certificate']);
      const isSole = org.entity_type === 'sole_proprietor';
      const profit = incomeOf(b.filter((x) => x.account_type === 'income' && !['interest', 'rental'].includes(x.subtype ?? '')))
        - expenseOf(b.filter((x) => x.account_type === 'expense' && x.tax_treatment !== 'non_deductible'));
      const interestLedger = incomeOf(bySub('interest'));
      const rental = incomeOf(bySub('rental'));
      const inputs = {
        age: prev.age ?? 0,
        has_disability: prev.has_disability ?? false,
        employment_income: employment, paye_withheld: paye, retirement_contributions: retirement,
        medical_scheme_fees: medical, medical_beneficiaries: prev.medical_beneficiaries ?? (medical ? 1 : 0), medical_months: prev.medical_months ?? (medical ? 12 : 0),
        out_of_pocket_medical: prev.out_of_pocket_medical ?? 0, donations_18a: donations,
        interest_income: interestCert || interestLedger, rental_income_net: rental, business_income_net: isSole ? profit : 0,
        other_income: prev.other_income ?? 0, taxable_capital_gain: prev.taxable_capital_gain ?? 0,
        provisional_paid: paid('IRP6'),
      };
      const certList = certs.map((c) => c.original_name).join(', ') || 'none reviewed yet';
      Object.assign(sources, {
        employment_income: `IRP5 source codes 36xx–38xx (excl. travel 3701–3704) on reviewed certificates: ${certList}`,
        paye_withheld: 'IRP5 code 4102', retirement_contributions: 'IRP5 codes 4001/4003/4006 + RA certificates',
        medical_scheme_fees: 'Medical aid tax certificate (or IRP5 4005)', donations_18a: 'Section 18A certificates',
        interest_income: interestCert ? 'IT3(b) certificates' : `Ledger interest accounts ${range}`, rental_income_net: `Ledger rental income accounts ${range}`,
        business_income_net: isSole ? `Ledger income − deductible expenses ${range}` : 'Not a sole proprietor', provisional_paid: 'IRP6 payments recorded in TaxPilot',
      });
      if (!certs.length) notes.push('No reviewed tax certificates for this year. Upload and review IRP5, medical aid and RA certificates in Documents.');
      if (b.some((x) => x.account_type === 'expense' && x.tax_treatment === 'review' && x.balance)) notes.push('Some expenses are on accounts marked "review" for tax deductibility; they are included – confirm they were incurred in producing income.');
      return { inputs: { ...inputs, ...pickConfirmed(prev) }, sources, notes };
    }
    case 'ITR14': {
      const income = incomeOf(b.filter((x) => x.account_type === 'income'));
      const expenses = expenseOf(b.filter((x) => x.account_type === 'expense' && x.subtype !== 'income_tax_expense'));
      const nonDed = expenseOf(b.filter((x) => x.account_type === 'expense' && x.tax_treatment === 'non_deductible' && !['depreciation', 'income_tax_expense'].includes(x.subtype ?? '')));
      const dep = expenseOf(bySub('depreciation'));
      const allowances = listAssets(ctx).reduce((s, a) => s + wearAndTear(a, r.period_start, r.period_end), 0);
      const review = b.filter((x) => x.account_type === 'expense' && x.tax_treatment === 'review' && x.balance);
      const capital = b.filter((x) => x.account_type === 'expense' && x.tax_treatment === 'capital' && x.balance);
      if (review.length) notes.push(`Confirm tax deductibility of: ${review.map((x) => `${x.account_code} ${x.account_name} (R ${(x.balance / 100).toFixed(2)})`).join('; ')}. Add any non-deductible portion as an adjustment.`);
      if (capital.length) notes.push(`Expenses on capital accounts should be capitalised, not deducted: ${capital.map((x) => x.account_name).join(', ')}.`);
      const prevLoss = get<{ results: string }>(
        `SELECT c.results FROM tax_returns t JOIN tax_calculations c ON c.tax_return_id=t.id WHERE t.organisation_id=? AND t.tax_type='ITR14' AND t.tax_year=? AND t.status IN ('submitted','acknowledged')
          ORDER BY c.created_at DESC LIMIT 1`, ctx.orgId, (r.tax_year ?? 0) - 1);
      const lossBf = prevLoss ? (JSON.parse(prevLoss.results).fields as { code: string; amount: number }[]).find((f) => f.code === 'assessed_loss_cf')?.amount ?? 0 : (prev.assessed_loss_brought_forward as number) ?? 0;
      Object.assign(sources, {
        accounting_profit: `Posted income − expenses (before income tax) ${range}`, non_deductible_expenses: 'Expense accounts marked non-deductible',
        accounting_depreciation: 'Depreciation expense account', capital_allowances: 'Wear-and-tear per fixed asset register',
        assessed_loss_brought_forward: prevLoss ? 'Prior year ITR14 in TaxPilot' : 'Entered by user', provisional_paid: 'IRP6 payments recorded in TaxPilot',
      });
      return {
        inputs: { accounting_profit: income - expenses, non_deductible_expenses: nonDed, accounting_depreciation: dep, capital_allowances: allowances,
          other_adjustments: prev.other_adjustments ?? [], assessed_loss_brought_forward: lossBf, is_sbc: prev.is_sbc ?? false, provisional_paid: paid('IRP6'), ...pickConfirmed(prev) },
        sources, notes,
      };
    }
    case 'VAT201': {
      const lines = all<{ tax_code: string; subtype: string | null; account_type: string; debit: number; credit: number; n: number }>(
        `SELECT l.tax_code, a.subtype, a.account_type, SUM(l.debit) AS debit, SUM(l.credit) AS credit, COUNT(DISTINCT e.id) AS n
           FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id JOIN chart_of_accounts a ON a.id=l.account_id
          WHERE e.organisation_id=? AND e.status IN ('posted','reversed') AND e.entry_date BETWEEN ? AND ? AND l.tax_code IS NOT NULL AND l.tax_code!='NA'
          GROUP BY l.tax_code, (a.subtype IN ('vat_input','vat_output'))`, ctx.orgId, r.period_start, r.period_end);
      const by: engine.VatInputs['by_code'] = {};
      for (const l of lines) {
        const code = l.tax_code as keyof engine.VatInputs['by_code'];
        const isOutput = ['S', 'Z', 'ZE', 'E'].includes(code);
        const amt = isOutput ? l.credit - l.debit : l.debit - l.credit;
        const bucket = (by[code] ??= { net: 0, vat: 0, count: 0 });
        if (l.subtype === 'vat_input' || l.subtype === 'vat_output') bucket.vat += amt;
        else { bucket.net += amt; bucket.count += l.n; }
      }
      // Input VAT needs a valid tax invoice (s 16(2)). Exclude VAT with no supporting document or flagged invalid.
      const unsupported = all<{ entry_number: number; description: string; vat: number }>(
        `SELECT e.entry_number, e.description, SUM(l.debit-l.credit) AS vat
           FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id JOIN chart_of_accounts a ON a.id=l.account_id AND a.subtype='vat_input'
          WHERE e.organisation_id=? AND e.status IN ('posted','reversed') AND e.entry_date BETWEEN ? AND ? AND e.reverses_entry_id IS NULL AND e.reversed_by_entry_id IS NULL AND (
            EXISTS (SELECT 1 FROM invoices i WHERE i.journal_entry_id=e.id AND i.is_valid_tax_invoice=0)
            OR EXISTS (SELECT 1 FROM expenses x WHERE x.journal_entry_id=e.id AND x.document_id IS NULL)
            OR (e.source IN ('bank','manual','agent') AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.journal_entry_id=e.id)))
          GROUP BY e.id HAVING vat > 0`, ctx.orgId, r.period_start, r.period_end);
      const invalid = unsupported.reduce((s, u) => s + u.vat, 0);
      if (unsupported.length) notes.push(`Input VAT excluded until tax invoices are uploaded: ${unsupported.slice(0, 10).map((u) => `#${u.entry_number} ${u.description} (R ${(u.vat / 100).toFixed(2)})`).join('; ')}${unsupported.length > 10 ? ` and ${unsupported.length - 10} more` : ''}.`);
      const posted = { output: -b.filter((x) => x.subtype === 'vat_output').reduce((s, x) => s + x.balance, 0), input: b.filter((x) => x.subtype === 'vat_input').reduce((s, x) => s + x.balance, 0) };
      const coded = { output: (by.S?.vat ?? 0), input: (by.IS?.vat ?? 0) + (by.IC?.vat ?? 0) };
      if (posted.output !== coded.output || posted.input !== coded.input)
        notes.push(`VAT control accounts (output ${(posted.output / 100).toFixed(2)}, input ${(posted.input / 100).toFixed(2)}) don't agree with VAT-coded lines (output ${(coded.output / 100).toFixed(2)}, input ${(coded.input / 100).toFixed(2)}). Check entries posted to VAT accounts without a VAT code.`);
      Object.assign(sources, { by_code: `Posted journal lines with VAT codes ${range}`, invalid_input_vat: 'Input VAT on entries without a valid tax invoice', output_adjustments: 'Entered by user', input_adjustments: 'Entered by user' });
      return { inputs: { by_code: by, output_adjustments: prev.output_adjustments ?? 0, input_adjustments: prev.input_adjustments ?? 0, invalid_input_vat: invalid, ...pickConfirmed(prev) }, sources, notes };
    }
    case 'EMP201': {
      const credits = (sub: string) => bySub(sub).reduce((s, x) => s + x.credit, 0);
      Object.assign(sources, { paye: `Credits to PAYE payable ${range}`, uif: 'Credits to UIF payable', sdl: 'Credits to SDL payable', gross_remuneration: 'Salaries and wages expense', eti: 'Entered by user' });
      return { inputs: { paye: credits('paye'), uif: credits('uif'), sdl: credits('sdl'), eti: prev.eti ?? 0, gross_remuneration: expenseOf(bySub('salaries')), sdl_registered: prev.sdl_registered ?? true, ...pickConfirmed(prev) }, sources, notes };
    }
    case 'EMP501': {
      const declared = { paye: 0, uif: 0, sdl: 0, eti: 0 };
      for (const e of all<{ inputs: string }>("SELECT inputs FROM tax_returns WHERE organisation_id=? AND tax_type='EMP201' AND period_start>=? AND period_end<=? AND status IN ('submitted','acknowledged','approved','ready_for_submission')", ctx.orgId, r.period_start, r.period_end)) {
        const x = JSON.parse(e.inputs);
        for (const k of ['paye', 'uif', 'sdl', 'eti'] as const) declared[k] += Number(x[k] ?? 0);
      }
      const credits = (sub: string) => bySub(sub).reduce((s, x) => s + x.credit, 0);
      Object.assign(sources, { declared: 'Approved/submitted EMP201 returns in the period', ledger: 'Payroll liability accounts', payments: 'EMP201 payments recorded', certificates_paye: 'Entered by user from the payroll system' });
      return { inputs: { declared, ledger: { paye: credits('paye'), uif: credits('uif'), sdl: credits('sdl') }, certificates_paye: prev.certificates_paye ?? 0, payments: paid('EMP201'), ...pickConfirmed(prev) }, sources, notes };
    }
    case 'IRP6': {
      const isPerson = PERSON_TYPES.includes(org.entity_type);
      const ytd = incomeOf(b.filter((x) => x.account_type === 'income')) - expenseOf(b.filter((x) => x.account_type === 'expense' && x.subtype !== 'income_tax_expense'));
      const elapsed = Math.max(1, Math.min(12, Math.round((Math.min(Date.now(), Date.parse(r.period_end)) - Date.parse(r.period_start)) / (30.44 * 86400_000))));
      const annualised = Math.round((ytd * 12) / elapsed);
      Object.assign(sources, { estimated_taxable_income: `Suggested: year-to-date ledger profit annualised (${elapsed} months). Replace with your own estimate.`, previous_payments: 'IRP6 payments recorded for this year' });
      notes.push('The estimate of taxable income is yours to make; the suggestion is only a starting point.');
      const prevPayments = get<{ s: number }>("SELECT COALESCE(SUM(amount),0) AS s FROM tax_payments WHERE organisation_id=? AND tax_type='IRP6' AND tax_return_id IS NOT ? AND payment_date BETWEEN ? AND ?",
        ctx.orgId, r.id, r.period_start, addMonths(r.period_end, 7))!.s;
      return {
        inputs: { taxpayer: isPerson ? 'individual' : 'company', period: Number((JSON.parse(r.inputs) as { provisional_period?: number }).provisional_period ?? r.tax_period.split('-P')[1]),
          estimated_taxable_income: annualised, age: prev.age ?? 0, medical_credits: prev.medical_credits ?? 0, paye_for_period: prev.paye_for_period ?? 0,
          previous_payments: prevPayments, is_sbc: prev.is_sbc ?? false, basic_amount: prev.basic_amount ?? null, ...pickConfirmed(prev) },
        sources, notes,
      };
    }
  }
}

/** Values the user typed in override gathered values. Stored under "overrides". */
function pickConfirmed(prev: Record<string, unknown>) {
  return (prev.overrides as Record<string, unknown>) ?? {};
}

export function refreshInputs(ctx: Ctx, id: string) {
  requireAccess(ctx, 'prepare_tax');
  const r = getReturn(ctx, id);
  if (!EDITABLE.includes(r.status)) throw new UserError('This return is locked. Start a correction to change it.');
  const { inputs, sources, notes } = gatherInputs(ctx, r);
  const prev = JSON.parse(r.inputs);
  const merged = { ...inputs, overrides: prev.overrides ?? {}, provisional_period: prev.provisional_period ?? null, confirmed: false, _sources: sources, _notes: notes };
  run("UPDATE tax_returns SET inputs=?, status='draft', updated_at=? WHERE id=?", JSON.stringify(merged), now(), id);
  calculate(ctx, id);
}

/** Save user-entered values (they override values gathered from records). */
export function saveOverrides(ctx: Ctx, id: string, overrides: Record<string, unknown>, confirmed: boolean) {
  requireAccess(ctx, 'prepare_tax');
  const r = getReturn(ctx, id);
  if (!EDITABLE.includes(r.status)) throw new UserError('This return is locked. Start a correction to change it.');
  const prev = JSON.parse(r.inputs);
  const merged = { ...prev, ...overrides, overrides: { ...(prev.overrides ?? {}), ...overrides }, confirmed };
  run("UPDATE tax_returns SET inputs=?, status='draft', updated_at=? WHERE id=?", JSON.stringify(merged), now(), id);
  audit({ orgId: ctx.orgId, userId: ctx.userId, actor: ctx.agent ? 'agent' : 'user', action: 'tax_return.inputs_saved', resourceType: 'tax_return', resourceId: id, metadata: { fields: Object.keys(overrides), confirmed } });
  calculate(ctx, id);
}

// ---------------------------------------------------------------- calculation & validation
function params<T>(rule: RuleVersion | undefined): T | null {
  return rule ? (JSON.parse(rule.parameters) as T) : null;
}

export function calculate(ctx: Ctx, id: string) {
  requireAccess(ctx, 'prepare_tax');
  const r = getReturn(ctx, id);
  const inputs = JSON.parse(r.inputs) as Record<string, unknown>;
  const num = (k: string) => Number(inputs[k] ?? 0) || 0;
  let rule: RuleVersion | undefined;
  let comp: engine.Computation;
  switch (r.tax_type) {
    case 'ITR12':
      rule = ruleFor('INDIVIDUAL', { taxYear: r.tax_year, date: r.period_end });
      if (!rule) throw new UserError(`No individual tax rules are configured for ${r.tax_year}.`);
      comp = engine.itr12(params<IndividualParams>(rule)!, {
        age: num('age'), has_disability: !!inputs.has_disability, employment_income: num('employment_income'), other_income: num('other_income'),
        interest_income: num('interest_income'), rental_income_net: num('rental_income_net'), business_income_net: num('business_income_net'),
        taxable_capital_gain: num('taxable_capital_gain'), retirement_contributions: num('retirement_contributions'), medical_scheme_fees: num('medical_scheme_fees'),
        medical_beneficiaries: num('medical_beneficiaries'), medical_months: num('medical_months'), out_of_pocket_medical: num('out_of_pocket_medical'),
        donations_18a: num('donations_18a'), paye_withheld: num('paye_withheld'), provisional_paid: num('provisional_paid'),
      });
      break;
    case 'ITR14': {
      rule = ruleFor('COMPANY', { date: r.period_end });
      const sbc = ruleFor('SBC', { date: r.period_end });
      if (!rule) throw new UserError('No company tax rules are configured for this year.');
      if (inputs.is_sbc && !sbc) throw new UserError('No small business corporation table is configured for this year.');
      comp = engine.itr14(params<CompanyParams>(rule)!, params<SbcParams>(sbc), {
        accounting_profit: num('accounting_profit'), non_deductible_expenses: num('non_deductible_expenses'), accounting_depreciation: num('accounting_depreciation'),
        capital_allowances: num('capital_allowances'), other_adjustments: (inputs.other_adjustments as { description: string; amount: number }[]) ?? [],
        assessed_loss_brought_forward: num('assessed_loss_brought_forward'), is_sbc: !!inputs.is_sbc, provisional_paid: num('provisional_paid'),
      });
      if (inputs.is_sbc && sbc) rule = sbc;
      break;
    }
    case 'VAT201':
      rule = ruleFor('VAT', { date: r.period_end });
      if (!rule) throw new UserError('No VAT rules are configured for this period.');
      comp = engine.vat201(params<VatParams>(rule)!, {
        by_code: (inputs.by_code as engine.VatInputs['by_code']) ?? {}, output_adjustments: num('output_adjustments'), input_adjustments: num('input_adjustments'), invalid_input_vat: num('invalid_input_vat'),
      });
      break;
    case 'IRP6': {
      const person = inputs.taxpayer === 'individual';
      rule = person ? ruleFor('INDIVIDUAL', { taxYear: r.tax_year, date: r.period_end }) : ruleFor('COMPANY', { date: r.period_end });
      if (!rule) throw new UserError('No tax rules are configured for this year.');
      const sbc = ruleFor('SBC', { date: r.period_end });
      comp = engine.irp6(person ? params<IndividualParams>(rule) : null, person ? null : params<CompanyParams>(rule), params<SbcParams>(sbc), {
        taxpayer: person ? 'individual' : 'company', period: (num('period') || 1) as 1 | 2 | 3, estimated_taxable_income: num('estimated_taxable_income'), age: num('age'),
        medical_credits: num('medical_credits'), paye_for_period: num('paye_for_period'), previous_payments: num('previous_payments'), is_sbc: !!inputs.is_sbc,
        basic_amount: inputs.basic_amount == null ? null : num('basic_amount'),
      });
      break;
    }
    case 'EMP201':
      rule = ruleFor('PAYE', { date: r.period_end });
      comp = engine.emp201({ paye: num('paye'), uif: num('uif'), sdl: num('sdl'), eti: num('eti'), gross_remuneration: num('gross_remuneration'), sdl_registered: !!inputs.sdl_registered });
      break;
    case 'EMP501':
      rule = ruleFor('PAYE', { date: r.period_end });
      comp = engine.emp501({
        declared: (inputs.declared as engine.Emp501Inputs['declared']) ?? { paye: 0, uif: 0, sdl: 0, eti: 0 },
        ledger: (inputs.ledger as engine.Emp501Inputs['ledger']) ?? { paye: 0, uif: 0, sdl: 0 }, certificates_paye: num('certificates_paye'), payments: num('payments'),
      });
      break;
  }
  const sources = (inputs._sources as Sources) ?? {};
  const results = { ...comp, sources, rule: rule ? { id: rule.id, tax_type: rule.tax_type, tax_year: rule.tax_year, version: rule.rule_version, status: rule.verification_status, reference: rule.legislative_reference } : null };
  tx(() => {
    const calcId = uuid();
    const cleanInputs = Object.fromEntries(Object.entries(inputs).filter(([k]) => !k.startsWith('_')));
    run('INSERT INTO tax_calculations (id, tax_return_id, calculation_type, rule_version_id, engine_version, inputs, results, created_by) VALUES (?,?,?,?,?,?,?,?)',
      calcId, id, r.tax_type, rule?.id ?? null, engine.ENGINE_VERSION, JSON.stringify(cleanInputs), JSON.stringify(results), ctx.userId);
    run('DELETE FROM tax_return_items WHERE tax_return_id=?', id);
    comp.fields.forEach((f, i) => run('INSERT INTO tax_return_items (id, tax_return_id, field_code, label, amount, source_reference, sort_order) VALUES (?,?,?,?,?,?,?)',
      uuid(), id, f.code, f.label, f.amount, sources[f.code] ?? null, i));
    run('UPDATE tax_returns SET rule_version_id=?, updated_at=? WHERE id=?', rule?.id ?? null, now(), id);
  });
  return results;
}

function latestCalc(id: string) {
  return get<{ id: string; inputs: string; results: string; rule_version_id: string | null }>('SELECT * FROM tax_calculations WHERE tax_return_id=? ORDER BY created_at DESC LIMIT 1', id);
}
function calcHash(id: string) {
  const c = latestCalc(id);
  return c ? crypto.createHash('sha256').update(c.inputs + '|' + c.results).digest('hex') : null;
}

export function validate(ctx: Ctx, id: string): Validation {
  requireAccess(ctx, 'prepare_tax');
  const r = getReturn(ctx, id);
  const org = getOrganisation(ctx.orgId);
  const inputs = JSON.parse(r.inputs) as Record<string, unknown>;
  const errors: string[] = [];
  const warnings: string[] = [...((inputs._notes as string[]) ?? [])];
  const calc = latestCalc(id);
  if (!calc) errors.push('The return has not been calculated.');
  const results = calc ? (JSON.parse(calc.results) as engine.Computation) : null;
  if (results) warnings.push(...results.warnings);

  const ref = { VAT201: ['vat_number', 'VAT number'], EMP201: ['paye_reference', 'PAYE reference'], EMP501: ['paye_reference', 'PAYE reference'] }[r.tax_type as 'VAT201'] ?? ['tax_reference', 'income tax reference number'];
  if (!org[ref[0] as keyof Organisation]) errors.push(`Add the ${ref[1]} in Settings before this return can be approved.`);
  const rule = r.rule_version_id ? get<RuleVersion>('SELECT * FROM tax_rule_versions WHERE id=?', r.rule_version_id) : undefined;
  if (!rule && !['EMP201', 'EMP501'].includes(r.tax_type)) errors.push('No tax rule version applies to this period.');
  if (rule && rule.verification_status !== 'verified')
    errors.push(`Tax rule version ${rule.tax_type} ${rule.tax_year ?? ''} v${rule.rule_version} has not been verified against the SARS source. A tax practitioner must verify it (Tax → Tax rules).`);
  if (!inputs.confirmed) errors.push('Confirm that the inputs are complete and correct (tick the confirmation and save).');
  if (r.tax_type === 'ITR12' && !(Number(inputs.age) > 0)) errors.push('Enter the taxpayer\'s age on the last day of the year of assessment.');
  if (r.tax_type === 'IRP6' && !(Number(inputs.estimated_taxable_income) >= 0)) errors.push('Enter the estimated taxable income.');

  const drafts = get<{ n: number }>("SELECT COUNT(*) AS n FROM journal_entries WHERE organisation_id=? AND status='draft' AND entry_date BETWEEN ? AND ?", ctx.orgId, r.period_start, r.period_end)!.n;
  if (drafts && ['VAT201', 'ITR14', 'EMP201', 'EMP501'].includes(r.tax_type)) errors.push(`${drafts} draft journal entr${drafts === 1 ? 'y is' : 'ies are'} dated in this period. Post or discard them so the return reflects complete records.`);
  else if (drafts) warnings.push(`${drafts} draft journal entries are dated in this period.`);
  const unrec = get<{ n: number }>("SELECT COUNT(*) AS n FROM bank_transactions WHERE organisation_id=? AND status='unmatched' AND transaction_date BETWEEN ? AND ?", ctx.orgId, r.period_start, r.period_end)!.n;
  if (unrec) warnings.push(`${unrec} bank transactions in this period are not reconciled.`);
  const docs = get<{ n: number }>("SELECT COUNT(*) AS n FROM documents WHERE organisation_id=? AND processing_status IN ('uploaded','needs_review','failed')", ctx.orgId)!.n;
  if (docs) warnings.push(`${docs} uploaded documents still need review.`);

  const v = { errors, warnings: [...new Set(warnings)], checked_at: now() };
  run('UPDATE tax_returns SET validation=?, status=?, updated_at=? WHERE id=?', JSON.stringify(v), r.status === 'draft' ? 'validation' : r.status, now(), id);
  audit({ orgId: ctx.orgId, userId: ctx.userId, actor: ctx.agent ? 'agent' : 'user', action: 'tax_return.validated', resourceType: 'tax_return', resourceId: id, metadata: { errors: errors.length, warnings: v.warnings.length } });
  return v;
}

// ---------------------------------------------------------------- workflow transitions
function transition(ctx: Ctx, id: string, from: ReturnStatus[], to: ReturnStatus, action: string, metadata: Record<string, unknown> = {}) {
  const r = getReturn(ctx, id);
  if (!from.includes(r.status)) throw new UserError(`This action is not available while the return is "${r.status.replace(/_/g, ' ')}".`);
  run('UPDATE tax_returns SET status=?, updated_at=? WHERE id=? AND status=?', to, now(), id, r.status);
  audit({ orgId: ctx.orgId, userId: ctx.userId, actor: ctx.agent ? 'agent' : 'user', action, resourceType: 'tax_return', resourceId: id, metadata: { from: r.status, to, ...metadata } });
}

export function sendForApproval(ctx: Ctx, id: string, practitionerId?: string | null) {
  requireAccess(ctx, 'prepare_tax');
  const r = getReturn(ctx, id);
  if (!['draft', 'validation'].includes(r.status)) throw new UserError('Only draft returns can be sent for approval.');
  calculate(ctx, id);
  const v = validate(ctx, id);
  if (v.errors.length) throw new UserError(`Fix these before sending for approval: ${v.errors.join(' ')}`);
  tx(() => {
    if (practitionerId) run('UPDATE tax_returns SET assigned_practitioner_id=? WHERE id=?', practitionerId, id);
    // Whoever sends the return for approval vouches for its preparation, so they become the preparer of record.
    run('UPDATE tax_returns SET prepared_by=? WHERE id=?', ctx.userId, id);
    transition(ctx, id, ['validation'], 'awaiting_approval', 'tax_return.sent_for_approval');
  });
}

export const DECLARATION = 'I declare that the information in this return is true and correct, that I have reviewed the calculation and supporting records, and that I am authorised to approve it for submission to SARS.';

export function approveReturn(ctx: Ctx, id: string, input: { decision: 'approved' | 'rejected'; comments: string; declarationAccepted: boolean; stepUpVerified: boolean }) {
  const access = requireAccess(ctx, 'approve_tax');
  const r = getReturn(ctx, id);
  if (r.status !== 'awaiting_approval') throw new UserError('This return is not awaiting approval.');
  if (!input.stepUpVerified) throw new UserError('Re-enter your password to approve.');
  const isTaxpayer = access.roles.some((x) => TAXPAYER_ROLES.includes(x));
  if (r.prepared_by === ctx.userId && !isTaxpayer)
    throw new AccessDenied('You prepared this return, so someone else (or the taxpayer) must approve it.');
  if (!isTaxpayer && access.roles.includes('tax_practitioner')) {
    const p = get<{ practitioner_number: string | null; controlling_body: string | null }>('SELECT practitioner_number, controlling_body FROM practitioner_profiles WHERE user_id=?', ctx.userId);
    if (!p?.practitioner_number || !p.controlling_body) throw new UserError('Add your SARS tax practitioner number and recognised controlling body to your profile before approving client returns (s 240).');
  }
  const user = get<{ email_verified_at: string | null }>('SELECT email_verified_at FROM profiles WHERE id=?', ctx.userId)!;
  if (!user.email_verified_at) throw new UserError('Verify your email address before approving returns.');
  if (input.decision === 'approved' && !input.declarationAccepted) throw new UserError('Accept the declaration to approve.');
  if (input.decision === 'rejected' && !input.comments.trim()) throw new UserError('Explain what needs to change.');
  const v = validate(ctx, id);
  if (input.decision === 'approved' && v.errors.length) throw new UserError(`The return no longer passes validation: ${v.errors.join(' ')}`);
  tx(() => {
    run(`INSERT INTO approval_records (id, organisation_id, resource_type, resource_id, approver_id, approver_role, decision, comments, declaration, resource_hash)
         VALUES (?,?,?,?,?,?,?,?,?,?)`, uuid(), ctx.orgId, 'tax_return', id, ctx.userId, access.roles.join(','), input.decision, input.comments.trim() || null,
      input.decision === 'approved' ? DECLARATION : null, calcHash(id));
    run('UPDATE tax_returns SET status=?, updated_at=? WHERE id=?', input.decision === 'approved' ? 'approved' : 'draft', now(), id);
    audit({ orgId: ctx.orgId, userId: ctx.userId, action: `tax_return.${input.decision}`, resourceType: 'tax_return', resourceId: id, metadata: { comments: input.comments } });
  });
}

/** Final pre-submission checks: approval still matches the calculation, validation passes, references present. */
export function markReadyForSubmission(ctx: Ctx, id: string) {
  requireAccess(ctx, 'submit_tax');
  const r = getReturn(ctx, id);
  if (r.status !== 'approved') throw new UserError('Only approved returns can be prepared for submission.');
  const approval = get<{ resource_hash: string | null }>("SELECT resource_hash FROM approval_records WHERE resource_type='tax_return' AND resource_id=? AND decision='approved' ORDER BY approved_at DESC LIMIT 1", id);
  if (!approval || approval.resource_hash !== calcHash(id)) {
    run("UPDATE tax_returns SET status='draft' WHERE id=?", id);
    throw new UserError('The calculation changed after it was approved. It has been returned to draft for re-approval.');
  }
  const v = validate(ctx, id);
  if (v.errors.length) throw new UserError(`Cannot prepare for submission: ${v.errors.join(' ')}`);
  transition(ctx, id, ['approved'], 'ready_for_submission', 'tax_return.ready_for_submission');
}

/**
 * Record that an authorised person submitted the return through an authorised SARS channel (eFiling or branch).
 * TaxPilot never logs in to eFiling and never stores SARS credentials or OTPs.
 */
export function recordSubmission(ctx: Ctx, id: string, input: { method: 'efiling_manual' | 'branch'; reference: string; date: string; stepUpVerified: boolean }) {
  requireAccess(ctx, 'submit_tax');
  if (!input.stepUpVerified) throw new UserError('Re-enter your password to record the submission.');
  if (!['efiling_manual', 'branch'].includes(input.method)) throw new UserError('Choose how the return was submitted.');
  if (!isISODate(input.date)) throw new UserError('Enter the submission date.');
  const r = getReturn(ctx, id);
  if (r.status !== 'ready_for_submission') throw new UserError('Only returns that are ready for submission can be marked submitted.');
  tx(() => {
    run(`INSERT INTO sars_submissions (id, tax_return_id, submission_method, submission_reference, submission_status, submitted_by, submitted_at, response)
         VALUES (?,?,?,?, 'submitted', ?, ?, ?)`, uuid(), id, input.method, input.reference.trim() || null, ctx.userId, `${input.date}T00:00:00.000Z`, null);
    transition(ctx, id, ['ready_for_submission'], 'submitted', 'tax_return.submitted', { method: input.method, reference: input.reference });
    run("UPDATE tax_deadlines SET notification_status='done' WHERE organisation_id=? AND tax_type=? AND tax_period=?", ctx.orgId, r.tax_type, r.tax_period);
  });
}

export function recordSarsResponse(ctx: Ctx, id: string, input: { outcome: 'acknowledged' | 'rejected'; reference: string; details: string }) {
  requireAccess(ctx, 'submit_tax');
  const r = getReturn(ctx, id);
  if (r.status !== 'submitted') throw new UserError('Record SARS\'s response only after the return has been submitted.');
  if (input.outcome === 'acknowledged' && !input.reference.trim()) throw new UserError('Enter the SARS acknowledgement or case reference.');
  if (input.outcome === 'rejected' && !input.details.trim()) throw new UserError('Enter SARS\'s rejection reason.');
  tx(() => {
    run(`INSERT INTO sars_submissions (id, tax_return_id, submission_method, submission_reference, submission_status, submitted_by, response) VALUES (?,?,?,?,?,?,?)`,
      uuid(), id, 'efiling_manual', input.reference.trim() || null, input.outcome, ctx.userId, input.details.trim() || null);
    transition(ctx, id, ['submitted'], input.outcome, `tax_return.${input.outcome}`, { reference: input.reference, details: input.details });
  });
}

/** A rejected return goes back into a correction workflow; nothing is silently marked complete. */
export function startCorrection(ctx: Ctx, id: string) {
  requireAccess(ctx, 'prepare_tax');
  transition(ctx, id, ['rejected', 'awaiting_approval', 'approved', 'ready_for_submission'], 'draft', 'tax_return.correction_started');
}

export function recordAssessment(ctx: Ctx, id: string, input: { reference: string; amount: number; date: string }) {
  requireAccess(ctx, 'submit_tax');
  const r = getReturn(ctx, id);
  if (!['submitted', 'acknowledged'].includes(r.status)) throw new UserError('Record an assessment after the return has been submitted.');
  if (!isISODate(input.date)) throw new UserError('Enter the assessment date.');
  const aid = uuid();
  run('INSERT INTO tax_assessments (id, tax_return_id, assessment_reference, assessed_amount, assessment_date, recorded_by) VALUES (?,?,?,?,?,?)', aid, id, input.reference.trim() || null, input.amount, input.date, ctx.userId);
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'tax_assessment.recorded', resourceType: 'tax_return', resourceId: id, metadata: { amount: input.amount } });
  const calc = latestCalc(id);
  const expected = calc ? (JSON.parse(calc.results) as engine.Computation).result : null;
  return { id: aid, difference: expected == null ? null : input.amount - expected };
}

export function resolveAssessment(ctx: Ctx, assessmentId: string, status: 'resolved' | 'disputed') {
  requireAccess(ctx, 'submit_tax');
  const a = get<{ tax_return_id: string }>('SELECT a.tax_return_id FROM tax_assessments a JOIN tax_returns r ON r.id=a.tax_return_id WHERE a.id=? AND r.organisation_id=?', assessmentId, ctx.orgId);
  if (!a) throw new UserError('Assessment not found.');
  run('UPDATE tax_assessments SET status=? WHERE id=?', status, assessmentId);
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: `tax_assessment.${status}`, resourceType: 'tax_return', resourceId: a.tax_return_id });
}

export function recordTaxPayment(ctx: Ctx, input: { taxType: string; returnId?: string | null; date: string; amount: number; reference: string }) {
  requireAccess(ctx, 'capture');
  if (!isISODate(input.date)) throw new UserError('Enter the payment date.');
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw new UserError('Enter the amount paid.');
  if (input.returnId) getReturn(ctx, input.returnId);
  const id = uuid();
  run('INSERT INTO tax_payments (id, organisation_id, tax_type, tax_return_id, payment_date, amount, reference, recorded_by) VALUES (?,?,?,?,?,?,?,?)',
    id, ctx.orgId, input.taxType, input.returnId ?? null, input.date, input.amount, input.reference.trim() || null, ctx.userId);
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'tax_payment.recorded', resourceType: 'tax_payment', resourceId: id, metadata: { type: input.taxType, amount: input.amount } });
  return id;
}

/** SARS-ready schedule as rows for export (xlsx/csv/print). */
export function scheduleRows(ctx: Ctx, id: string) {
  const d = returnDetail(ctx, id);
  const org = getOrganisation(ctx.orgId);
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'tax_return.exported', resourceType: 'tax_return', resourceId: id });
  return { org, detail: d };
}
