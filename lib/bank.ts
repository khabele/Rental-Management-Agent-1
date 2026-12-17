// Bank accounts, statement import, matching and reconciliation.
import crypto from 'node:crypto';
import { all, get, run, tx, uuid, UserError } from './db.ts';
import { audit } from './audit.ts';
import { ownedRow, requireAccess, type Ctx } from './access.ts';
import { accountBySubtype, createDraft, onPosted, requireAccount, type LineInput } from './ledger.ts';
import { addDays, daysBetween, isISODate, parseDate, todayISO } from './dates.ts';
import { parseMoney, roundCents } from './money.ts';
import { excelSerialToISO } from './sheets.ts';
import { getOrganisation } from './orgs.ts';
import { invoiceOutstanding, recordInvoicePayment, vatRateBp } from './invoices.ts';

export type BankAccount = { id: string; organisation_id: string; bank_name: string; account_name: string; masked_account_number: string | null; ledger_account_id: string };
export type BankTxn = {
  id: string; organisation_id: string; bank_account_id: string; transaction_date: string; description: string; reference: string | null;
  amount: number; balance: number | null; status: 'unmatched' | 'matched' | 'excluded'; document_id: string | null;
};

export function listBankAccounts(ctx: Ctx) {
  requireAccess(ctx, 'view');
  return all<BankAccount & { account_code: string; unmatched: number; last_date: string | null }>(
    `SELECT b.*, a.account_code,
            (SELECT COUNT(*) FROM bank_transactions t WHERE t.bank_account_id=b.id AND t.status='unmatched') AS unmatched,
            (SELECT MAX(transaction_date) FROM bank_transactions t WHERE t.bank_account_id=b.id) AS last_date
       FROM bank_accounts b JOIN chart_of_accounts a ON a.id=b.ledger_account_id WHERE b.organisation_id=? ORDER BY a.account_code`, ctx.orgId);
}

/** Adding or changing banking details is restricted to organisation managers (never the AI). */
export function createBankAccount(ctx: Ctx, input: { bankName: string; accountName: string; accountNumber?: string; ledgerCode: string }) {
  requireAccess(ctx, 'manage_org');
  const bankName = input.bankName.trim(), accountName = input.accountName.trim();
  if (!bankName || !accountName) throw new UserError('Enter the bank and account name.');
  const digits = (input.accountNumber ?? '').replace(/\D/g, '');
  const masked = digits ? `••••${digits.slice(-4)}` : null; // the full number is never stored
  const code = input.ledgerCode.trim();
  if (!/^\d{3,6}$/.test(code)) throw new UserError('Enter a ledger account code, e.g. 1001.');
  return tx(() => {
    let ledger = get<{ id: string; subtype: string | null; account_type: string }>('SELECT id, subtype, account_type FROM chart_of_accounts WHERE organisation_id=? AND account_code=?', ctx.orgId, code);
    if (ledger && (ledger.account_type !== 'asset' || ledger.subtype !== 'bank')) throw new UserError(`Account ${code} is not a bank account.`);
    if (ledger && get('SELECT 1 FROM bank_accounts WHERE ledger_account_id=?', ledger.id)) throw new UserError(`Ledger account ${code} is already linked to a bank account.`);
    if (!ledger) {
      const id = uuid();
      run("INSERT INTO chart_of_accounts (id, organisation_id, account_code, account_name, account_type, subtype, tax_treatment) VALUES (?,?,?,?, 'asset','bank','not_applicable')",
        id, ctx.orgId, code, `${bankName} – ${accountName}`);
      ledger = { id, subtype: 'bank', account_type: 'asset' };
    }
    const id = uuid();
    run('INSERT INTO bank_accounts (id, organisation_id, bank_name, account_name, masked_account_number, ledger_account_id) VALUES (?,?,?,?,?,?)',
      id, ctx.orgId, bankName, accountName, masked, ledger.id);
    audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'bank_account.created', resourceType: 'bank_account', resourceId: id, metadata: { bankName, accountName, masked } });
    return id;
  });
}

