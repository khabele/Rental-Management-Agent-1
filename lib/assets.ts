// Fixed asset register: accounting depreciation (straight line, monthly) and tax wear-and-tear allowances.
import { all, get, run, tx, uuid, UserError } from './db.ts';
import { audit } from './audit.ts';
import { requireAccess, type Ctx } from './access.ts';
import { accountBySubtype, createDraft, requireAccount } from './ledger.ts';
import { endOfMonth, isISODate } from './dates.ts';

export type Asset = { id: string; description: string; acquisition_date: string; cost: number; asset_account_id: string; useful_life_months: number; wear_and_tear_years: number | null; disposal_date: string | null; document_id: string | null };

const monthsBetween = (fromISO: string, toISO: string) => {
  const [y1, m1] = fromISO.split('-').map(Number), [y2, m2] = toISO.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1) + 1; // inclusive month count
};

/** Accumulated straight-line depreciation to the end of a month (a full month is charged in the month of acquisition). */
export function accumulatedDepreciation(a: Pick<Asset, 'cost' | 'useful_life_months' | 'acquisition_date' | 'disposal_date'>, asAt: string): number {
  if (asAt < a.acquisition_date) return 0;
  const end = a.disposal_date && a.disposal_date < asAt ? a.disposal_date : asAt;
  const months = Math.min(monthsBetween(a.acquisition_date, end), a.useful_life_months);
  return Math.round((a.cost * months) / a.useful_life_months);
}

/** Tax wear-and-tear (s 11(e)) for a year of assessment, apportioned for months in use. */
export function wearAndTear(a: Pick<Asset, 'cost' | 'wear_and_tear_years' | 'acquisition_date' | 'disposal_date'>, yearStart: string, yearEnd: string): number {
  if (!a.wear_and_tear_years || a.acquisition_date > yearEnd || (a.disposal_date && a.disposal_date < yearStart)) return 0;
  const annual = a.cost / a.wear_and_tear_years;
  const start = a.acquisition_date > yearStart ? a.acquisition_date : yearStart;
  const end = a.disposal_date && a.disposal_date < yearEnd ? a.disposal_date : yearEnd;
  const months = Math.max(0, monthsBetween(start, end));
  const claimedBefore = a.acquisition_date < yearStart ? Math.min(a.cost, annual * (monthsBetween(a.acquisition_date, yearStart) - 1) / 12) : 0;
  return Math.round(Math.min(annual * Math.min(months, 12) / 12, Math.max(0, a.cost - claimedBefore)));
}

export function listAssets(ctx: Ctx) {
  requireAccess(ctx, 'view');
  return all<Asset & { account_code: string; account_name: string }>(
    `SELECT f.*, a.account_code, a.account_name FROM fixed_assets f JOIN chart_of_accounts a ON a.id=f.asset_account_id WHERE f.organisation_id=? ORDER BY f.acquisition_date`, ctx.orgId);
}

export function addAsset(ctx: Ctx, input: { description: string; date: string; cost: number; accountId: string; lifeMonths: number; wearYears: number | null; documentId?: string | null }) {
  requireAccess(ctx, 'capture');
  if (!input.description.trim()) throw new UserError('Describe the asset.');
  if (!isISODate(input.date)) throw new UserError('Enter the acquisition date.');
  if (!Number.isInteger(input.cost) || input.cost <= 0) throw new UserError('Enter the cost (excluding claimable VAT).');
  if (!Number.isInteger(input.lifeMonths) || input.lifeMonths < 1) throw new UserError('Enter the useful life in months.');
  const acc = requireAccount(ctx, input.accountId);
  if (acc.subtype !== 'fixed_asset') throw new UserError('Choose a fixed asset account.');
  const id = uuid();
  run('INSERT INTO fixed_assets (id, organisation_id, description, acquisition_date, cost, asset_account_id, useful_life_months, wear_and_tear_years, document_id) VALUES (?,?,?,?,?,?,?,?,?)',
    id, ctx.orgId, input.description.trim(), input.date, input.cost, acc.id, input.lifeMonths, input.wearYears || null, input.documentId ?? null);
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'asset.added', resourceType: 'fixed_asset', resourceId: id, metadata: { cost: input.cost } });
  return id;
}

export function assetSchedule(ctx: Ctx, asAt: string, yearStart: string, yearEnd: string) {
  return listAssets(ctx).map((a) => {
    const accumulated = accumulatedDepreciation(a, asAt);
    return { ...a, accumulated, carrying: a.cost - accumulated, wearAndTear: wearAndTear(a, yearStart, yearEnd) };
  });
}

/** Draft the depreciation journal for a month (posted by a person). One run per month. */
export function runDepreciation(ctx: Ctx, period: string) {
  requireAccess(ctx, 'capture');
  if (!/^\d{4}-\d{2}$/.test(period)) throw new UserError('Choose a month.');
  if (get('SELECT 1 FROM depreciation_runs r JOIN journal_entries e ON e.id=r.journal_entry_id WHERE r.organisation_id=? AND r.period=? AND e.status!=\'discarded\'', ctx.orgId, period))
    throw new UserError(`Depreciation for ${period} has already been drafted.`);
  const [y, m] = period.split('-').map(Number);
  const end = endOfMonth(y, m), prevEnd = endOfMonth(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1);
  const charge = listAssets(ctx).reduce((s, a) => s + accumulatedDepreciation(a, end) - accumulatedDepreciation(a, prevEnd), 0);
  if (charge <= 0) throw new UserError('There is no depreciation to charge for that month.');
  const dep = accountBySubtype(ctx.orgId, 'depreciation'), accum = accountBySubtype(ctx.orgId, 'accumulated_depreciation');
  if (!dep || !accum) throw new UserError('Add a depreciation expense account and an accumulated depreciation account first.');
  return tx(() => {
    const entryId = createDraft(ctx, { date: end, description: `Depreciation for ${period}`, source: 'depreciation', lines: [
      { account_id: dep.id, debit: charge, description: 'Straight-line depreciation' }, { account_id: accum.id, credit: charge, description: 'Straight-line depreciation' }] });
    run('INSERT INTO depreciation_runs (id, organisation_id, period, journal_entry_id) VALUES (?,?,?,?) ON CONFLICT(organisation_id, period) DO UPDATE SET journal_entry_id=excluded.journal_entry_id',
      uuid(), ctx.orgId, period, entryId);
    return entryId;
  });
}
