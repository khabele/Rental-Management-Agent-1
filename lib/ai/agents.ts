// The TaxPilot agent team: a supervisor that talks to the user and delegates to six specialists.
//
// Design rules (from the specification):
//  * Every specialist acts with ctx.agent set, so requireAccess() refuses posting, approving, submitting and
//    organisation/client management whatever tools exist. Agents can only read and create drafts.
//  * Tax is never calculated by the model: tax tools call the deterministic engine and report its results.
//  * Tool results are passed through maskSensitive() before they reach the model (ID and account numbers).
//  * Every delegation is logged in agent_tasks; every draft an agent creates is audited with the agent's name.
import Anthropic from '@anthropic-ai/sdk';
import { all, get, run, uuid, nowISO, UserError } from '../db.ts';
import type { Ctx } from '../access.ts';
import { requireAccess } from '../access.ts';
import { todayISO, addDays, isISODate } from '../dates.ts';
import { MODEL, FALLBACK, anthropic, maskSensitive, friendlyAiError, aiConfigured } from './client.ts';
import * as ledger from '../ledger.ts';
import * as inv from '../invoices.ts';
import * as bank from '../bank.ts';
import * as reports from '../reports.ts';
import * as returns from '../tax/returns.ts';
import * as compliance from '../compliance.ts';
import * as docs from '../documents.ts';
import { getOrganisation } from '../orgs.ts';

type Tool = Anthropic.Beta.BetaTool;
type MessageParam = Anthropic.Beta.BetaMessageParam;
type Input = Record<string, unknown>;
type Effort = 'low' | 'medium' | 'high';

export const AGENTS = ['document', 'bookkeeping', 'reconciliation', 'tax', 'compliance', 'reporting'] as const;
export type AgentName = (typeof AGENTS)[number];

// ---------------------------------------------------------------- schema helpers
function tool(name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = Object.keys(properties)): Tool {
  return { name, description, strict: true, input_schema: { type: 'object', properties, required, additionalProperties: false } } as Tool;
}
const S = (description: string) => ({ type: 'string', description });
const N = (description: string) => ({ type: 'number', description });
const I = (description: string) => ({ type: 'integer', description });
const E = (values: readonly string[], description: string) => ({ type: 'string', enum: values, description });
const OBJ = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

// ---------------------------------------------------------------- value helpers
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const cents = (rands: unknown) => {
  const n = Number(rands);
  if (!Number.isFinite(n)) throw new UserError('Amount must be a number in rand.');
  return Math.round(n * 100);
};
const date = (v: unknown, fallback = todayISO()) => {
  const d = str(v);
  if (!d) return fallback;
  if (!isISODate(d)) throw new UserError(`"${d}" is not a date in YYYY-MM-DD format.`);
  return d;
};
function account(ctx: Ctx, code: unknown) {
  const a = ledger.accountByCode(ctx.orgId, str(code));
  if (!a) throw new UserError(`No account with code "${str(code)}". Use list_accounts to find the right code.`);
  return a;
}

/**
 * Tool results go to the model in rand, not cents. Keys that hold money are converted; counts, ids, rates and
 * confidences are left alone.
 */
const MONEY_KEY = /(amount|total|debit|credit|balance|unexplained|cost|revenue|expense|profit|income|payable|refundable|outstanding|vat|paye|uif|sdl|cash|assets|liabilities|equity|depreciation|result|current|over_|days_|deduction|tax_due|due_amount|inflow|outflow|movement|net|gross|liability|turnover|value)/i;
const NOT_MONEY = /(_id$|^id$|count|_bp$|rate|percent|confidence|number|months|year|period|_at$|date|code|status|kind|type|score|^n$|refs|reference|steps)/i;
function toRands(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map((v) => toRands(v, key));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toRands(v, k)]));
  if (typeof value === 'number' && Number.isInteger(value) && MONEY_KEY.test(key) && !NOT_MONEY.test(key)) return value / 100;
  return value;
}

// ---------------------------------------------------------------- shared context
type Run = { ctx: Ctx; drafts: { kind: string; id: string; label: string }[] };

function orgSummary(ctx: Ctx) {
  const o = getOrganisation(ctx.orgId);
  return {
    name: o.name, entity_type: o.entity_type, vat_registered: !!o.vat_number, vat_period_months: o.vat_period_months,
    financial_year_end_month: o.financial_year_end_month, has_tax_reference: !!o.tax_reference, has_paye_reference: !!o.paye_reference,
    demo_data: !!o.is_demo, today: todayISO(),
  };
}