// ---------------------------------------------------------------- statement parsing
export type ColumnMap = { date: number; description: number; amount?: number; debit?: number; credit?: number; reference?: number; balance?: number; headerRow: number };
export type ParsedTxn = { date: string; description: string; reference: string | null; amount: number; balance: number | null };

const H = {
  date: /^(transaction\s*)?date|^posting date|^value date|^datum/i,
  description: /desc|details|narrative|transaction$|particulars|beskrywing/i,
  amount: /^amount|^bedrag|^value$/i,
  debit: /debit|withdraw|money out|paid out|uitbetaal/i,
  credit: /credit|deposit|money in|paid in|inbetaal/i,
  reference: /^ref|reference/i,
  balance: /balance|saldo/i,
};

export function detectColumns(rows: string[][]): ColumnMap | null {
  for (let r = 0; r < Math.min(rows.length, 20); r++) {
    const row = rows[r].map((c) => c.trim());
    const find = (re: RegExp, exclude: number[] = []) => row.findIndex((c, i) => !exclude.includes(i) && re.test(c));
    const date = find(H.date);
    if (date < 0) continue;
    const balance = find(H.balance);
    const amount = find(H.amount, [balance]);
    const debit = find(H.debit, [balance]);
    const credit = find(H.credit, [balance, debit]);
    let description = find(H.description, [date]);
    if (description < 0) description = row.findIndex((c, i) => i !== date && i !== amount && i !== balance && c !== '');
    const reference = find(H.reference, [description]);
    if (amount < 0 && (debit < 0 || credit < 0)) continue;
    return { headerRow: r, date, description, amount: amount >= 0 ? amount : undefined, debit: amount < 0 ? debit : undefined, credit: amount < 0 ? credit : undefined,
      reference: reference >= 0 ? reference : undefined, balance: balance >= 0 ? balance : undefined };
  }
  // No header: infer from content (date column + one numeric column).
  const sample = rows.slice(0, 10);
  const width = Math.max(...sample.map((r) => r.length));
  const dateCol = [...Array(width).keys()].find((c) => sample.filter((r) => cellDate(r[c])).length >= sample.length * 0.6);
  const numCols = [...Array(width).keys()].filter((c) => c !== dateCol && sample.filter((r) => parseMoney(clean(r[c])) != null).length >= sample.length * 0.6);
  if (dateCol == null || !numCols.length) return null;
  const descCol = [...Array(width).keys()].find((c) => c !== dateCol && !numCols.includes(c)) ?? 1;
  return { headerRow: -1, date: dateCol, description: descCol, amount: numCols[0], balance: numCols[1] };
}

const clean = (v: string | undefined) => (v ?? '').replace(/^@serial:/, '');
const cellDate = (v: string | undefined) => (v ? excelSerialToISO(v) ?? parseDate(v) : null);

export function parseStatement(rows: string[][], map: ColumnMap): { txns: ParsedTxn[]; skipped: number } {
  const txns: ParsedTxn[] = [];
  let skipped = 0;
  for (const row of rows.slice(map.headerRow + 1)) {
    const date = cellDate(row[map.date]);
    let amount: number | null = null;
    if (map.amount != null) amount = parseMoney(clean(row[map.amount]));
    else {
      const d = parseMoney(clean(row[map.debit!])), c = parseMoney(clean(row[map.credit!]));
      if (d != null || c != null) amount = (c ? Math.abs(c) : 0) - (d ? Math.abs(d) : 0);
    }
    const description = (row[map.description] ?? '').trim();
    if (!date || amount == null || amount === 0 || !description) { skipped++; continue; }
    txns.push({
      date, description, amount,
      reference: map.reference != null ? (row[map.reference] ?? '').trim() || null : null,
      balance: map.balance != null ? parseMoney(clean(row[map.balance])) : null,
    });
  }
  return { txns, skipped };
}

function fingerprint(t: ParsedTxn, occurrence: number) {
  return crypto.createHash('sha256').update([t.date, t.amount, t.description.toLowerCase().replace(/\s+/g, ' '), t.reference ?? '', t.balance ?? '', occurrence].join('|')).digest('hex').slice(0, 32);
}

