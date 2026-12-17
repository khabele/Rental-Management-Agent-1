// Labels and input kinds for tax return inputs (shared by the return screen and its server action).
export const INPUT_LABELS: Record<string, string> = {
  age: 'Age on the last day of the tax year', has_disability: 'Taxpayer, spouse or child has a disability',
  employment_income: 'Employment income (IRP5)', paye_withheld: 'PAYE withheld (IRP5 code 4102)', retirement_contributions: 'Retirement fund contributions',
  medical_scheme_fees: 'Medical scheme contributions paid', medical_beneficiaries: 'Medical scheme members (incl. you)', medical_months: 'Months on a medical scheme',
  out_of_pocket_medical: 'Qualifying medical costs not covered by the scheme', donations_18a: 'Donations with section 18A certificates',
  interest_income: 'Local interest received', rental_income_net: 'Net rental income', business_income_net: 'Net business (sole proprietor) income',
  other_income: 'Other taxable income', taxable_capital_gain: 'Taxable capital gain', provisional_paid: 'Provisional tax already paid',
  accounting_profit: 'Accounting profit before tax', non_deductible_expenses: 'Non-deductible expenses (add back)', accounting_depreciation: 'Accounting depreciation (add back)',
  capital_allowances: 'Wear-and-tear / capital allowances', assessed_loss_brought_forward: 'Assessed loss brought forward', is_sbc: 'Qualifies as a small business corporation (s 12E)',
  output_adjustments: 'Output tax adjustments (field 12)', input_adjustments: 'Input tax adjustments (field 18)', invalid_input_vat: 'Input VAT excluded (no valid tax invoice)',
  paye: 'PAYE deducted', uif: 'UIF (employee + employer)', sdl: 'Skills development levy', eti: 'Employment tax incentive claimed', gross_remuneration: 'Gross remuneration (leviable amount)',
  sdl_registered: 'Registered for SDL (payroll over R500 000 a year)', certificates_paye: 'PAYE on IRP5/IT3(a) certificates (from payroll)', payments: 'EMP201 payments made',
  estimated_taxable_income: 'Estimated taxable income for the year', medical_credits: 'Medical tax credits for the year', paye_for_period: 'PAYE for the period',
  previous_payments: 'Provisional payments already made this year', basic_amount: 'Basic amount (last assessed taxable income)', period: 'Provisional period', taxpayer: 'Taxpayer type',
};
export const COUNT_KEYS = new Set(['age', 'medical_beneficiaries', 'medical_months', 'period']);
export const BOOL_KEYS = new Set(['has_disability', 'is_sbc', 'sdl_registered']);
export const READONLY_KEYS = new Set(['taxpayer', 'period', 'by_code', 'declared', 'ledger', 'other_adjustments']);
export const HIDDEN_KEYS = new Set(['overrides', 'confirmed', '_sources', '_notes', 'provisional_period']);

export function editableKeys(inputs: Record<string, unknown>) {
  return Object.keys(inputs).filter((k) => !HIDDEN_KEYS.has(k) && !READONLY_KEYS.has(k) && (typeof inputs[k] === 'number' || typeof inputs[k] === 'boolean' || inputs[k] === null));
}