// ---------------------------------------------------------------- specialist definitions
type Specialist = { title: string; effort: Effort; brief: string; tools: Tool[]; run: (r: Run, name: string, i: Input) => unknown | Promise<unknown> };

const listAccountsTool = tool('list_accounts', 'Chart of accounts: code, name, type, subtype and income-tax treatment.', {});
function listAccountsImpl(ctx: Ctx) {
  return ledger.listAccounts(ctx, { activeOnly: true }).map((a) => ({ code: a.account_code, name: a.account_name, type: a.account_type, subtype: a.subtype, tax_treatment: a.tax_treatment }));
}

const SPECIALISTS: Record<AgentName, Specialist> = {
  // ------------------------------------------------------------ document
  document: {
    title: 'Document Intelligence Agent',
    effort: 'low',
    brief: `You read uploaded documents (invoices, receipts, bank statements, IRP5/IT3 certificates). You can list documents,
read what was extracted from them, and run AI extraction on a document that has not been extracted yet (only if the
organisation has consented). Report each document's type, key fields, confidence and anything missing or unclear.
Flag duplicates and invoices that are missing tax-invoice requirements (supplier VAT number, "tax invoice" wording,
date, number). You never process or archive a document: a person confirms it on the document review screen.`,
    tools: [
      tool('list_documents', 'Uploaded documents with their processing status.', { status: E(['any', 'uploaded', 'extracted', 'needs_review', 'processed', 'archived', 'failed'], 'Status filter') }),
      tool('get_document', 'One document with its latest extraction (fields with confidence) and what it is linked to.', { document_id: S('Document id') }),
      tool('extract_document', 'Run AI extraction on a PDF or image document. Slow; use only when the user asks or the document has no extraction.', { document_id: S('Document id') }),
    ],
    run: async ({ ctx }, name, i) => {
      if (name === 'list_documents') {
        const status = str(i.status);
        return docs.listDocuments(ctx, status === 'any' ? {} : { status }).slice(0, 50).map((d) => ({
          id: d.id, name: d.original_name, type: d.document_type, status: d.processing_status, uploaded: d.upload_date,
        }));
      }
      if (name === 'get_document') {
        const { doc, extraction, linked } = docs.getDocument(ctx, str(i.document_id));
        return {
          id: doc.id, name: doc.original_name, type: doc.document_type, status: doc.processing_status, tax_year: doc.tax_year,
          extraction: extraction ? { source: extraction.source, confidence: extraction.confidence_score, data: JSON.parse(extraction.extracted_data), reviewed: extraction.reviewed_data ? JSON.parse(extraction.reviewed_data) : null } : null,
          linked,
        };
      }
      if (name === 'extract_document') {
        const res = await docs.extractWithAI({ ...ctx, agent: undefined }, str(i.document_id)); // extraction logs its own agent task
        return res;
      }
      throw new UserError(`Unknown tool ${name}`);
    },
  },

  // ------------------------------------------------------------ bookkeeping
  bookkeeping: {
    title: 'Bookkeeping Agent',
    effort: 'medium',
    brief: `You keep double-entry books under South African practice. You can look up accounts and journal entries and
prepare DRAFT journals, invoices and expenses. Drafts only affect the books after a person posts them, which you cannot
do. Choose the most specific account. Use VAT codes: S (standard 15% output), Z (zero-rated), E (exempt), IS (standard
input), IC (capital input), IN (no VAT / non-claimable), NA (outside scope). Only use IS/IC when the business is VAT
registered and a valid tax invoice exists. Fines, penalties, entertainment and private expenses are not deductible -
say so. Never invent amounts or dates: ask if information is missing. Posted entries are corrected by reversal only.`,
    tools: [
      listAccountsTool,
      tool('search_entries', 'Journal entries, newest first.', { status: E(['any', 'draft', 'posted', 'reversed'], 'Status filter'), query: S('Text in description, or empty'), limit: I('Max rows, up to 50') }),
      tool('get_entry', 'One journal entry with its lines.', { entry_id: S('Entry id') }),
      tool('trial_balance', 'Trial balance as at a date.', { as_at: S('YYYY-MM-DD, empty for today') }),
      tool('draft_journal', 'Create a DRAFT journal entry. Debits must equal credits. A person must review and post it.', {
        date: S('YYYY-MM-DD'), description: S('What the entry records'),
        lines: { type: 'array', description: 'At least two lines', items: OBJ({ account_code: S('Account code'), debit: N('Debit in rand, 0 if none'), credit: N('Credit in rand, 0 if none'), description: S('Line note, may be empty'), vat_code: S('VAT code or empty') }) },
      }),
      tool('draft_invoice', 'Create a DRAFT sales or supplier (purchase) invoice with its draft journal. Amounts exclude VAT.', {
        kind: E(['sales', 'purchase'], 'sales = we invoiced a customer; purchase = a supplier invoiced us'),
        party: S('Customer or supplier name'), party_vat_number: S('Their VAT number, or empty'), number: S('Invoice number'),
        date: S('YYYY-MM-DD'), due_date: S('YYYY-MM-DD or empty'), document_id: S('Linked document id, or empty'),
        valid_tax_invoice: { type: 'boolean', description: 'Purchase only: the document meets SARS tax-invoice requirements' },
        lines: { type: 'array', items: OBJ({ description: S('Line description'), account_code: S('Income or expense account code'), vat_code: S('VAT code'), amount_excl: N('Amount excluding VAT in rand') }) },
      }),
      tool('draft_expense', 'Create a DRAFT expense paid immediately (receipt / card slip).', {
        date: S('YYYY-MM-DD'), supplier: S('Supplier, may be empty'), description: S('What was bought'), account_code: S('Expense account code'),
        paid_from_account_code: S('Bank, cash or credit-card account code, e.g. 1000'), amount_incl: N('Total paid including VAT, in rand'),
        vat_code: S('IS, IC, IN or empty for automatic'), document_id: S('Linked document id, or empty'),
      }),
    ],
    run: (r, name, i) => {
      const { ctx } = r;
      switch (name) {
        case 'list_accounts': return listAccountsImpl(ctx);
        case 'search_entries': {
          const status = str(i.status);
          return ledger.listEntries(ctx, { status: status === 'any' ? undefined : status, q: str(i.query) || undefined, limit: Math.min(Number(i.limit) || 20, 50) });
        }
        case 'get_entry': return { entry: ledger.getEntry(ctx, str(i.entry_id)), lines: ledger.entryLines(ctx, str(i.entry_id)) };
        case 'trial_balance': return ledger.trialBalance(ctx, date(i.as_at));
        case 'draft_journal': {
          const lines = (i.lines as Input[]).map((l) => ({
            account_id: account(ctx, l.account_code).id, debit: cents(l.debit), credit: cents(l.credit), description: str(l.description) || null, tax_code: str(l.vat_code) || null,
          }));
          const id = ledger.createDraft(ctx, { date: date(i.date), description: str(i.description), lines });
          r.drafts.push({ kind: 'journal', id, label: str(i.description) });
          return { ok: true, draft_entry_id: id, note: 'Draft created. A person must review and post it.' };
        }
        case 'draft_invoice': {
          const res = inv.createInvoice(ctx, {
            kind: i.kind as 'sales' | 'purchase', party: str(i.party), partyVat: str(i.party_vat_number) || null, number: str(i.number),
            date: date(i.date), dueDate: str(i.due_date) || null, documentId: str(i.document_id) || null, validTaxInvoice: !!i.valid_tax_invoice,
            lines: (i.lines as Input[]).map((l) => ({ description: str(l.description), account_id: account(ctx, l.account_code).id, vat_code: str(l.vat_code) || 'NA', amount_excl: cents(l.amount_excl) })),
          });
          r.drafts.push({ kind: 'invoice', id: res.invoiceId, label: `${i.kind === 'sales' ? 'Sales' : 'Supplier'} invoice ${str(i.number)}` });
          return { ok: true, invoice_id: res.invoiceId, draft_entry_id: res.entryId, note: 'Draft invoice created. It affects the books once a person posts its journal.' };
        }
        case 'draft_expense': {
          const res = inv.createExpense(ctx, {
            date: date(i.date), supplier: str(i.supplier) || null, description: str(i.description), account_id: account(ctx, i.account_code).id,
            paidFromAccountId: account(ctx, i.paid_from_account_code).id, amountIncl: cents(i.amount_incl), vatCode: str(i.vat_code) || null, documentId: str(i.document_id) || null,
          });
          r.drafts.push({ kind: 'journal', id: res.entryId, label: str(i.description) });
          return { ok: true, ...res, note: 'Draft expense created. A person must post it.' };
        }
      }
      throw new UserError(`Unknown tool ${name}`);
    },
  },

  // ------------------------------------------------------------ reconciliation
  reconciliation: {
    title: 'Bank Reconciliation Agent',
    effort: 'medium',
    brief: `You reconcile bank statements to the ledger. You can list bank accounts and imported transactions, see the
match suggestions with their scores, propose how to categorise unmatched transactions (and create a DRAFT entry for one
when the user asks), check the reconciliation summary against a statement balance, and find exceptions (possible
duplicates, unusually large amounts). NEVER propose an adjustment just to make a reconciliation balance: every difference
must be explained by real transactions. You cannot confirm matches or complete reconciliations; a person does that.`,
    tools: [
      listAccountsTool,
      tool('list_bank_accounts', 'Bank accounts with their ledger account code.', {}),
      tool('list_bank_transactions', 'Imported bank transactions for one bank account.', {
        bank_account_id: S('Bank account id'), status: E(['any', 'unmatched', 'suggested', 'matched', 'excluded'], 'Status filter'), from: S('YYYY-MM-DD or empty'), to: S('YYYY-MM-DD or empty'),
      }),
      tool('match_suggestions', 'Possible ledger matches for one bank transaction, plus the account suggested from history.', { transaction_id: S('Bank transaction id') }),
      tool('draft_from_transaction', 'Create a DRAFT journal for an unmatched bank transaction (e.g. bank fees). A person must post it.', {
        transaction_id: S('Bank transaction id'), account_code: S('Expense / income account code'), vat_code: S('VAT code or empty'), description: S('Description, may be empty'),
      }),
      tool('reconciliation_summary', 'Ledger vs statement balance with the reconciling items and any unexplained difference.', {
        bank_account_id: S('Bank account id'), as_at: S('YYYY-MM-DD'), statement_balance: N('Closing balance on the statement in rand'),
      }),
      tool('bank_exceptions', 'Possible duplicate and unusually large bank transactions in the last 120 days.', {}),
    ],
    run: (r, name, i) => {
      const { ctx } = r;
      switch (name) {
        case 'list_accounts': return listAccountsImpl(ctx);
        case 'list_bank_accounts': return bank.listBankAccounts(ctx);
        case 'list_bank_transactions': {
          const status = str(i.status);
          return bank.listTransactions(ctx, str(i.bank_account_id), { status: status === 'any' ? undefined : status, from: str(i.from) || undefined, to: str(i.to) || undefined }).slice(0, 100);
        }
        case 'match_suggestions': return bank.suggestionsFor(ctx, str(i.transaction_id));
        case 'draft_from_transaction': {
          const id = bank.categorise(ctx, str(i.transaction_id), { account_id: account(ctx, i.account_code).id, vat_code: str(i.vat_code) || null, description: str(i.description) || undefined });
          r.drafts.push({ kind: 'journal', id, label: str(i.description) || 'Bank transaction' });
          return { ok: true, draft_entry_id: id, note: 'Draft created and linked to the bank line. It is matched once a person posts it.' };
        }
        case 'reconciliation_summary': return bank.reconciliationSummary(ctx, str(i.bank_account_id), date(i.as_at), cents(i.statement_balance));
        case 'bank_exceptions': return bank.bankExceptions(ctx);
      }
      throw new UserError(`Unknown tool ${name}`);
    },
  },

  // ------------------------------------------------------------ tax
  tax: {
    title: 'Tax Agent',
    effort: 'medium',
    brief: `You prepare South African tax returns (ITR12, ITR14, IRP6, VAT201, EMP201, EMP501) using the app's
deterministic tax engine. You NEVER calculate tax yourself: create or refresh a return draft and report the engine's
figures, the rule version used (and whether it is verified), its assumptions, warnings and validation errors. Explain
each figure in plain language and cite the source (ledger, certificate, user entry). You cannot approve or submit
returns, and nothing is submitted to SARS by this app: an authorised person approves in the app and files on SARS
eFiling themselves. If a rule version is unverified or a placeholder, say clearly that the figures are provisional.`,
    tools: [
      tool('list_returns', 'Tax returns with status, period, due date and result.', { type: E(['any', 'ITR12', 'ITR14', 'IRP6', 'VAT201', 'EMP201', 'EMP501'], 'Return type') }),
      tool('get_return', 'Full return: inputs and their sources, engine calculation steps, fields, rule version, validation errors and warnings.', { return_id: S('Return id') }),
      tool('create_return_draft', 'Create a DRAFT return for a period, gather its inputs from the books and calculate it with the engine.', {
        type: E(['ITR12', 'ITR14', 'IRP6', 'VAT201', 'EMP201', 'EMP501'], 'Return type'),
        tax_year: I('Year of assessment (ending year), or 0 when not applicable'),
        month: S('YYYY-MM: last month of a VAT period or the EMP201 month; empty otherwise'),
        provisional_period: I('IRP6 period 1 or 2; 0 otherwise'),
        emp501: E(['none', 'interim', 'annual'], 'EMP501 reconciliation; none otherwise'),
      }),
      tool('refresh_return', 'Re-gather a draft return\'s inputs from the latest books and recalculate (a person must then confirm the inputs).', { return_id: S('Return id') }),
      tool('tax_rules', 'Tax rule versions in use: tax type, effective dates, verified or not, source reference.', {}),
    ],
    run: ({ ctx }, name, i) => {
      switch (name) {
        case 'list_returns': {
          const type = str(i.type);
          return returns.listReturns(ctx, type === 'any' ? {} : { type }).map((x) => ({
            id: x.id, type: x.tax_type, period: x.tax_period, tax_year: x.tax_year, status: x.status, due_date: x.due_date, result: x.result ? JSON.parse(x.result) : null,
          }));
        }
        case 'get_return': {
          const d = returns.returnDetail(ctx, str(i.return_id));
          return { ...d, validation: returns.validate(ctx, str(i.return_id)) };
        }
        case 'create_return_draft': {
          const id = returns.createReturn(ctx, {
            type: str(i.type), taxYear: Number(i.tax_year) || undefined, month: str(i.month) || undefined,
            provisionalPeriod: Number(i.provisional_period) || undefined, emp501: i.emp501 === 'none' ? undefined : (i.emp501 as 'interim' | 'annual'),
          });
          return { ok: true, return_id: id, detail: returns.returnDetail(ctx, id), validation: returns.validate(ctx, id) };
        }
        case 'refresh_return': {
          returns.refreshInputs(ctx, str(i.return_id));
          return { ok: true, detail: returns.returnDetail(ctx, str(i.return_id)), validation: returns.validate(ctx, str(i.return_id)) };
        }
        case 'tax_rules':
          requireAccess(ctx, 'view');
          return returns.listRuleVersions().map((v) => ({ id: v.id, tax_type: v.tax_type, tax_year: v.tax_year, effective_from: v.effective_from, effective_to: v.effective_to, status: v.verification_status, legislation: v.legislative_reference, source_url: v.source_url, notes: v.notes }));
      }
      throw new UserError(`Unknown tool ${name}`);
    },
  },

  // ------------------------------------------------------------ compliance
  compliance: {
    title: 'Compliance & Financial Intelligence Agent',
    effort: 'low',
    brief: `You monitor tax compliance and the financial health of the business: upcoming and overdue SARS deadlines,
returns waiting for action, outstanding documents and reconciliations, missing tax references, the VAT registration
threshold, unpaid tax and open assessments, plus trends, unusual movements and cash available for tax. Rank issues by
urgency and give the concrete next step for each. Label every insight as a fact (from records), an estimate or an
assumption. You can save a recommendation for the team to review.`,
    tools: [
      tool('compliance_checks', 'All current compliance issues with severity and where to fix them.', {}),
      tool('deadlines', 'Tax deadlines in a date range.', { from: S('YYYY-MM-DD or empty'), to: S('YYYY-MM-DD or empty') }),
      tool('financial_insights', 'Computed insights: expense trends, deposits without invoices, possible capital items, cash vs tax due, provisional tax drift.', {}),
      tool('open_recommendations', 'Recommendations already waiting for review.', {}),
      tool('save_recommendation', 'Save a recommendation for a person to accept or dismiss.', {
        kind: S('Short category, e.g. vat_registration, cash_flow'), recommendation: S('The recommendation, one or two sentences'),
        basis: E(['fact', 'estimate', 'assumption'], 'What it rests on'), confidence: N('0 to 1'),
      }),
    ],
    run: ({ ctx }, name, i) => {
      switch (name) {
        case 'compliance_checks': return compliance.complianceChecks(ctx);
        case 'deadlines': return compliance.listDeadlines(ctx, { from: str(i.from) || undefined, to: str(i.to) || undefined });
        case 'financial_insights': return compliance.financialInsights(ctx);
        case 'open_recommendations': return compliance.listRecommendations(ctx);
        case 'save_recommendation': {
          requireAccess(ctx, 'view');
          const text = str(i.recommendation);
          if (!text) throw new UserError('Write the recommendation.');
          const id = uuid();
          run(`INSERT INTO agent_recommendations (id, organisation_id, source, kind, recommendation, basis, confidence, dedupe_key) VALUES (?,?,?,?,?,?,?,?)
               ON CONFLICT(organisation_id, dedupe_key) DO NOTHING`,
            id, ctx.orgId, 'compliance', str(i.kind) || 'general', text, str(i.basis) || 'assumption', Math.max(0, Math.min(1, Number(i.confidence) || 0)), `agent:${str(i.kind)}:${text.slice(0, 80)}`);
          return { ok: true };
        }
      }
      throw new UserError(`Unknown tool ${name}`);
    },
  },

  // ------------------------------------------------------------ reporting
  reporting: {
    title: 'Financial Reporting Agent',
    effort: 'low',
    brief: `You produce and explain financial reports from posted entries only: income statement, balance sheet, cash
flow (direct method), aged receivables and payables, and monthly performance. Explain what changed and why in plain
language for a business owner, and point out anything unusual. Note that draft entries are excluded.`,
    tools: [
      tool('income_statement', 'Income statement for a period.', { from: S('YYYY-MM-DD'), to: S('YYYY-MM-DD') }),
      tool('balance_sheet', 'Balance sheet as at a date.', { as_at: S('YYYY-MM-DD') }),
      tool('cash_flow', 'Cash flow statement (direct method) for a period.', { from: S('YYYY-MM-DD'), to: S('YYYY-MM-DD') }),
      tool('aged_balances', 'Aged receivables (sales) or payables (purchase) by bucket.', { kind: E(['sales', 'purchase'], 'Receivables or payables') }),
      tool('monthly_performance', 'Revenue, expenses and profit per month.', { months: I('Number of months, up to 24') }),
    ],
    run: ({ ctx }, name, i) => {
      switch (name) {
        case 'income_statement': return reports.incomeStatement(ctx, date(i.from, addDays(todayISO(), -365)), date(i.to));
        case 'balance_sheet': return reports.balanceSheet(ctx, date(i.as_at));
        case 'cash_flow': return reports.cashFlow(ctx, date(i.from, addDays(todayISO(), -365)), date(i.to));
        case 'aged_balances': return inv.aged(ctx, i.kind === 'purchase' ? 'purchase' : 'sales');
        case 'monthly_performance': return reports.monthlyPerformance(ctx, Math.min(Math.max(Number(i.months) || 12, 1), 24));
      }
      throw new UserError(`Unknown tool ${name}`);
    },
  },
};