export function importTransactions(ctx: Ctx, bankAccountId: string, txns: ParsedTxn[], documentId?: string | null) {
  requireAccess(ctx, 'capture');
  ownedRow<BankAccount>('bank_accounts', bankAccountId, ctx.orgId, 'Bank account');
  if (!txns.length) throw new UserError('No transactions were found to import.');
  let imported = 0, duplicates = 0;
  const seen = new Map<string, number>();
  tx(() => {
    for (const t of txns) {
      // identical lines on the same day (e.g. two R50 fees) are kept apart by their occurrence number
      const key = [t.date, t.amount, t.description, t.reference, t.balance].join('|');
      const occ = (seen.get(key) ?? 0) + 1;
      seen.set(key, occ);
      const fp = fingerprint(t, occ);
      if (get('SELECT 1 FROM bank_transactions WHERE bank_account_id=? AND fingerprint=?', bankAccountId, fp)) { duplicates++; continue; }
      run(`INSERT INTO bank_transactions (id, organisation_id, bank_account_id, transaction_date, description, reference, amount, balance, fingerprint, document_id)
           VALUES (?,?,?,?,?,?,?,?,?,?)`, uuid(), ctx.orgId, bankAccountId, t.date, t.description.slice(0, 300), t.reference?.slice(0, 100) ?? null, t.amount, t.balance, fp, documentId ?? null);
      imported++;
    }
    audit({ orgId: ctx.orgId, userId: ctx.userId, actor: ctx.agent ? 'agent' : 'user', action: 'bank.statement_imported', resourceType: 'bank_account', resourceId: bankAccountId,
      metadata: { imported, duplicates, document: documentId ?? null } });
  });
  const matched = autoMatch(ctx, bankAccountId);
  return { imported, duplicates, ...matched };
}

// ---------------------------------------------------------------- matching
type Candidate = { journal_line_id: string; journal_entry_id: string; entry_number: number; entry_date: string; description: string; amount: number; score: number };

const tokens = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !/^\d{1,2}$/.test(w)));

/** Posted ledger lines on the bank's ledger account that could be this transaction (same amount, within 10 days). */
export function candidatesFor(ctx: Ctx, t: BankTxn): Candidate[] {
  const bank = ownedRow<BankAccount>('bank_accounts', t.bank_account_id, ctx.orgId, 'Bank account');
  const rows = all<Omit<Candidate, 'score' | 'amount'> & { debit: number; credit: number; line_description: string | null }>(
    `SELECT l.id AS journal_line_id, e.id AS journal_entry_id, e.entry_number, e.entry_date, e.description, l.description AS line_description, l.debit, l.credit
       FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id
      WHERE l.account_id=? AND e.status IN ('posted','reversed') AND e.organisation_id=?
        AND ${t.amount > 0 ? 'l.debit=?' : 'l.credit=?'} AND e.entry_date BETWEEN ? AND ?
        AND NOT EXISTS (SELECT 1 FROM reconciliation_matches m WHERE m.journal_line_id=l.id AND m.match_status IN ('confirmed','awaiting_post'))`,
    bank.ledger_account_id, ctx.orgId, Math.abs(t.amount), addDays(t.transaction_date, -10), addDays(t.transaction_date, 10));
  const tt = tokens(`${t.description} ${t.reference ?? ''}`);
  return rows.map((r) => {
    const days = Math.abs(daysBetween(r.entry_date, t.transaction_date));
    const overlap = [...tokens(`${r.description} ${r.line_description ?? ''}`)].some((w) => tt.has(w));
    return { ...r, amount: t.amount, score: Math.round((0.6 + 0.3 * (1 - days / 10) + (overlap ? 0.1 : 0)) * 100) / 100 };
  }).sort((a, b) => b.score - a.score);
}

