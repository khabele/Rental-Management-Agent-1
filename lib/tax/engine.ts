// Deterministic, version-controlled South African tax calculation engine.
// Pure functions: no database, no AI. All money in and out is integer cents.
// Every result carries a step-by-step computation so the user (and the AI) can explain where each figure came from.
import type { Bracket, CompanyParams, IndividualParams, SbcParams, VatParams } from '../reference.ts';

export const ENGINE_VERSION = '1.0.0';

export type Step = { code: string; label: string; amount: number; note?: string; ref?: string };
export type Computation = {
  steps: Step[];
  fields: { code: string; label: string; amount: number }[]; // SARS-facing return fields
  result: number;              // headline figure: + payable to SARS, − refundable
  warnings: string[];
  assumptions: string[];
};

const R = (rands: number) => Math.round(rands * 100);
const round = (cents: number) => Math.sign(cents) * Math.round(Math.abs(cents));
const nonNeg = (n: number) => Math.max(0, n);

/** Tax on an amount (cents) using a progressive table expressed in rands. */
export function progressiveTax(incomeCents: number, brackets: Bracket[]): number {
  if (incomeCents <= 0) return 0;
  const b = [...brackets].reverse().find((x) => incomeCents > R(x.from)) ?? brackets[0];
  return round(R(b.base) + (incomeCents - R(b.from)) * b.rate);
}

// ---------------------------------------------------------------- ITR12 – individuals
export type IndividualInputs = {
  age: number;                       // age on the last day of the year of assessment
  has_disability?: boolean;          // taxpayer, spouse or child with a disability (s 6B)
  employment_income: number;         // IRP5 remuneration (3601, 3605, 3713 … less exempt amounts)
  other_income: number;
  interest_income: number;           // local interest (s 10(1)(i) exemption applied by the engine)
  rental_income_net: number;
  business_income_net: number;       // sole proprietor net profit (from the ledger)
  taxable_capital_gain: number;      // already after the 40% inclusion rate and annual exclusion
  retirement_contributions: number;  // pension, provident and RA contributions (s 11F)
  medical_scheme_fees: number;       // fees paid by the taxpayer (incl. employer contributions taxed as fringe benefit)
  medical_beneficiaries: number;     // taxpayer + dependants on the scheme
  medical_months: number;            // months of membership in the year
  out_of_pocket_medical: number;     // qualifying medical expenses not recovered from the scheme
  donations_18a: number;
  paye_withheld: number;
  provisional_paid: number;
};