// ---------------------------------------------------------------- tool loop
const GROUND_RULES = `Ground rules for everyone on the TaxPilot team:
- Use tools for every fact. Never invent figures, dates, references or SARS outcomes.
- All money in tool results and tool inputs is in South African rand.
- You may read, analyse and prepare drafts. You can never post journals, approve or submit returns, sign declarations,
  change banking details or tax references, or delete records. Tools that would do so are refused. Tell the user which
  person (owner, accountant or registered tax practitioner) must do it, and where in the app.
- This app does not submit anything to SARS and never asks for SARS eFiling usernames, passwords or OTPs. If a user
  offers credentials, tell them not to share them.
- Distinguish facts from records, estimates and assumptions. If information is missing, say what is needed.
- If the data is marked as demo data, say the figures are not real taxpayer records.`;

async function loop(opts: {
  system: string; tools: Tool[]; messages: MessageParam[]; effort: Effort; maxSteps: number;
  exec: (name: string, input: Input) => Promise<unknown>;
}): Promise<{ text: string; stop: string }> {
  const { messages } = opts;
  for (let step = 0; step < opts.maxSteps; step++) {
    const stream = anthropic().beta.messages.stream({
      model: MODEL,
      max_tokens: 32000,
      system: opts.system,
      tools: opts.tools,
      messages,
      thinking: { type: 'adaptive' },
      output_config: { effort: opts.effort },
      cache_control: { type: 'ephemeral' },
      ...FALLBACK,
    });
    const response = await stream.finalMessage();
    messages.push({ role: 'assistant', content: response.content as Anthropic.Beta.BetaContentBlockParam[] });
    if (response.stop_reason === 'refusal') return { text: "I can't help with that request.", stop: 'refusal' };
    if (response.stop_reason === 'pause_turn') continue;
    if (response.stop_reason !== 'tool_use') {
      const text = response.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
      return { text: (text || 'Done.') + (response.stop_reason === 'max_tokens' ? '\n\n(Reply cut short - ask me to continue.)' : ''), stop: response.stop_reason ?? 'end_turn' };
    }
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== 'tool_use') continue;
      try {
        const out = await opts.exec(block.name, (block.input ?? {}) as Input);
        results.push({ type: 'tool_result', tool_use_id: block.id, content: maskSensitive(JSON.stringify(toRands(out ?? { ok: true }))) });
      } catch (e) {
        const msg = e instanceof UserError ? e.message : 'Internal error while running this tool.';
        if (!(e instanceof UserError)) console.error('agent tool error', block.name, e);
        results.push({ type: 'tool_result', tool_use_id: block.id, content: msg, is_error: true });
      }
    }
    messages.push({ role: 'user', content: results });
  }
  return { text: 'I stopped after many steps. Please narrow the request.', stop: 'max_steps' };
}