/** Confirm only unambiguous exact matches automatically; everything else is a suggestion for a person to confirm. */
export function autoMatch(ctx: Ctx, bankAccountId: string) {
  requireAccess(ctx, 'capture');
  const txns = all<BankTxn>("SELECT * FROM bank_transactions WHERE bank_account_id=? AND organisation_id=? AND status='unmatched' ORDER BY transaction_date", bankAccountId, ctx.orgId);
  let auto = 0, suggested = 0;
  const claimed = new Set<string>();
  tx(() => {
    for (const t of txns) {
      const c = candidatesFor(ctx, t).filter((x) => !claimed.has(x.journal_line_id));
      if (!c.length) continue;
      const best = c[0];
      if (c.length === 1 && best.score >= 0.9) {
        run(`INSERT INTO reconciliation_matches (id, organisation_id, bank_transaction_id, journal_line_id, journal_entry_id, match_status, match_type, score, confirmed_by)
             VALUES (?,?,?,?,?,'confirmed','auto',?,NULL)`, uuid(), ctx.orgId, t.id, best.journal_line_id, best.journal_entry_id, best.score);
        run("UPDATE bank_transactions SET status='matched' WHERE id=?", t.id);
        claimed.add(best.journal_line_id);
        auto++;
      } else if (!get("SELECT 1 FROM reconciliation_matches WHERE bank_transaction_id=? AND match_status='suggested'", t.id)) {
        for (const x of c.slice(0, 3))
          run(`INSERT INTO reconciliation_matches (id, organisation_id, bank_transaction_id, journal_line_id, journal_entry_id, match_status, match_type, score)
               VALUES (?,?,?,?,?,'suggested','suggested',?)`, uuid(), ctx.orgId, t.id, x.journal_line_id, x.journal_entry_id, x.score);
        suggested++;
      }
    }
  });
  if (auto || suggested) audit({ orgId: ctx.orgId, userId: ctx.userId, actor: ctx.agent ? 'agent' : 'system', action: 'bank.auto_match', resourceType: 'bank_account', resourceId: bankAccountId, metadata: { auto, suggested } });
  return { autoMatched: auto, suggested };
}

export function confirmMatch(ctx: Ctx, txnId: string, journalLineId: string) {
  requireAccess(ctx, 'capture');
  const t = ownedRow<BankTxn>('bank_transactions', txnId, ctx.orgId, 'Bank transaction');
  if (t.status !== 'unmatched') throw new UserError('This transaction is already matched or excluded.');
  const cand = candidatesFor(ctx, t).find((c) => c.journal_line_id === journalLineId);
  if (!cand) throw new UserError('That ledger line is not a valid match for this transaction (amount, date or already matched).');
  tx(() => {
    run("UPDATE reconciliation_matches SET match_status='rejected' WHERE bank_transaction_id=? AND match_status='suggested'", t.id);
    run(`INSERT INTO reconciliation_matches (id, organisation_id, bank_transaction_id, journal_line_id, journal_entry_id, match_status, match_type, score, confirmed_by)
         VALUES (?,?,?,?,?,'confirmed','manual',?,?)`, uuid(), ctx.orgId, t.id, cand.journal_line_id, cand.journal_entry_id, cand.score, ctx.userId);
    run("UPDATE bank_transactions SET status='matched' WHERE id=?", t.id);
    audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'bank.match_confirmed', resourceType: 'bank_transaction', resourceId: t.id, metadata: { entry: cand.entry_number } });
  });
}

export function unmatch(ctx: Ctx, txnId: string) {
  requireAccess(ctx, 'capture');
  const t = ownedRow<BankTxn>('bank_transactions', txnId, ctx.orgId, 'Bank transaction');
  tx(() => {
    run("UPDATE reconciliation_matches SET match_status='rejected' WHERE bank_transaction_id=? AND match_status IN ('confirmed','suggested')", t.id);
    run("UPDATE bank_transactions SET status='unmatched' WHERE id=?", t.id);
    audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'bank.unmatched', resourceType: 'bank_transaction', resourceId: t.id });
  });
}

export function setExcluded(ctx: Ctx, txnId: string, excluded: boolean, reason: string) {
  requireAccess(ctx, 'capture');
  const t = ownedRow<BankTxn>('bank_transactions', txnId, ctx.orgId, 'Bank transaction');
  if (excluded && !reason.trim()) throw new UserError('Explain why this transaction is excluded (e.g. duplicate line on the statement).');
  run('UPDATE bank_transactions SET status=? WHERE id=?', excluded ? 'excluded' : 'unmatched', t.id);
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: excluded ? 'bank.excluded' : 'bank.included', resourceType: 'bank_transaction', resourceId: t.id, metadata: { reason } });
}