export function itr12(p: IndividualParams, x: IndividualInputs): Computation {
  const steps: Step[] = [];
  const warnings: string[] = [];
  const assumptions: string[] = [];
  const add = (code: string, label: string, amount: number, note?: string, ref?: string) => {
    steps.push({ code, label, amount, note, ref });
    return amount;
  };
  const senior = x.age >= 65;

  const exemption = R(senior ? p.interest_exemption.age65plus : p.interest_exemption.under65);
  const interestExempt = Math.min(nonNeg(x.interest_income), exemption);
  add('interest', 'Local interest received', x.interest_income);
  add('interest_exempt', 'Less: interest exemption', -interestExempt, `Up to R${senior ? p.interest_exemption.age65plus : p.interest_exemption.under65}`, 's 10(1)(i)');
  const incomeExclCg =
    x.employment_income + x.other_income + (x.interest_income - interestExempt) + x.rental_income_net + x.business_income_net;
  add('employment', 'Employment income (IRP5)', x.employment_income);
  if (x.other_income) add('other', 'Other income', x.other_income);
  if (x.rental_income_net) add('rental', 'Net rental income', x.rental_income_net);
  if (x.business_income_net) add('business', 'Net business income', x.business_income_net);
  add('income_excl_cg', 'Income before deductions (excluding capital gains)', incomeExclCg);

  // s 11F retirement fund contributions
  const base = Math.max(x.employment_income, incomeExclCg);
  const limit = Math.min(round(base * p.retirement.rate), R(p.retirement.cap), nonNeg(incomeExclCg));
  const retirement = Math.min(nonNeg(x.retirement_contributions), limit);
  add('retirement', 'Less: retirement fund contributions allowed', -retirement,
    `Lesser of contributions, ${p.retirement.rate * 100}% of the greater of remuneration and taxable income, and R${p.retirement.cap}`, 's 11F');
  if (x.retirement_contributions > retirement)
    warnings.push(`Retirement contributions of ${fmt(x.retirement_contributions - retirement)} exceed the limit and are carried forward to the next year.`);

  const beforeCg = incomeExclCg - retirement;
  const withCg = beforeCg + x.taxable_capital_gain;
  if (x.taxable_capital_gain) add('cgt', 'Add: taxable capital gain', x.taxable_capital_gain, undefined, 's 26A, Eighth Schedule');

  // s 18A donations, capped at 10% of taxable income before the deduction
  const donations = Math.min(nonNeg(x.donations_18a), round(nonNeg(withCg) * p.donations_cap_rate));
  if (x.donations_18a) add('donations', 'Less: section 18A donations allowed', -donations, `Capped at ${p.donations_cap_rate * 100}% of taxable income`, 's 18A');
  if (x.donations_18a > donations) warnings.push(`Donations of ${fmt(x.donations_18a - donations)} exceed the cap and are carried forward.`);

  const taxable = nonNeg(withCg - donations);
  add('taxable_income', 'Taxable income', taxable);

  const normalTax = progressiveTax(taxable, p.brackets);
  add('normal_tax', 'Normal tax per tables', normalTax, undefined, 's 5(2), rates table');
  const rebates = R(p.rebates.primary + (x.age >= 65 ? p.rebates.secondary : 0) + (x.age >= 75 ? p.rebates.tertiary : 0));
  add('rebates', 'Less: rebates', -Math.min(rebates, normalTax), x.age >= 75 ? 'Primary, secondary and tertiary' : x.age >= 65 ? 'Primary and secondary' : 'Primary', 's 6');
  const afterRebates = nonNeg(normalTax - rebates);

  // s 6A medical scheme fees tax credit
  const months = Math.min(Math.max(Math.round(x.medical_months), 0), 12);
  const n = Math.max(Math.round(x.medical_beneficiaries), 0);
  const perMonth = n === 0 ? 0 : p.medical_credits.main + (n >= 2 ? p.medical_credits.first_dependant : 0) + Math.max(0, n - 2) * p.medical_credits.additional;
  const mtcFull = x.medical_scheme_fees > 0 ? R(perMonth * months) : 0;
  const mtc = Math.min(mtcFull, afterRebates);
  if (mtcFull) add('mtc', 'Less: medical scheme fees tax credit', -mtc, `R${perMonth} × ${months} months`, 's 6A');

  // s 6B additional medical expenses tax credit
  let amtc = 0;
  if (senior || x.has_disability) {
    amtc = round(nonNeg(x.medical_scheme_fees - p.amtc.senior_fee_multiple * mtcFull) * p.amtc.senior_rate + nonNeg(x.out_of_pocket_medical) * p.amtc.senior_rate);
  } else {
    amtc = round(nonNeg(x.medical_scheme_fees - p.amtc.under65_fee_multiple * mtcFull + x.out_of_pocket_medical - round(taxable * p.amtc.under65_income_rate)) * p.amtc.under65_rate);
  }
  const amtcAllowed = Math.min(amtc, nonNeg(afterRebates - mtc));
  if (x.medical_scheme_fees || x.out_of_pocket_medical) add('amtc', 'Less: additional medical expenses tax credit', -amtcAllowed || 0, senior || x.has_disability ? '33.3% formula (65+ or disability)' : '25% formula', 's 6B');

  const liability = nonNeg(afterRebates - mtc - amtcAllowed);
  add('liability', 'Normal tax liability', liability);
  add('paye', 'Less: employees\' tax (PAYE) withheld', -x.paye_withheld);
  if (x.provisional_paid) add('provisional', 'Less: provisional tax paid', -x.provisional_paid);
  const result = liability - x.paye_withheld - x.provisional_paid;
  add('balance', result >= 0 ? 'Estimated amount payable to SARS' : 'Estimated refund from SARS', result);

  const threshold = R(x.age >= 75 ? p.thresholds.age75plus : x.age >= 65 ? p.thresholds.age65to74 : p.thresholds.under65);
  if (taxable <= threshold) assumptions.push('Taxable income is below the tax threshold for this age group, so no normal tax is payable.');
  assumptions.push('Assumes all income is from South African sources and that IRP5 amounts are already net of exempt allowances.');

  return {
    steps, warnings, assumptions, result,
    fields: [
      { code: 'taxable_income', label: 'Taxable income', amount: taxable },
      { code: 'normal_tax', label: 'Normal tax', amount: normalTax },
      { code: 'rebates', label: 'Rebates', amount: Math.min(rebates, normalTax) },
      { code: 'mtc', label: 'Medical scheme fees tax credit', amount: mtc },
      { code: 'amtc', label: 'Additional medical expenses tax credit', amount: amtcAllowed },
      { code: 'liability', label: 'Normal tax liability', amount: liability },
      { code: 'paye', label: 'Employees\' tax credits', amount: x.paye_withheld },
      { code: 'provisional', label: 'Provisional tax payments', amount: x.provisional_paid },
      { code: 'balance', label: result >= 0 ? 'Amount payable' : 'Refund due', amount: result },
    ],
  };
}