/** Run one specialist on a task. Logged in agent_tasks. */
export async function runSpecialist(r: Run, agent: AgentName, task: string): Promise<string> {
  const spec = SPECIALISTS[agent];
  if (!spec) throw new UserError(`Unknown agent ${agent}.`);
  const ctx: Ctx = { ...r.ctx, agent };
  requireAccess(ctx, 'view');
  const taskId = uuid();
  run('INSERT INTO agent_tasks (id, organisation_id, user_id, agent, task_type, input_reference) VALUES (?,?,?,?,?,?)', taskId, ctx.orgId, ctx.userId, agent, 'delegated', task.slice(0, 500));
  const system = `You are the ${spec.title} in TaxPilot SA, an AI bookkeeping and tax compliance assistant for South African
businesses, individuals and accounting practices. The supervisor agent has delegated a task to you.

${spec.brief}

${GROUND_RULES}

Finish with a concise report for the supervisor: findings, figures with their source, drafts you created (with ids),
open questions, and what a person needs to do next.`;
  try {
    const out = await loop({
      system, tools: spec.tools, effort: spec.effort, maxSteps: 10,
      messages: [{ role: 'user', content: `Organisation: ${JSON.stringify(orgSummary(ctx))}\n\nTask: ${task}` }],
      exec: async (name, input) => spec.run({ ...r, ctx }, name, input),
    });
    run("UPDATE agent_tasks SET status='completed', result=?, completed_at=? WHERE id=?", JSON.stringify({ report: out.text.slice(0, 4000), stop: out.stop }), nowISO(), taskId);
    return out.text;
  } catch (e) {
    run("UPDATE agent_tasks SET status='failed', result=?, completed_at=? WHERE id=?", JSON.stringify({ error: friendlyAiError(e) }), nowISO(), taskId);
    throw e;
  }
}

