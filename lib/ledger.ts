// Double-entry ledger: chart of accounts, draft → posted journal entries, reversals, balances and trial balance.
import { all, get, run, tx, uuid, UserError } from './db.ts';
import { audit } from './audit.ts';
import { ownedRow, requireAccess, type Ctx } from './access.ts';
import { isISODate } from './dates.ts';
import { TAX_CODES } from './reference.ts';

export type Account = {
  id: string; organisation_id: string; account_code: string; account_name: string;
  account_type: 'asset' | 'liability' | 'equity' | 'income' | 'expense'; subtype: string | null; tax_treatment: string; is_system: number; active: number;
};
export type LineInput = { account_id: string; debit?: number; credit?: number; description?: string | null; tax_code?: string | null };
export type Entry = {
  id: string; organisation_id: string; entry_number: number; entry_date: string; description: string; source: string; source_reference: string | null;
  status: 'draft' | 'posted' | 'reversed' | 'discarded'; created_by: string | null; created_by_agent: string | null; posted_by: string | null; posted_at: string | null;
  reverses_entry_id: string | null; reversed_by_entry_id: string | null; created_at: string;
};
export type Line = { id: string; journal_entry_id: string; account_id: string; description: string | null; debit: number; credit: number; tax_code: string | null; line_no: number };

const TAX_CODE_SET = new Set<string>(TAX_CODES.map((t) => t[0]));
const actor = (ctx: Ctx) => (ctx.agent ? 'agent' : 'user') as 'agent' | 'user';

// ---------------------------------------------------------------- pure validation (unit tested)
export function validateLines(lines: LineInput[]): string[] {
  const errors: string[] = [];
  if (lines.length < 2) errors.push('A journal entry needs at least two lines.');
  let dr = 0, cr = 0;
  lines.forEach((l, i) => {
    const d = l.debit ?? 0, c = l.credit ?? 0;
    if (!Number.isInteger(d) || !Number.isInteger(c) || d < 0 || c < 0) errors.push(`Line ${i + 1}: amounts must be positive.`);
    if (d > 0 && c > 0) errors.push(`Line ${i + 1}: a line can have a debit or a credit, not both.`);
    if (d === 0 && c === 0) errors.push(`Line ${i + 1}: enter a debit or a credit.`);
    if (!l.account_id) errors.push(`Line ${i + 1}: choose an account.`);
    if (l.tax_code && !TAX_CODE_SET.has(l.tax_code)) errors.push(`Line ${i + 1}: unknown VAT code ${l.tax_code}.`);
    dr += d; cr += c;
  });
  if (dr !== cr) errors.push(`Debits (${(dr / 100).toFixed(2)}) must equal credits (${(cr / 100).toFixed(2)}).`);
  return errors;
}

/** Lines of the reversing entry: every debit becomes a credit and vice versa. */
export function reverseLines(lines: LineInput[]): LineInput[] {
  return lines.map((l) => ({ ...l, debit: l.credit ?? 0, credit: l.debit ?? 0 }));
}

// ---------------------------------------------------------------- accounts
export function listAccounts(ctx: Ctx, opts: { activeOnly?: boolean } = {}) {
  requireAccess(ctx, 'view');
  return all<Account>(`SELECT * FROM chart_of_accounts WHERE organisation_id=? ${opts.activeOnly ? 'AND active=1' : ''} ORDER BY account_code`, ctx.orgId);
}
export function accountByCode(orgId: string, code: string) {
  return get<Account>('SELECT * FROM chart_of_accounts WHERE organisation_id=? AND account_code=?', orgId, code);
}
export function accountBySubtype(orgId: string, subtype: string) {
  return get<Account>('SELECT * FROM chart_of_accounts WHERE organisation_id=? AND subtype=? AND active=1 ORDER BY account_code LIMIT 1', orgId, subtype);
}
export function requireAccount(ctx: Ctx, id: string): Account {
  return ownedRow<Account>('chart_of_accounts', id, ctx.orgId, 'Account');
}