// ---------------------------------------------------------------- ITR14 – companies
export type CompanyInputs = {
  accounting_profit: number;          // from the ledger: income − expenses for the year
  non_deductible_expenses: number;    // expenses on accounts flagged non-deductible (added back)
  accounting_depreciation: number;    // added back
  capital_allowances: number;         // s 11(e) wear-and-tear etc. (deducted)
  other_adjustments: { description: string; amount: number }[]; // + increases / − decreases taxable income
  assessed_loss_brought_forward: number;
  is_sbc: boolean;
  provisional_paid: number;
};

export function itr14(p: CompanyParams, sbc: SbcParams | null, x: CompanyInputs): Computation {
  const steps: Step[] = [];
  const warnings: string[] = [];
  const assumptions: string[] = [];
  const add = (code: string, label: string, amount: number, note?: string, ref?: string) => (steps.push({ code, label, amount, note, ref }), amount);

  add('profit', 'Net profit per financial statements', x.accounting_profit);
  add('nondeductible', 'Add: non-deductible expenses', x.non_deductible_expenses, 'Expenses on accounts marked non-deductible', 's 23');
  add('depreciation', 'Add: accounting depreciation', x.accounting_depreciation);
  add('allowances', 'Less: capital allowances', -x.capital_allowances, 'Wear-and-tear per fixed asset register', 's 11(e)');
  let adjustments = 0;
  for (const a of x.other_adjustments) {
    adjustments += a.amount;
    add('adjustment', a.description, a.amount);
  }
  const beforeLoss = x.accounting_profit + x.non_deductible_expenses + x.accounting_depreciation - x.capital_allowances + adjustments;
  add('before_loss', 'Taxable income before assessed loss', beforeLoss);

  let taxable = 0, lossCf = 0, setOff = 0;
  if (beforeLoss <= 0) {
    lossCf = x.assessed_loss_brought_forward - beforeLoss;
  } else {
    const cap = Math.max(R(p.assessed_loss_cap.fixed), round(beforeLoss * p.assessed_loss_cap.percent));
    setOff = Math.min(x.assessed_loss_brought_forward, cap, beforeLoss);
    taxable = beforeLoss - setOff;
    lossCf = x.assessed_loss_brought_forward - setOff;
  }
  if (x.assessed_loss_brought_forward)
    add('loss_setoff', 'Less: assessed loss set off', -setOff, `Limited to the greater of R${p.assessed_loss_cap.fixed} and ${p.assessed_loss_cap.percent * 100}% of taxable income`, 's 20(1)(a)');
  add('taxable_income', 'Taxable income', taxable);

  let tax: number;
  if (x.is_sbc) {
    if (!sbc) throw new Error('No small business corporation rule version for this year.');
    tax = progressiveTax(taxable, sbc.brackets);
    add('tax', 'Normal tax (small business corporation table)', tax, undefined, 's 12E');
    assumptions.push('Assumes the company meets every s 12E small business corporation requirement (shareholders, gross income ≤ R20m, investment income limits).');
  } else {
    tax = round(taxable * p.rate);
    add('tax', `Normal tax at ${p.rate * 100}%`, tax);
  }
  add('provisional', 'Less: provisional tax paid', -x.provisional_paid);
  const result = tax - x.provisional_paid;
  add('balance', result >= 0 ? 'Estimated amount payable' : 'Estimated refund', result);
  if (lossCf) add('loss_cf', 'Assessed loss carried forward', lossCf);
  if (beforeLoss < 0) warnings.push('The company has a tax loss this year; confirm it is carrying on a trade (s 20A ring-fencing may apply).');

  return {
    steps, warnings, assumptions, result,
    fields: [
      { code: 'accounting_profit', label: 'Net profit per financial statements', amount: x.accounting_profit },
      { code: 'taxable_income', label: 'Taxable income', amount: taxable },
      { code: 'assessed_loss_cf', label: 'Assessed loss carried forward', amount: lossCf },
      { code: 'normal_tax', label: 'Normal tax', amount: tax },
      { code: 'provisional', label: 'Provisional tax paid', amount: x.provisional_paid },
      { code: 'balance', label: result >= 0 ? 'Amount payable' : 'Refund due', amount: result },
    ],
  };
}