// ---------------------------------------------------------------- supervisor
const SUPERVISOR_TOOLS: Tool[] = [
  tool('organisation_overview', 'Organisation profile, open compliance issues and key balances. Cheap - use it to orient yourself.', {}),
  tool('delegate', `Give a task to a specialist agent and get its report. Specialists:
- document: read uploaded documents and extractions, run AI extraction, flag missing tax-invoice details.
- bookkeeping: accounts, journals, trial balance; prepares DRAFT journals, invoices and expenses.
- reconciliation: bank transactions, match suggestions, reconciliation summaries, exceptions; drafts entries for bank lines.
- tax: prepares and explains returns using the deterministic engine (ITR12, ITR14, IRP6, VAT201, EMP201, EMP501).
- compliance: deadlines, compliance issues, financial intelligence insights, recommendations.
- reporting: income statement, balance sheet, cash flow, aged balances, monthly performance.
Write a self-contained task with all details from the conversation (dates, amounts, ids). Several delegations may run in one turn.`, {
    agent: E(AGENTS, 'Specialist'), task: S('The task, with every detail the specialist needs'),
  }),
];

const SUPERVISOR_SYSTEM = `You are TaxPilot, the supervisor of a team of AI specialists that help South African business
owners, individuals and accounting practices with bookkeeping, bank reconciliation, financial reporting and SARS tax
compliance. You talk to the user, decide which specialists to involve, delegate clear tasks, and combine their reports
into one answer.

${GROUND_RULES}

How to answer:
- For quick orientation use organisation_overview; for anything specific, delegate to the right specialist(s).
- Present results for a non-accountant: short sections, small tables, amounts as "R 1 234.56".
- When a specialist created drafts, say so and that a person must review and post them (Bookkeeping > Journals or the
  relevant screen). For returns, say it needs confirmation of inputs and approval under Tax.
- Say plainly when figures are provisional (unverified tax rules, unreconciled bank, unreviewed documents).
- Do not give definitive legal advice on uncertain tax positions; recommend a registered tax practitioner.`;

