// Seeded reference data: subscription plans, VAT codes and initial tax rule versions.
// Tax rule versions are seeded as UNVERIFIED. A tax practitioner (or platform administrator) must check each one
// against the official SARS source and mark it verified before it can be used for a return that goes to approval.
import { get, registerSeeder, run, uuid } from './db.ts';
import { PLANS } from './constants.ts';

export const TAX_CODES = [
  // code, description, treatment, direction, rate_bp
  ['S', 'Standard-rated supply (output VAT 15%)', 'standard', 'output', 1500],
  ['Z', 'Zero-rated supply (local)', 'zero', 'output', 0],
  ['ZE', 'Zero-rated export', 'export', 'output', 0],
  ['E', 'Exempt supply', 'exempt', 'output', 0],
  ['IS', 'Standard-rated purchase (input VAT claimable)', 'standard', 'input', 1500],
  ['IC', 'Capital goods purchase (input VAT claimable)', 'capital', 'input', 1500],
  ['IN', 'Purchase – no VAT charged / supplier not VAT registered', 'no_vat', 'input', 0],
  ['ID', 'Purchase – VAT not claimable (e.g. entertainment, passenger vehicle)', 'non_claimable', 'input', 0],
  ['NA', 'Not a VAT transaction', 'none', 'none', 0],
] as const;

export type TaxCode = (typeof TAX_CODES)[number][0];

// ---------------------------------------------------------------- tax rule parameters
export type Bracket = { from: number; to: number | null; base: number; rate: number }; // rands
export type IndividualParams = {
  brackets: Bracket[];
  rebates: { primary: number; secondary: number; tertiary: number };
  thresholds: { under65: number; age65to74: number; age75plus: number };
  medical_credits: { main: number; first_dependant: number; additional: number }; // per month
  interest_exemption: { under65: number; age65plus: number };
  retirement: { rate: number; cap: number };
  donations_cap_rate: number;
  amtc: { under65_rate: number; under65_fee_multiple: number; under65_income_rate: number; senior_rate: number; senior_fee_multiple: number };
  filing_deadline?: { non_provisional: string | null; provisional: string | null };
};
export type CompanyParams = { rate: number; assessed_loss_cap: { fixed: number; percent: number } };
export type SbcParams = { brackets: Bracket[] };
export type VatParams = { standard_rate: number; registration_threshold: number; full_tax_invoice_threshold: number };
export type PayeParams = { uif_rate_employee: number; uif_rate_employer: number; uif_monthly_ceiling: number; sdl_rate: number; sdl_annual_threshold: number };

const BRACKETS_2025_2026: Bracket[] = [
  { from: 0, to: 237100, base: 0, rate: 0.18 },
  { from: 237100, to: 370500, base: 42678, rate: 0.26 },
  { from: 370500, to: 512800, base: 77362, rate: 0.31 },
  { from: 512800, to: 673000, base: 121475, rate: 0.36 },
  { from: 673000, to: 857900, base: 179147, rate: 0.39 },
  { from: 857900, to: 1817000, base: 251258, rate: 0.41 },
  { from: 1817000, to: null, base: 644489, rate: 0.45 },
];

const INDIVIDUAL_2025_2026: IndividualParams = {
  brackets: BRACKETS_2025_2026,
  rebates: { primary: 17235, secondary: 9444, tertiary: 3145 },
  thresholds: { under65: 95750, age65to74: 148217, age75plus: 165689 },
  medical_credits: { main: 364, first_dependant: 364, additional: 246 },
  interest_exemption: { under65: 23800, age65plus: 34500 },
  retirement: { rate: 0.275, cap: 350000 },
  donations_cap_rate: 0.1,
  amtc: { under65_rate: 0.25, under65_fee_multiple: 4, under65_income_rate: 0.075, senior_rate: 1 / 3, senior_fee_multiple: 3 },
  filing_deadline: { non_provisional: null, provisional: null },
};

const SBC_2025_2026: Bracket[] = [
  { from: 0, to: 95750, base: 0, rate: 0 },
  { from: 95750, to: 365000, base: 0, rate: 0.07 },
  { from: 365000, to: 550000, base: 18848, rate: 0.21 },
  { from: 550000, to: null, base: 57698, rate: 0.27 },
];

const SARS_RATES = 'https://www.sars.gov.za/tax-rates/income-tax/rates-of-tax-for-individuals/';
const SARS_COMPANY = 'https://www.sars.gov.za/tax-rates/income-tax/companies-trusts-and-small-business-corporations-sbc/';
const SARS_VAT = 'https://www.sars.gov.za/types-of-tax/value-added-tax/';
const SARS_PAYE = 'https://www.sars.gov.za/types-of-tax/pay-as-you-earn/';
const SEED_NOTE = 'Seeded by TaxPilot from published SARS tables. Check every figure against the source before verifying.';