/** Turn an unexplained bank transaction into a DRAFT journal entry (posted later by an authorised person). */
export function categorise(ctx: Ctx, txnId: string, input: { account_id: string; vat_code?: string | null; description?: string }) {
  requireAccess(ctx, 'capture');
  const t = ownedRow<BankTxn>('bank_transactions', txnId, ctx.orgId, 'Bank transaction');
  if (t.status !== 'unmatched') throw new UserError('This transaction is already matched.');
  if (get("SELECT 1 FROM reconciliation_matches WHERE bank_transaction_id=? AND match_status='awaiting_post'", t.id))
    throw new UserError('A draft entry for this transaction is already waiting to be posted.');
  const bank = ownedRow<BankAccount>('bank_accounts', t.bank_account_id, ctx.orgId, 'Bank account');
  const acc = requireAccount(ctx, input.account_id);
  if (acc.id === bank.ledger_account_id) throw new UserError('Choose the other side of the transaction, not the bank account itself.');
  const vatRegistered = !!getOrganisation(ctx.orgId).vat_number;
  const isIn = t.amount > 0;
  const amount = Math.abs(t.amount);
  let code = input.vat_code || 'NA';
  if (!vatRegistered && !['NA', 'IN'].includes(code)) code = isIn ? 'NA' : 'IN';
  const valid = isIn ? ['S', 'Z', 'ZE', 'E', 'NA'] : ['IS', 'IC', 'IN', 'ID', 'NA'];
  if (!valid.includes(code)) throw new UserError(`VAT code ${code} doesn't apply to money ${isIn ? 'received' : 'paid'}.`);
  const rate = vatRateBp(t.transaction_date);
  const vat = ['S', 'IS', 'IC'].includes(code) && ['income', 'expense', 'asset'].includes(acc.account_type) ? roundCents((amount * rate) / (10000 + rate)) : 0;
  const desc = input.description?.trim() || t.description;
  const lines: LineInput[] = [];
  if (isIn) {
    lines.push({ account_id: bank.ledger_account_id, debit: amount, description: desc });
    lines.push({ account_id: acc.id, credit: amount - vat, description: desc, tax_code: code });
    if (vat) lines.push({ account_id: accountBySubtype(ctx.orgId, 'vat_output')!.id, credit: vat, description: `VAT: ${desc}`, tax_code: code });
  } else {
    lines.push({ account_id: acc.id, debit: amount - vat, description: desc, tax_code: code });
    if (vat) lines.push({ account_id: accountBySubtype(ctx.orgId, 'vat_input')!.id, debit: vat, description: `VAT: ${desc}`, tax_code: code });
    lines.push({ account_id: bank.ledger_account_id, credit: amount, description: desc });
  }
  return tx(() => {
    const entryId = createDraft(ctx, { date: t.transaction_date, description: desc, lines, source: 'bank', sourceReference: t.id });
    run(`INSERT INTO reconciliation_matches (id, organisation_id, bank_transaction_id, journal_entry_id, match_status, match_type) VALUES (?,?,?,?,'awaiting_post','created')`,
      uuid(), ctx.orgId, t.id, entryId);
    return entryId;
  });
}