export function createAccount(ctx: Ctx, input: { code: string; name: string; type: string; subtype?: string; tax_treatment?: string }) {
  requireAccess(ctx, 'post');
  const code = input.code.trim(), name = input.name.trim();
  if (!/^\d{3,6}(\.\d{1,3})?$/.test(code)) throw new UserError('Account codes are 3–6 digits, e.g. 6230.');
  if (name.length < 2) throw new UserError('Enter the account name.');
  if (!['asset', 'liability', 'equity', 'income', 'expense'].includes(input.type)) throw new UserError('Choose the account type.');
  const treatment = input.tax_treatment || (input.type === 'expense' ? 'review' : 'not_applicable');
  if (!['deductible', 'non_deductible', 'capital', 'review', 'not_applicable'].includes(treatment)) throw new UserError('Choose a tax treatment.');
  if (accountByCode(ctx.orgId, code)) throw new UserError(`Account ${code} already exists.`);
  const id = uuid();
  run('INSERT INTO chart_of_accounts (id, organisation_id, account_code, account_name, account_type, subtype, tax_treatment) VALUES (?,?,?,?,?,?,?)',
    id, ctx.orgId, code, name, input.type, input.subtype?.trim() || null, treatment);
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'account.created', resourceType: 'account', resourceId: id, metadata: { code, name } });
  return id;
}

export function updateAccount(ctx: Ctx, id: string, input: { name: string; tax_treatment: string; active: boolean }) {
  requireAccess(ctx, 'post');
  const acc = requireAccount(ctx, id);
  if (!input.active && acc.is_system && acc.subtype && ['bank', 'receivable', 'payable', 'vat_input', 'vat_output', 'retained_earnings'].includes(acc.subtype))
    throw new UserError('This control account is required and cannot be deactivated.');
  run('UPDATE chart_of_accounts SET account_name=?, tax_treatment=?, active=? WHERE id=?', input.name.trim() || acc.account_name, input.tax_treatment, input.active ? 1 : 0, id);
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'account.updated', resourceType: 'account', resourceId: id, metadata: { before: acc, after: input } });
}