type SeedRule = {
  tax_type: string; tax_year: number | null; from: string; to: string | null; params: unknown; ref: string; url: string; note?: string;
};
export const SEED_RULES: SeedRule[] = [
  { tax_type: 'INDIVIDUAL', tax_year: 2025, from: '2024-03-01', to: '2025-02-28', params: INDIVIDUAL_2025_2026,
    ref: 'Income Tax Act 58 of 1962: s 5 rates table, s 6 rebates, s 6A/6B medical credits, s 10(1)(i), s 11F, s 18A', url: SARS_RATES },
  { tax_type: 'INDIVIDUAL', tax_year: 2026, from: '2025-03-01', to: '2026-02-28', params: INDIVIDUAL_2025_2026,
    ref: 'Income Tax Act 58 of 1962: s 5 rates table, s 6 rebates, s 6A/6B medical credits, s 10(1)(i), s 11F, s 18A', url: SARS_RATES },
  { tax_type: 'INDIVIDUAL', tax_year: 2027, from: '2026-03-01', to: '2027-02-28', params: INDIVIDUAL_2025_2026,
    ref: 'Income Tax Act 58 of 1962 as amended by the 2026 Rates and Monetary Amounts Act', url: SARS_RATES,
    note: 'PLACEHOLDER copied from the 2026 year. Replace with the 2027 tables announced in the February 2026 Budget before verifying.' },
  { tax_type: 'COMPANY', tax_year: null, from: '2023-03-31', to: null, params: { rate: 0.27, assessed_loss_cap: { fixed: 1000000, percent: 0.8 } } satisfies CompanyParams,
    ref: 'Income Tax Act: Appendix rates for companies (27% for years of assessment ending on or after 31 March 2023); s 20(1)(a) assessed loss limitation', url: SARS_COMPANY },
  { tax_type: 'SBC', tax_year: 2026, from: '2025-04-01', to: '2026-03-31', params: { brackets: SBC_2025_2026 } satisfies SbcParams,
    ref: 'Income Tax Act s 12E small business corporation rates (years of assessment ending 1 Apr 2025 – 31 Mar 2026)', url: SARS_COMPANY },
  { tax_type: 'VAT', tax_year: null, from: '2018-04-01', to: null,
    params: { standard_rate: 0.15, registration_threshold: 1000000, full_tax_invoice_threshold: 5000 } satisfies VatParams,
    ref: 'Value-Added Tax Act 89 of 1991: s 7(1) standard rate; s 23 registration; s 20 tax invoices', url: SARS_VAT },
  { tax_type: 'PAYE', tax_year: null, from: '2021-06-01', to: null,
    params: { uif_rate_employee: 0.01, uif_rate_employer: 0.01, uif_monthly_ceiling: 17712, sdl_rate: 0.01, sdl_annual_threshold: 500000 } satisfies PayeParams,
    ref: 'Unemployment Insurance Contributions Act 4 of 2002; Skills Development Levies Act 9 of 1999', url: SARS_PAYE },
];

registerSeeder(() => {
  for (const p of PLANS)
    run(
      `INSERT INTO plans (code, name, monthly_price_cents, max_members, monthly_document_limit, max_clients, features) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(code) DO UPDATE SET name=excluded.name, max_members=excluded.max_members, monthly_document_limit=excluded.monthly_document_limit,
         max_clients=excluded.max_clients, features=excluded.features`,
      p.code, p.name, p.price, p.max_members, p.docs, p.clients, JSON.stringify(p.features),
    );
  for (const [code, description, treatment, direction, rate] of TAX_CODES)
    run(
      `INSERT INTO tax_codes (code, description, treatment, direction, rate_bp, effective_from) VALUES (?,?,?,?,?,'2018-04-01')
       ON CONFLICT(code) DO NOTHING`,
      code, description, treatment, direction, rate,
    );
  for (const r of SEED_RULES) {
    const exists = get('SELECT 1 FROM tax_rule_versions WHERE tax_type=? AND tax_year IS ? AND rule_version=1', r.tax_type, r.tax_year);
    if (!exists)
      run(
        `INSERT INTO tax_rule_versions (id, tax_type, tax_year, rule_version, effective_from, effective_to, parameters, legislative_reference, source_url, notes)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        uuid(), r.tax_type, r.tax_year, 1, r.from, r.to, JSON.stringify(r.params), r.ref, r.url, r.note ?? SEED_NOTE,
      );
  }
});
