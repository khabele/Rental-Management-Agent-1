import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itr12, itr14, irp6, vat201, emp201, progressiveTax, type IndividualInputs } from '../lib/tax/engine.ts';
import { SEED_RULES, type CompanyParams, type IndividualParams, type SbcParams, type VatParams } from '../lib/reference.ts';

const rule = <T>(type: string, year: number | null) => SEED_RULES.find((r) => r.tax_type === type && r.tax_year === year)!.params as T;
const IND = rule<IndividualParams>('INDIVIDUAL', 2026);
const CO = rule<CompanyParams>('COMPANY', null);
const SBC = rule<SbcParams>('SBC', 2026);
const VAT = rule<VatParams>('VAT', null);
const R = (r: number) => Math.round(r * 100);

const base: IndividualInputs = {
  age: 40, employment_income: 0, other_income: 0, interest_income: 0, rental_income_net: 0, business_income_net: 0,
  taxable_capital_gain: 0, retirement_contributions: 0, medical_scheme_fees: 0, medical_beneficiaries: 0, medical_months: 0,
  out_of_pocket_medical: 0, donations_18a: 0, paye_withheld: 0, provisional_paid: 0,
};

test('progressive tables (2026 year of assessment)', () => {
  assert.equal(progressiveTax(R(100000), IND.brackets), R(18000));
  assert.equal(progressiveTax(R(237100), IND.brackets), R(42678));
  // 77 362 + 31% × (500 000 − 370 500) = 117 507
  assert.equal(progressiveTax(R(500000), IND.brackets), R(117507));
  // 644 489 + 45% × (2 000 000 − 1 817 000) = 726 839
  assert.equal(progressiveTax(R(2000000), IND.brackets), R(726839));
  assert.equal(progressiveTax(0, IND.brackets), 0);
});

test('ITR12: salary with PAYE, primary rebate', () => {
  const c = itr12(IND, { ...base, employment_income: R(500000), paye_withheld: R(100000) });
  const liability = c.fields.find((f) => f.code === 'liability')!.amount;
  assert.equal(liability, R(117507 - 17235)); // 100 272
  assert.equal(c.result, R(272));
});

test('ITR12: income below the threshold pays no tax', () => {
  const c = itr12(IND, { ...base, employment_income: R(95000) });
  assert.equal(c.fields.find((f) => f.code === 'liability')!.amount, 0);
  assert.ok(c.assumptions.some((a) => a.includes('below the tax threshold')));
});

test('ITR12: senior rebates, interest exemption, retirement cap and donations cap', () => {
  const c = itr12(IND, {
    ...base, age: 76, employment_income: R(400000), interest_income: R(50000),
    retirement_contributions: R(200000), donations_18a: R(100000),
  });
  const step = (code: string) => c.steps.find((s) => s.code === code)!.amount;
  assert.equal(step('interest_exempt'), -R(34500));
  // income excl CG = 400 000 + 15 500 = 415 500; retirement limit 27.5% = 114 262.50
  assert.equal(step('retirement'), -11426250);
  // taxable before donations = 301 237.50; donations capped at 10% = 30 123.75
  assert.equal(step('donations'), -3012375);
  const taxable = 30123750 - 3012375;
  assert.equal(step('taxable_income'), taxable);
  assert.equal(step('rebates'), -R(17235 + 9444 + 3145));
  assert.equal(c.warnings.length, 2);
});

test('ITR12: medical credits (s 6A and s 6B, under 65)', () => {
  const c = itr12(IND, {
    ...base, employment_income: R(600000), medical_scheme_fees: R(60000), medical_beneficiaries: 3, medical_months: 12,
    out_of_pocket_medical: R(30000),
  });
  const step = (code: string) => c.steps.find((s) => s.code === code)!.amount;
  // MTC = (364 + 364 + 246) × 12 = 11 688
  assert.equal(step('mtc'), -R(11688));
  // AMTC = 25% × (60 000 − 4 × 11 688 + 30 000 − 7.5% × 600 000) = 25% × (−1 752) → 0
  assert.equal(step('amtc'), 0);
});

test('ITR14: company at 27% with add-backs and assessed loss limitation', () => {
  const c = itr14(CO, SBC, {
    accounting_profit: R(2000000), non_deductible_expenses: R(50000), accounting_depreciation: R(100000), capital_allowances: R(150000),
    other_adjustments: [], assessed_loss_brought_forward: R(3000000), is_sbc: false, provisional_paid: R(0),
  });
  const step = (code: string) => c.steps.find((s) => s.code === code)!.amount;
  assert.equal(step('before_loss'), R(2000000));
  // set-off limited to max(1 000 000, 80% × 2 000 000) = 1 600 000
  assert.equal(step('loss_setoff'), -R(1600000));
  assert.equal(step('taxable_income'), R(400000));
  assert.equal(step('tax'), R(108000));
  assert.equal(step('loss_cf'), R(1400000));
});

test('ITR14: small business corporation table', () => {
  const c = itr14(CO, SBC, {
    accounting_profit: R(400000), non_deductible_expenses: 0, accounting_depreciation: 0, capital_allowances: 0,
    other_adjustments: [], assessed_loss_brought_forward: 0, is_sbc: true, provisional_paid: 0,
  });
  // 18 848 + 21% × 35 000 = 26 198
  assert.equal(c.result, R(26198));
});

test('VAT201: output and input tax, invalid invoices excluded, cross-check warning', () => {
  const c = vat201(VAT, {
    by_code: { S: { net: R(100000), vat: R(15000), count: 10 }, IS: { net: R(40000), vat: R(6000), count: 5 }, IC: { net: R(20000), vat: R(3000), count: 1 }, Z: { net: R(5000), vat: 0, count: 1 } },
    output_adjustments: 0, input_adjustments: 0, invalid_input_vat: R(450),
  });
  const f = (code: string) => c.fields.find((x) => x.code === code)!.amount;
  assert.equal(f('1'), R(115000));
  assert.equal(f('4'), R(15000));
  assert.equal(f('14'), R(3000));
  assert.equal(f('15'), R(5550));
  assert.equal(f('20'), R(15000 - 8550));
  assert.equal(c.warnings.length, 1);
  const bad = vat201(VAT, { by_code: { S: { net: R(100000), vat: R(14000), count: 3 } }, output_adjustments: 0, input_adjustments: 0, invalid_input_vat: 0 });
  assert.ok(bad.warnings.some((w) => w.includes('differs')));
});

test('IRP6: first period is half the annual tax less PAYE', () => {
  const c = irp6(IND, CO, SBC, {
    taxpayer: 'individual', period: 1, estimated_taxable_income: R(500000), age: 40, medical_credits: 0,
    paye_for_period: R(20000), previous_payments: 0, is_sbc: false, basic_amount: null,
  });
  // (117 507 − 17 235) / 2 − 20 000 = 30 136
  assert.equal(c.result, R(30136));
  const co = irp6(null, CO, SBC, { taxpayer: 'company', period: 2, estimated_taxable_income: R(1000000), age: 0, medical_credits: 0, paye_for_period: 0, previous_payments: R(100000), is_sbc: false, basic_amount: null });
  assert.equal(co.result, R(170000));
});

test('EMP201 total', () => {
  const c = emp201({ paye: R(10000), uif: R(400), sdl: R(200), eti: R(1000), gross_remuneration: R(20000), sdl_registered: true });
  assert.equal(c.result, R(9600));
});