// ---------------------------------------------------------------- journal entries
export function createDraft(ctx: Ctx, input: {
  date: string; description: string; lines: LineInput[]; source?: string; sourceReference?: string | null;
}): string {
  requireAccess(ctx, 'capture');
  if (!isISODate(input.date)) throw new UserError('Enter a valid date.');
  const description = input.description.trim();
  if (!description) throw new UserError('Enter a description.');
  const lines = input.lines.filter((l) => (l.debit ?? 0) > 0 || (l.credit ?? 0) > 0);
  const errors = validateLines(lines);
  if (errors.length) throw new UserError(errors.join(' '));
  for (const l of lines) {
    const acc = requireAccount(ctx, l.account_id);
    if (!acc.active) throw new UserError(`Account ${acc.account_code} is inactive.`);
  }
  return tx(() => {
    const id = uuid();
    const n = (get<{ n: number }>('SELECT COALESCE(MAX(entry_number),0)+1 AS n FROM journal_entries WHERE organisation_id=?', ctx.orgId)!.n);
    run(
      `INSERT INTO journal_entries (id, organisation_id, entry_number, entry_date, description, source, source_reference, created_by, created_by_agent)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      id, ctx.orgId, n, input.date, description, input.source ?? (ctx.agent ? 'agent' : 'manual'), input.sourceReference ?? null, ctx.userId, ctx.agent ?? null,
    );
    lines.forEach((l, i) =>
      run('INSERT INTO journal_lines (id, journal_entry_id, account_id, description, debit, credit, tax_code, line_no) VALUES (?,?,?,?,?,?,?,?)',
        uuid(), id, l.account_id, l.description?.trim() || null, l.debit ?? 0, l.credit ?? 0, l.tax_code || null, i));
    audit({ orgId: ctx.orgId, userId: ctx.userId, actor: actor(ctx), action: 'journal.draft_created', resourceType: 'journal_entry', resourceId: id,
      metadata: { number: n, agent: ctx.agent, total: lines.reduce((s, l) => s + (l.debit ?? 0), 0) } });
    return id;
  });
}

export function updateDraft(ctx: Ctx, id: string, input: { date: string; description: string; lines: LineInput[] }) {
  requireAccess(ctx, 'capture');
  const e = getEntry(ctx, id);
  if (e.status !== 'draft') throw new UserError('Only draft entries can be edited. Posted entries are corrected with a reversal.');
  if (!isISODate(input.date)) throw new UserError('Enter a valid date.');
  const lines = input.lines.filter((l) => (l.debit ?? 0) > 0 || (l.credit ?? 0) > 0);
  const errors = validateLines(lines);
  if (errors.length) throw new UserError(errors.join(' '));
  for (const l of lines) requireAccount(ctx, l.account_id);
  tx(() => {
    run('UPDATE journal_entries SET entry_date=?, description=? WHERE id=?', input.date, input.description.trim() || e.description, id);
    run('DELETE FROM journal_lines WHERE journal_entry_id=?', id);
    lines.forEach((l, i) =>
      run('INSERT INTO journal_lines (id, journal_entry_id, account_id, description, debit, credit, tax_code, line_no) VALUES (?,?,?,?,?,?,?,?)',
        uuid(), id, l.account_id, l.description?.trim() || null, l.debit ?? 0, l.credit ?? 0, l.tax_code || null, i));
    audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'journal.draft_updated', resourceType: 'journal_entry', resourceId: id });
  });
}

export function getEntry(ctx: Ctx, id: string): Entry {
  requireAccess(ctx, 'view');
  return ownedRow<Entry>('journal_entries', id, ctx.orgId, 'Journal entry');
}
export function entryLines(ctx: Ctx, id: string) {
  getEntry(ctx, id);
  return all<Line & { account_code: string; account_name: string; account_type: string }>(
    `SELECT l.*, a.account_code, a.account_name, a.account_type FROM journal_lines l JOIN chart_of_accounts a ON a.id=l.account_id
      WHERE l.journal_entry_id=? ORDER BY l.line_no`, id);
}

/** Approve and post a draft. Requires the 'post' permission – never available to the AI. */
export function postEntry(ctx: Ctx, id: string, comments?: string) {
  const access = requireAccess(ctx, 'post');
  const e = getEntry(ctx, id);
  if (e.status !== 'draft') throw new UserError('Only draft entries can be posted.');
  const lines = entryLines(ctx, id);
  const errors = validateLines(lines);
  if (errors.length) throw new UserError(errors.join(' '));
  tx(() => {
    const now = new Date().toISOString();
    run("UPDATE journal_entries SET status='posted', posted_by=?, posted_at=? WHERE id=?", ctx.userId, now, id);
    run(`INSERT INTO approval_records (id, organisation_id, resource_type, resource_id, approver_id, approver_role, decision, comments)
         VALUES (?,?,?,?,?,?,'approved',?)`, uuid(), ctx.orgId, 'journal_entry', id, ctx.userId, access.roles.join(','), comments?.trim() || null);
    audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'journal.posted', resourceType: 'journal_entry', resourceId: id, metadata: { number: e.entry_number } });
    afterPost(ctx, id);
  });
}

/** Hooks run inside the posting transaction (e.g. confirm bank matches awaiting this entry). */
const postHooks: ((ctx: Ctx, entryId: string) => void)[] = [];
export function onPosted(fn: (ctx: Ctx, entryId: string) => void) { postHooks.push(fn); }
function afterPost(ctx: Ctx, id: string) { for (const h of postHooks) h(ctx, id); }
const discardHooks: ((ctx: Ctx, entryId: string) => void)[] = [];
export function onDiscarded(fn: (ctx: Ctx, entryId: string) => void) { discardHooks.push(fn); }

export function discardDraft(ctx: Ctx, id: string) {
  requireAccess(ctx, 'capture');
  const e = getEntry(ctx, id);
  if (e.status !== 'draft') throw new UserError('Only drafts can be discarded.');
  tx(() => {
    run("UPDATE journal_entries SET status='discarded' WHERE id=?", id);
    for (const h of discardHooks) h(ctx, id);
  });
  audit({ orgId: ctx.orgId, userId: ctx.userId, actor: actor(ctx), action: 'journal.draft_discarded', resourceType: 'journal_entry', resourceId: id });
}

/** Correct a posted entry by posting an equal and opposite entry. The original is never altered. */
export function reverseEntry(ctx: Ctx, id: string, date: string, reason: string): string {
  requireAccess(ctx, 'post');
  const e = getEntry(ctx, id);
  if (e.status !== 'posted') throw new UserError('Only posted entries can be reversed.');
  if (e.reverses_entry_id) throw new UserError('This entry is itself a reversal.');
  if (!reason.trim()) throw new UserError('Give a reason for the reversal.');
  if (!isISODate(date) || date < e.entry_date) throw new UserError('The reversal date must be on or after the original entry date.');
  const lines = entryLines(ctx, id);
  return tx(() => {
    const revId = createDraft(ctx, {
      date, description: `Reversal of #${e.entry_number}: ${reason.trim()}`, source: 'reversal', sourceReference: e.id,
      lines: reverseLines(lines.map((l) => ({ account_id: l.account_id, debit: l.debit, credit: l.credit, description: l.description, tax_code: l.tax_code }))),
    });
    run('UPDATE journal_entries SET reverses_entry_id=? WHERE id=?', id, revId);
    postEntry(ctx, revId, `Reversal: ${reason.trim()}`);
    run("UPDATE journal_entries SET status='reversed', reversed_by_entry_id=? WHERE id=?", revId, id);
    audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'journal.reversed', resourceType: 'journal_entry', resourceId: id, metadata: { reversal: revId, reason } });
    return revId;
  });
}