// ---------------------------------------------------------------- VAT201
export type VatBucket = { net: number; vat: number; count: number };
export type VatInputs = {
  by_code: Partial<Record<'S' | 'Z' | 'ZE' | 'E' | 'IS' | 'IC' | 'IN' | 'ID', VatBucket>>;
  output_adjustments: number;   // e.g. change in use, imported services – entered and explained by the user
  input_adjustments: number;    // e.g. bad debts, change in use
  invalid_input_vat: number;    // VAT on purchases lacking a valid tax invoice (excluded from the claim)
};

export function vat201(p: VatParams, x: VatInputs): Computation {
  const steps: Step[] = [];
  const warnings: string[] = [];
  const b = (k: keyof VatInputs['by_code']) => x.by_code[k] ?? { net: 0, vat: 0, count: 0 };
  const S = b('S'), Z = b('Z'), ZE = b('ZE'), E = b('E'), IS = b('IS'), IC = b('IC');

  // Cross-check posted VAT against the rate on the net amounts (per-invoice rounding allows ~1c per transaction).
  for (const [code, bucket] of [['S', S], ['IS', IS], ['IC', IC]] as const) {
    const expected = round(bucket.net * p.standard_rate);
    if (Math.abs(expected - bucket.vat) > Math.max(100, bucket.count * 2))
      warnings.push(`VAT posted on ${code} transactions (${fmt(bucket.vat)}) differs from ${p.standard_rate * 100}% of the net amount (${fmt(expected)}). Check for wrong VAT codes or amounts.`);
  }

  const f1 = S.net + S.vat;
  const f4 = S.vat;
  const f13 = f4 + x.output_adjustments;
  const f14 = IC.vat;
  const f15 = nonNeg(IS.vat - x.invalid_input_vat);
  const f19 = f14 + f15 + x.input_adjustments;
  const f20 = f13 - f19;

  steps.push(
    { code: '1', label: 'Standard-rated supplies (incl. VAT)', amount: f1, ref: 'VAT Act s 7(1)(a)' },
    { code: '2', label: 'Zero-rated supplies (excluding exports)', amount: Z.net, ref: 's 11' },
    { code: '2A', label: 'Zero-rated exports', amount: ZE.net, ref: 's 11(1)(a)' },
    { code: '3', label: 'Exempt and non-supplies', amount: E.net, ref: 's 12' },
    { code: '4', label: 'Output tax on standard-rated supplies', amount: f4 },
  );
  if (x.output_adjustments) steps.push({ code: 'ADJ_OUT', label: 'Output tax adjustments (entered by user)', amount: x.output_adjustments });
  steps.push(
    { code: '13', label: 'Total output tax', amount: f13 },
    { code: '14', label: 'Input tax on capital goods and services', amount: f14, ref: 's 16(3)' },
    { code: '15', label: 'Input tax on other goods and services', amount: f15, ref: 's 16(3)' },
  );
  if (x.invalid_input_vat) {
    steps.push({ code: 'EXCL', label: 'Input VAT excluded – no valid tax invoice', amount: -x.invalid_input_vat, ref: 's 16(2), s 20' });
    warnings.push(`${fmt(x.invalid_input_vat)} of input VAT is excluded because the supporting tax invoices are missing or incomplete.`);
  }
  if (x.input_adjustments) steps.push({ code: 'ADJ_IN', label: 'Input tax adjustments (entered by user)', amount: x.input_adjustments });
  steps.push(
    { code: '19', label: 'Total input tax', amount: f19 },
    { code: '20', label: f20 >= 0 ? 'VAT payable' : 'VAT refundable', amount: f20 },
  );
  return {
    steps, warnings, result: f20,
    assumptions: ['Amounts are taken from posted journal entries using each line\'s VAT code. Draft entries are excluded.'],
    fields: steps.filter((s) => /^\d/.test(s.code)).map((s) => ({ code: s.code, label: s.label, amount: s.amount })),
  };
}