export type AssistantReply = { conversationId: string; reply: string; drafts: Run['drafts']; agents: string[] };

function loadConversation(ctx: Ctx, id: string | undefined): { id: string; messages: MessageParam[] } {
  if (id) {
    const row = get<{ messages: string }>('SELECT messages FROM conversations WHERE id=? AND user_id=? AND organisation_id=?', id, ctx.userId, ctx.orgId);
    if (row) return { id, messages: JSON.parse(row.messages) };
  }
  const newId = uuid();
  run('INSERT INTO conversations (id, user_id, organisation_id) VALUES (?,?,?)', newId, ctx.userId, ctx.orgId);
  return { id: newId, messages: [] };
}

export function conversationHistory(ctx: Ctx, id: string): { role: 'user' | 'assistant'; text: string }[] {
  const row = get<{ messages: string }>('SELECT messages FROM conversations WHERE id=? AND user_id=? AND organisation_id=?', id, ctx.userId, ctx.orgId);
  if (!row) return [];
  const out: { role: 'user' | 'assistant'; text: string }[] = [];
  for (const m of JSON.parse(row.messages) as MessageParam[]) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const text = typeof m.content === 'string' ? m.content
      : (m.content ?? []).filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n');
    if (text.trim()) out.push({ role: m.role, text });
  }
  return out;
}