/** Record a bank transaction as payment of an open invoice (draft entry, matched once posted). */
export function matchToInvoice(ctx: Ctx, txnId: string, invoiceId: string) {
  requireAccess(ctx, 'capture');
  const t = ownedRow<BankTxn>('bank_transactions', txnId, ctx.orgId, 'Bank transaction');
  const bank = ownedRow<BankAccount>('bank_accounts', t.bank_account_id, ctx.orgId, 'Bank account');
  const inv = ownedRow<{ kind: string; status: string }>('invoices', invoiceId, ctx.orgId, 'Invoice');
  if ((inv.kind === 'sales') !== (t.amount > 0)) throw new UserError(inv.kind === 'sales' ? 'A customer invoice is paid by money coming in.' : 'A supplier invoice is paid by money going out.');
  return tx(() => {
    const entryId = recordInvoicePayment(ctx, invoiceId, { date: t.transaction_date, amount: Math.abs(t.amount), bankAccountId: bank.ledger_account_id });
    run(`INSERT INTO reconciliation_matches (id, organisation_id, bank_transaction_id, journal_entry_id, match_status, match_type) VALUES (?,?,?,?,'awaiting_post','invoice')`,
      uuid(), ctx.orgId, t.id, entryId);
    return entryId;
  });
}

// When a draft created from a bank transaction is posted, link the bank line and mark the transaction matched.
onPosted((ctx, entryId) => {
  const pending = all<{ id: string; bank_transaction_id: string }>("SELECT id, bank_transaction_id FROM reconciliation_matches WHERE journal_entry_id=? AND organisation_id=? AND match_status='awaiting_post'", entryId, ctx.orgId);
  for (const m of pending) {
    const t = get<BankTxn>('SELECT * FROM bank_transactions WHERE id=?', m.bank_transaction_id)!;
    const bank = get<BankAccount>('SELECT * FROM bank_accounts WHERE id=?', t.bank_account_id)!;
    const line = get<{ id: string }>(`SELECT id FROM journal_lines WHERE journal_entry_id=? AND account_id=? AND ${t.amount > 0 ? 'debit' : 'credit'}=?`, entryId, bank.ledger_account_id, Math.abs(t.amount));
    run("UPDATE reconciliation_matches SET match_status='confirmed', journal_line_id=?, confirmed_by=? WHERE id=?", line?.id ?? null, ctx.userId, m.id);
    run("UPDATE bank_transactions SET status='matched' WHERE id=?", t.id);
  }
});

export function listTransactions(ctx: Ctx, bankAccountId: string, f: { status?: string; from?: string; to?: string } = {}) {
  requireAccess(ctx, 'view');
  ownedRow('bank_accounts', bankAccountId, ctx.orgId, 'Bank account');
  const rows = all<BankTxn & { match_entry_number: number | null; match_entry_id: string | null; pending_entry_id: string | null }>(
    `SELECT t.*,
       (SELECT e.entry_number FROM reconciliation_matches m JOIN journal_entries e ON e.id=m.journal_entry_id WHERE m.bank_transaction_id=t.id AND m.match_status='confirmed' LIMIT 1) AS match_entry_number,
       (SELECT m.journal_entry_id FROM reconciliation_matches m WHERE m.bank_transaction_id=t.id AND m.match_status='confirmed' LIMIT 1) AS match_entry_id,
       (SELECT m.journal_entry_id FROM reconciliation_matches m WHERE m.bank_transaction_id=t.id AND m.match_status='awaiting_post' LIMIT 1) AS pending_entry_id
       FROM bank_transactions t WHERE t.bank_account_id=? AND t.organisation_id=?
        ${f.status ? 'AND t.status=?' : ''} ${f.from ? 'AND t.transaction_date>=?' : ''} ${f.to ? 'AND t.transaction_date<=?' : ''}
      ORDER BY t.transaction_date DESC, t.created_at DESC LIMIT 500`,
    ...[bankAccountId, ctx.orgId, f.status, f.from, f.to].filter((x): x is string => !!x));
  return rows;
}

export function suggestionsFor(ctx: Ctx, txnId: string) {
  requireAccess(ctx, 'view');
  const t = ownedRow<BankTxn>('bank_transactions', txnId, ctx.orgId, 'Bank transaction');
  const ledger = t.status === 'unmatched' ? candidatesFor(ctx, t) : [];
  const invoices = t.status === 'unmatched'
    ? all<{ id: string; invoice_number: string; party: string; total: number; invoice_date: string }>(
      `SELECT i.id, i.invoice_number, COALESCE(s.name,c.name) AS party, i.total, i.invoice_date FROM invoices i
         LEFT JOIN suppliers s ON s.id=i.supplier_id LEFT JOIN customers c ON c.id=i.customer_id
        WHERE i.organisation_id=? AND i.kind=? AND i.status='open' ORDER BY ABS(julianday(i.invoice_date)-julianday(?)) LIMIT 50`,
      ctx.orgId, t.amount > 0 ? 'sales' : 'purchase', t.transaction_date).filter((i) => invoiceOutstanding(i.id, true) === Math.abs(t.amount))
    : [];
  return { txn: t, ledger, invoices, account: suggestAccount(ctx, t) };
}