// ---------------------------------------------------------------- IRP6 – provisional tax
export type ProvisionalInputs = {
  taxpayer: 'individual' | 'company';
  period: 1 | 2 | 3;
  estimated_taxable_income: number;  // for the full year of assessment
  age: number;
  medical_credits: number;           // estimated s 6A + s 6B credits for the year
  paye_for_period: number;           // employees' tax for the relevant period (6 months for P1, full year for P2)
  previous_payments: number;         // provisional payments already made for this year
  is_sbc: boolean;
  basic_amount: number | null;       // taxable income per latest assessment (for the P2 penalty test)
};

export function irp6(ind: IndividualParams | null, co: CompanyParams | null, sbc: SbcParams | null, x: ProvisionalInputs): Computation {
  const steps: Step[] = [];
  const warnings: string[] = [];
  let annual: number;
  if (x.taxpayer === 'individual') {
    if (!ind) throw new Error('No individual tax rule version for this year.');
    const normal = progressiveTax(x.estimated_taxable_income, ind.brackets);
    const rebates = R(ind.rebates.primary + (x.age >= 65 ? ind.rebates.secondary : 0) + (x.age >= 75 ? ind.rebates.tertiary : 0));
    annual = nonNeg(nonNeg(normal - rebates) - x.medical_credits);
    steps.push(
      { code: 'estimate', label: 'Estimated taxable income for the year', amount: x.estimated_taxable_income },
      { code: 'normal_tax', label: 'Normal tax per tables', amount: normal },
      { code: 'rebates', label: 'Less: rebates', amount: -Math.min(rebates, normal) },
      { code: 'credits', label: 'Less: estimated medical tax credits', amount: -x.medical_credits },
    );
  } else {
    if (!co) throw new Error('No company tax rule version.');
    annual = x.is_sbc && sbc ? progressiveTax(x.estimated_taxable_income, sbc.brackets) : round(x.estimated_taxable_income * co.rate);
    steps.push(
      { code: 'estimate', label: 'Estimated taxable income for the year', amount: x.estimated_taxable_income },
      { code: 'normal_tax', label: x.is_sbc ? 'Tax per SBC table' : `Tax at ${co.rate * 100}%`, amount: annual },
    );
  }
  steps.push({ code: 'annual', label: 'Estimated tax for the year', amount: annual });
  const share = x.period === 1 ? round(annual / 2) : annual;
  if (x.period === 1) steps.push({ code: 'half', label: 'First period: half of the annual estimate', amount: share, ref: 'Fourth Schedule para 21(1)(a)' });
  steps.push({ code: 'paye', label: 'Less: employees\' tax for the period', amount: -x.paye_for_period });
  steps.push({ code: 'previous', label: 'Less: provisional tax already paid', amount: -x.previous_payments });
  const payment = nonNeg(share - x.paye_for_period - x.previous_payments);
  steps.push({ code: 'payment', label: 'Provisional tax payment due', amount: payment });

  if (x.period === 2) {
    if (x.estimated_taxable_income > R(1000000))
      warnings.push('Taxable income above R1 million: the second-period estimate must be at least 80% of the final taxable income to avoid the under-estimation penalty (Fourth Schedule para 20).');
    else if (x.basic_amount != null && x.estimated_taxable_income < Math.min(x.basic_amount, round(x.estimated_taxable_income * 0.9)))
      warnings.push('The estimate is below the basic amount; a penalty may apply if it is also less than 90% of final taxable income (Fourth Schedule para 20).');
  }
  return {
    steps, warnings, result: payment,
    assumptions: ['The estimate of taxable income is the taxpayer\'s own; TaxPilot calculates the tax on it but cannot guarantee the estimate.'],
    fields: [
      { code: 'estimate', label: 'Estimated taxable income', amount: x.estimated_taxable_income },
      { code: 'tax_on_estimate', label: 'Tax on estimate', amount: annual },
      { code: 'paye', label: 'Employees\' tax', amount: x.paye_for_period },
      { code: 'previous', label: 'Previous payments', amount: x.previous_payments },
      { code: 'payment', label: 'Amount payable', amount: payment },
    ],
  };
}