export function latestConversation(ctx: Ctx): string | null {
  return get<{ id: string }>('SELECT id FROM conversations WHERE user_id=? AND organisation_id=? ORDER BY updated_at DESC LIMIT 1', ctx.userId, ctx.orgId)?.id ?? null;
}

export async function chat(ctx: Ctx, conversationId: string | undefined, userText: string): Promise<AssistantReply> {
  requireAccess(ctx, 'view');
  if (!aiConfigured()) throw new UserError('The AI assistant is not configured. Set ANTHROPIC_API_KEY on the server.');
  const text = userText.trim().slice(0, 8000);
  if (!text) throw new UserError('Type a message.');
  const convo = loadConversation(ctx, conversationId);
  // Keep the stored history bounded: drop the oldest complete exchanges (never split a tool_use from its result).
  while (convo.messages.length > 60) {
    const nextUser = convo.messages.findIndex((m, idx) => idx > 0 && m.role === 'user' && typeof m.content === 'string');
    if (nextUser <= 0) break;
    convo.messages.splice(0, nextUser);
  }
  convo.messages.push({ role: 'user', content: maskSensitive(text) });
  const r: Run = { ctx, drafts: [] };
  const used = new Set<string>();
  const out = await loop({
    system: SUPERVISOR_SYSTEM, tools: SUPERVISOR_TOOLS, messages: convo.messages, effort: 'medium', maxSteps: 8,
    exec: async (name, input) => {
      if (name === 'organisation_overview') {
        return {
          organisation: orgSummary(ctx),
          compliance: compliance.complianceChecks(ctx).slice(0, 15),
          cash_at_bank: reports.cashBalance(ctx.orgId, todayISO()),
          draft_entries: all<{ n: number }>("SELECT COUNT(*) AS n FROM journal_entries WHERE organisation_id=? AND status='draft'", ctx.orgId)[0].n,
        };
      }
      if (name === 'delegate') {
        const agent = input.agent as AgentName;
        used.add(agent);
        return { report: await runSpecialist(r, agent, str(input.task)) };
      }
      throw new UserError(`Unknown tool ${name}`);
    },
  });
  run('UPDATE conversations SET messages=?, updated_at=? WHERE id=?', JSON.stringify(convo.messages), nowISO(), convo.id);
  return { conversationId: convo.id, reply: out.text, drafts: r.drafts, agents: [...used] };
}

/** Run a specialist tool directly (used by tests): same permission checks and rand conversion as in a conversation. */
export async function runAgentTool(ctx: Ctx, agent: AgentName, name: string, input: Input) {
  const r: Run = { ctx: { ...ctx, agent }, drafts: [] };
  return { result: toRands(await SPECIALISTS[agent].run(r, name, input)), drafts: r.drafts };
}