/** Learned categorisation: the account used for the most recent similar transaction. */
export function suggestAccount(ctx: Ctx, t: BankTxn): { account_id: string; account_code: string; account_name: string; vat_code: string | null; basis: string } | null {
  const key = t.description.toLowerCase().replace(/\d+/g, '').split(/\s+/).filter(Boolean).slice(0, 2).join(' ');
  if (key.length < 3) return null;
  return get(
    `SELECT a.id AS account_id, a.account_code, a.account_name, l.tax_code AS vat_code, 'Previously used for "' || t.description || '" on ' || t.transaction_date AS basis
       FROM bank_transactions t JOIN reconciliation_matches m ON m.bank_transaction_id=t.id AND m.match_status='confirmed'
       JOIN journal_lines l ON l.journal_entry_id=m.journal_entry_id JOIN chart_of_accounts a ON a.id=l.account_id
       JOIN bank_accounts b ON b.id=t.bank_account_id
      WHERE t.organisation_id=? AND t.id!=? AND LOWER(t.description) LIKE ? AND l.account_id!=b.ledger_account_id AND a.subtype IS NOT 'vat_input' AND a.subtype IS NOT 'vat_output'
      ORDER BY t.transaction_date DESC LIMIT 1`, ctx.orgId, t.id, `${key}%`) ?? null;
}

// ---------------------------------------------------------------- reconciliation
export function reconciliationSummary(ctx: Ctx, bankAccountId: string, asAt: string, statementBalance?: number | null) {
  requireAccess(ctx, 'view');
  const bank = ownedRow<BankAccount>('bank_accounts', bankAccountId, ctx.orgId, 'Bank account');
  const ledgerBalance = get<{ b: number }>(
    `SELECT COALESCE(SUM(l.debit-l.credit),0) AS b FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id
      WHERE l.account_id=? AND e.status IN ('posted','reversed') AND e.entry_date<=?`, bank.ledger_account_id, asAt)!.b;
  const lastWithBalance = get<{ balance: number; transaction_date: string }>(
    'SELECT balance, transaction_date FROM bank_transactions WHERE bank_account_id=? AND transaction_date<=? AND balance IS NOT NULL ORDER BY transaction_date DESC, created_at DESC LIMIT 1', bankAccountId, asAt);
  const statement = statementBalance ?? lastWithBalance?.balance ?? null;
  const unmatchedBank = all<BankTxn>("SELECT * FROM bank_transactions WHERE bank_account_id=? AND status='unmatched' AND transaction_date<=? ORDER BY transaction_date", bankAccountId, asAt);
  const unmatchedLedger = all<{ id: string; entry_id: string; entry_number: number; entry_date: string; description: string; amount: number }>(
    `SELECT l.id, e.id AS entry_id, e.entry_number, e.entry_date, e.description, l.debit-l.credit AS amount
       FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id
      WHERE l.account_id=? AND e.status IN ('posted','reversed') AND e.entry_date<=?
        AND NOT EXISTS (SELECT 1 FROM reconciliation_matches m WHERE m.journal_line_id=l.id AND m.match_status='confirmed')
      ORDER BY e.entry_date`, bank.ledger_account_id, asAt);
  const sumBank = unmatchedBank.reduce((s, t) => s + t.amount, 0);
  const sumLedger = unmatchedLedger.reduce((s, l) => s + l.amount, 0);
  // statement − ledger should be explained by: items on the statement not yet in the ledger, minus ledger items not yet on the statement.
  const unexplained = statement == null ? null : statement - ledgerBalance - sumBank + sumLedger;
  return { bank, asAt, statementBalance: statement, statementBalanceDate: lastWithBalance?.transaction_date ?? null, ledgerBalance, unmatchedBank, unmatchedLedger, sumBank, sumLedger, unexplained };
}