// ---------------------------------------------------------------- EMP201 / EMP501
export type Emp201Inputs = { paye: number; uif: number; sdl: number; eti: number; gross_remuneration: number; sdl_registered: boolean };

export function emp201(x: Emp201Inputs): Computation {
  const warnings: string[] = [];
  if (!x.sdl_registered && x.sdl) warnings.push('SDL was recorded but the organisation is not marked as SDL-registered.');
  if (x.gross_remuneration > 0 && x.uif > round(x.gross_remuneration * 0.02) + 100)
    warnings.push('UIF exceeds 2% of gross remuneration – check the UIF calculation and ceiling.');
  const total = nonNeg(x.paye + x.uif + x.sdl - x.eti);
  const steps: Step[] = [
    { code: 'PAYE', label: 'Employees\' tax (PAYE)', amount: x.paye },
    { code: 'SDL', label: 'Skills development levy', amount: x.sdl },
    { code: 'UIF', label: 'Unemployment insurance fund (employee + employer)', amount: x.uif },
    { code: 'ETI', label: 'Less: employment tax incentive', amount: -x.eti },
    { code: 'TOTAL', label: 'Total payable', amount: total },
  ];
  return { steps, warnings, result: total, assumptions: ['Amounts are the payroll liabilities posted for the month.'], fields: steps.map(({ code, label, amount }) => ({ code, label, amount })) };
}

export type Emp501Inputs = {
  declared: { paye: number; uif: number; sdl: number; eti: number };     // sum of EMP201s in the reconciliation period
  ledger: { paye: number; uif: number; sdl: number };                   // per the ledger
  certificates_paye: number;                                           // total PAYE on IRP5/IT3(a) certificates
  payments: number;                                                    // payments to SARS in the period
};
export function emp501(x: Emp501Inputs): Computation {
  const warnings: string[] = [];
  const steps: Step[] = [];
  for (const k of ['paye', 'uif', 'sdl'] as const) {
    const diff = x.ledger[k] - x.declared[k];
    steps.push({ code: `${k}_declared`, label: `${k.toUpperCase()} declared on EMP201s`, amount: x.declared[k] });
    steps.push({ code: `${k}_ledger`, label: `${k.toUpperCase()} per payroll ledger`, amount: x.ledger[k] });
    if (diff) warnings.push(`${k.toUpperCase()} per the ledger differs from the EMP201 declarations by ${fmt(diff)}.`);
  }
  const certDiff = x.certificates_paye - x.declared.paye;
  steps.push({ code: 'cert_paye', label: 'PAYE per employee tax certificates', amount: x.certificates_paye });
  if (certDiff) warnings.push(`PAYE on employee certificates differs from EMP201 declarations by ${fmt(certDiff)}.`);
  const liability = x.declared.paye + x.declared.uif + x.declared.sdl - x.declared.eti;
  steps.push({ code: 'payments', label: 'Payments made to SARS', amount: x.payments });
  const balance = liability - x.payments;
  steps.push({ code: 'balance', label: balance >= 0 ? 'Outstanding balance' : 'Overpayment', amount: balance });
  return { steps, warnings, result: balance, assumptions: [], fields: steps.map(({ code, label, amount }) => ({ code, label, amount })) };
}

function fmt(cents: number) {
  const s = (Math.abs(cents) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${cents < 0 ? '-' : ''}R ${s}`;
}