export function listEntries(ctx: Ctx, f: { status?: string; q?: string; from?: string; to?: string; limit?: number; offset?: number } = {}) {
  requireAccess(ctx, 'view');
  const where = ['e.organisation_id=?'];
  const params: (string | number)[] = [ctx.orgId];
  if (f.status && f.status !== 'all') { where.push('e.status=?'); params.push(f.status); }
  else where.push("e.status!='discarded'");
  if (f.q) { where.push('(e.description LIKE ? OR CAST(e.entry_number AS TEXT)=?)'); params.push(`%${f.q}%`, f.q); }
  if (f.from) { where.push('e.entry_date>=?'); params.push(f.from); }
  if (f.to) { where.push('e.entry_date<=?'); params.push(f.to); }
  const rows = all<Entry & { total: number; created_by_name: string | null }>(
    `SELECT e.*, (SELECT SUM(debit) FROM journal_lines WHERE journal_entry_id=e.id) AS total, p.full_name AS created_by_name
       FROM journal_entries e LEFT JOIN profiles p ON p.id=e.created_by
      WHERE ${where.join(' AND ')} ORDER BY e.entry_date DESC, e.entry_number DESC LIMIT ? OFFSET ?`,
    ...params, Math.min(f.limit ?? 50, 500), f.offset ?? 0);
  const count = get<{ n: number }>(`SELECT COUNT(*) AS n FROM journal_entries e WHERE ${where.join(' AND ')}`, ...params)!.n;
  return { rows, count };
}

// ---------------------------------------------------------------- balances
export type Balance = { account_id: string; account_code: string; account_name: string; account_type: Account['account_type']; subtype: string | null; tax_treatment: string; debit: number; credit: number; balance: number };

/** Posted movements per account within [from, to] (inclusive). balance = debit − credit. */
export function balances(orgId: string, opts: { from?: string | null; to?: string | null } = {}): Balance[] {
  return all<Balance>(
    `SELECT a.id AS account_id, a.account_code, a.account_name, a.account_type, a.subtype, a.tax_treatment,
            COALESCE(SUM(l.debit),0) AS debit, COALESCE(SUM(l.credit),0) AS credit, COALESCE(SUM(l.debit),0)-COALESCE(SUM(l.credit),0) AS balance
       FROM chart_of_accounts a
       LEFT JOIN (journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id AND e.status IN ('posted','reversed')
                  AND (? IS NULL OR e.entry_date>=?) AND (? IS NULL OR e.entry_date<=?)) ON l.account_id=a.id
      WHERE a.organisation_id=? GROUP BY a.id ORDER BY a.account_code`,
    opts.from ?? null, opts.from ?? null, opts.to ?? null, opts.to ?? null, orgId);
}

export function trialBalance(ctx: Ctx, asAt: string) {
  requireAccess(ctx, 'view');
  const rows = balances(ctx.orgId, { to: asAt }).filter((b) => b.debit || b.credit);
  const totalDebit = rows.reduce((s, r) => s + Math.max(r.balance, 0), 0);
  const totalCredit = rows.reduce((s, r) => s + Math.max(-r.balance, 0), 0);
  return { rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit };
}

export function generalLedger(ctx: Ctx, accountId: string, from: string, to: string) {
  requireAccess(ctx, 'view');
  const account = requireAccount(ctx, accountId);
  const opening = get<{ b: number }>(
    `SELECT COALESCE(SUM(l.debit-l.credit),0) AS b FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id
      WHERE l.account_id=? AND e.status IN ('posted','reversed') AND e.entry_date<?`, accountId, from)!.b;
  const lines = all<{ entry_id: string; entry_number: number; entry_date: string; description: string; line_description: string | null; debit: number; credit: number; tax_code: string | null }>(
    `SELECT e.id AS entry_id, e.entry_number, e.entry_date, e.description, l.description AS line_description, l.debit, l.credit, l.tax_code
       FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id
      WHERE l.account_id=? AND e.status IN ('posted','reversed') AND e.entry_date BETWEEN ? AND ? ORDER BY e.entry_date, e.entry_number`,
    accountId, from, to);
  let running = opening;
  return { account, opening, lines: lines.map((l) => ({ ...l, running: (running += l.debit - l.credit) })), closing: running };
}

/** Natural-sign balance: positive for normal balances (assets/expenses debit, others credit). */
export function natural(b: { account_type: string; balance: number }) {
  return ['asset', 'expense'].includes(b.account_type) ? b.balance : -b.balance;
}