export function completeReconciliation(ctx: Ctx, bankAccountId: string, periodStart: string, asAt: string, statementBalance: number) {
  requireAccess(ctx, 'capture');
  if (!isISODate(periodStart) || !isISODate(asAt) || periodStart > asAt) throw new UserError('Enter a valid period.');
  const s = reconciliationSummary(ctx, bankAccountId, asAt, statementBalance);
  if (s.unexplained !== 0)
    throw new UserError(`The reconciliation has an unexplained difference of ${((s.unexplained ?? 0) / 100).toFixed(2)}. Find and correct the cause – TaxPilot will not post an adjustment to force it to balance.`);
  const id = uuid();
  run(`INSERT INTO reconciliations (id, organisation_id, bank_account_id, period_start, period_end, statement_closing_balance, ledger_balance, difference, status, completed_by, completed_at, report)
       VALUES (?,?,?,?,?,?,?,?,'completed',?,?,?)`, id, ctx.orgId, bankAccountId, periodStart, asAt, statementBalance, s.ledgerBalance, statementBalance - s.ledgerBalance,
    ctx.userId, new Date().toISOString(), JSON.stringify({ unmatchedBank: s.unmatchedBank.map((t) => ({ date: t.transaction_date, description: t.description, amount: t.amount })), unmatchedLedger: s.unmatchedLedger }));
  audit({ orgId: ctx.orgId, userId: ctx.userId, action: 'bank.reconciliation_completed', resourceType: 'reconciliation', resourceId: id, metadata: { asAt, statementBalance, ledger: s.ledgerBalance } });
  return id;
}

export function listReconciliations(ctx: Ctx, bankAccountId: string) {
  requireAccess(ctx, 'view');
  return all<{ id: string; period_start: string; period_end: string; statement_closing_balance: number; ledger_balance: number; status: string; completed_at: string; completed_by_name: string }>(
    `SELECT r.*, p.full_name AS completed_by_name FROM reconciliations r LEFT JOIN profiles p ON p.id=r.completed_by WHERE r.bank_account_id=? AND r.organisation_id=? ORDER BY r.period_end DESC`, bankAccountId, ctx.orgId);
}

/** Exceptions for review: possible duplicate payments and unusually large transactions. */
export function bankExceptions(ctx: Ctx, from = addDays(todayISO(), -120)) {
  requireAccess(ctx, 'view');
  const dupes = all<{ a: string; b: string; date_a: string; date_b: string; amount: number; description: string }>(
    `SELECT t1.id AS a, t2.id AS b, t1.transaction_date AS date_a, t2.transaction_date AS date_b, t1.amount, t1.description
       FROM bank_transactions t1 JOIN bank_transactions t2 ON t2.bank_account_id=t1.bank_account_id AND t2.id>t1.id AND t2.amount=t1.amount
        AND ABS(julianday(t2.transaction_date)-julianday(t1.transaction_date))<=3 AND LOWER(t2.description)=LOWER(t1.description)
      WHERE t1.organisation_id=? AND t1.amount<0 AND t1.transaction_date>=? AND t1.status!='excluded' AND t2.status!='excluded' LIMIT 50`, ctx.orgId, from);
  const amounts = all<{ amount: number }>('SELECT ABS(amount) AS amount FROM bank_transactions WHERE organisation_id=? AND transaction_date>=? ORDER BY ABS(amount)', ctx.orgId, from).map((r) => r.amount);
  const median = amounts.length ? amounts[Math.floor(amounts.length / 2)] : 0;
  const large = median
    ? all<BankTxn>('SELECT * FROM bank_transactions WHERE organisation_id=? AND transaction_date>=? AND ABS(amount)>? AND ABS(amount)>=1000000 ORDER BY ABS(amount) DESC LIMIT 20', ctx.orgId, from, median * 5)
    : [];
  return { possibleDuplicates: dupes, unusual: large, medianAmount: median };
}
