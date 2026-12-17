// Integration tests against a real (temporary) database: tenant isolation, permissions, ledger, VAT, bank,
// tax workflow and audit trail.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'taxpilot-test-'));
const { get, all, run } = await import('../lib/db.ts');
const users = await import('../lib/users.ts');
const orgs = await import('../lib/orgs.ts');
const access = await import('../lib/access.ts');
const ledger = await import('../lib/ledger.ts');
const inv = await import('../lib/invoices.ts');
const bank = await import('../lib/bank.ts');
const docs = await import('../lib/documents.ts');
const reports = await import('../lib/reports.ts');
const returns = await import('../lib/tax/returns.ts');
const compliance = await import('../lib/compliance.ts');
const { writeXlsx, readXlsx, parseCSV } = await import('../lib/sheets.ts');

const R = (r: number) => Math.round(r * 100);
type Ctx = { userId: string; orgId: string; agent?: string };

let alice: string, bob: string, carol: string, dave: string;
let coA: string, coB: string, practice: string;
const A = (): Ctx => ({ userId: alice, orgId: coA });

function user(email: string) {
  const { user, verifyToken } = users.registerUser({ email, fullName: email.split('@')[0], password: 'Password123' });
  users.verifyEmail(verifyToken);
  return user.id;
}
function acc(orgId: string, code: string) { return ledger.accountByCode(orgId, code)!.id; }

before(() => {
  alice = user('alice@example.com');   // owner of company A
  bob = user('bob@example.com');       // owner of company B
  carol = user('carol@example.com');   // practice owner / tax practitioner
  dave = user('dave@example.com');     // bookkeeper at company A
  coA = orgs.createOrganisation(alice, { name: 'Alpha Trading (Pty) Ltd', entity_type: 'private_company', vat_number: '4123456789', tax_reference: '9123456789', financial_year_end_month: 2, vat_period_months: 2 });
  coB = orgs.createOrganisation(bob, { name: 'Beta CC', entity_type: 'close_corporation' });
  practice = orgs.createOrganisation(carol, { name: 'Carol Tax Practice', entity_type: 'accounting_practice' });
  orgs.addMember(A(), 'dave@example.com', 'bookkeeper');
});

test('registration and login', () => {
  assert.throws(() => users.registerUser({ email: 'alice@example.com', fullName: 'Again', password: 'Password123' }), /already exists/);
  assert.throws(() => users.registerUser({ email: 'x@example.com', fullName: 'Xavier Test', password: 'short' }), /at least 10/);
  assert.equal(users.authenticate('ALICE@example.com', 'Password123').id, alice);
  assert.throws(() => users.authenticate('alice@example.com', 'wrong-password1'), /incorrect/);
  const token = users.createSession(alice);
  assert.equal(users.sessionUser(token)?.user.id, alice);
  users.destroySession(token);
  assert.equal(users.sessionUser(token), null);
});

test('a user can create and access multiple organisations; data is isolated', () => {
  const second = orgs.createOrganisation(alice, { name: 'Alice Personal', entity_type: 'individual' });
  const mine = access.accessibleOrganisations(alice).map((o) => o.id);
  assert.ok(mine.includes(coA) && mine.includes(second));
  assert.ok(!mine.includes(coB));
  // Bob cannot read Alice's company, nor reach her records by id.
  assert.throws(() => ledger.listAccounts({ userId: bob, orgId: coA }), /do not have access/);
  const aliceAccount = acc(coA, '6000');
  assert.throws(() => ledger.requireAccount({ userId: bob, orgId: coB }, aliceAccount), /not found/);
});

test('permissions: bookkeeper can draft but not post; AI agent can never post', () => {
  const daveCtx = { userId: dave, orgId: coA };
  const id = ledger.createDraft(daveCtx, { date: '2026-03-05', description: 'Owner contribution', lines: [
    { account_id: acc(coA, '1000'), debit: R(50000) }, { account_id: acc(coA, '3100'), credit: R(50000) }] });
  assert.throws(() => ledger.postEntry(daveCtx, id), /does not allow/);
  assert.throws(() => ledger.postEntry({ ...A(), agent: 'bookkeeping' }, id), /AI assistant cannot/);
  ledger.postEntry(A(), id);
  assert.equal(ledger.getEntry(A(), id).status, 'posted');
});

test('double entry: unbalanced entries are rejected; posted entries are immutable; corrections by reversal', () => {
  assert.throws(() => ledger.createDraft(A(), { date: '2026-03-06', description: 'Bad', lines: [
    { account_id: acc(coA, '6020'), debit: R(100) }, { account_id: acc(coA, '1000'), credit: R(90) }] }), /must equal/);
  const id = ledger.createDraft(A(), { date: '2026-03-06', description: 'Bank fees', lines: [
    { account_id: acc(coA, '6020'), debit: R(120) }, { account_id: acc(coA, '1000'), credit: R(120) }] });
  ledger.postEntry(A(), id);
  // database-level protection, even bypassing the service layer
  assert.throws(() => run("UPDATE journal_lines SET debit=1 WHERE journal_entry_id=?", id), /cannot be changed/);
  assert.throws(() => run('DELETE FROM journal_entries WHERE id=?', id), /cannot be deleted/);
  assert.throws(() => ledger.updateDraft(A(), id, { date: '2026-03-06', description: 'x', lines: [] }), /Only draft/);
  const rev = ledger.reverseEntry(A(), id, '2026-03-07', 'Bank refunded the fee');
  assert.equal(ledger.getEntry(A(), id).status, 'reversed');
  assert.equal(ledger.getEntry(A(), rev).status, 'posted');
  const tb = ledger.trialBalance(A(), '2026-03-31');
  assert.ok(tb.balanced);
  assert.equal(tb.rows.find((r) => r.account_code === '6020')?.balance ?? 0, 0);
});

test('invoices create balanced drafts with VAT; posting opens them; VAT201 picks them up', () => {
  const sale = inv.createInvoice(A(), { kind: 'sales', party: 'Gamma Retail', number: 'INV-001', date: '2026-03-10', dueDate: '2026-04-10',
    lines: [{ description: 'Consulting', account_id: acc(coA, '4100'), vat_code: 'S', amount_excl: R(10000) }] });
  assert.equal(get<{ status: string }>('SELECT status FROM invoices WHERE id=?', sale.invoiceId)!.status, 'draft');
  ledger.postEntry(A(), sale.entryId);
  assert.equal(get<{ status: string; total: number }>('SELECT status, total FROM invoices WHERE id=?', sale.invoiceId)!.total, R(11500));
  assert.throws(() => inv.createInvoice(A(), { kind: 'sales', party: 'Gamma Retail', number: 'INV-001', date: '2026-03-10', lines: [{ description: 'x', account_id: acc(coA, '4100'), vat_code: 'S', amount_excl: R(1) }] }), /duplicate/);

  const doc = docs.uploadDocument(A(), { name: 'invoice.pdf', bytes: Buffer.from('%PDF-1.4 test supplier invoice') });
  const purchase = inv.createInvoice(A(), { kind: 'purchase', party: 'Delta Supplies', partyVat: '4999999999', number: 'S-77', date: '2026-03-12',
    lines: [{ description: 'Stationery', account_id: acc(coA, '6160'), vat_code: 'IS', amount_excl: R(2000) }], documentId: doc.id, validTaxInvoice: true });
  ledger.postEntry(A(), purchase.entryId);
  const exp = inv.createExpense(A(), { date: '2026-03-15', description: 'Fuel', account_id: acc(coA, '6090'), paidFromAccountId: acc(coA, '1000'), amountIncl: R(1150), vatCode: 'IS' });
  ledger.postEntry(A(), exp.entryId); // no slip uploaded – its VAT must be excluded from the claim

  const id = returns.createReturn(A(), { type: 'VAT201', month: '2026-04' });
  const d = returns.returnDetail(A(), id);
  const f = (code: string) => d.calc!.results.fields.find((x) => x.code === code)!.amount;
  assert.equal(f('4'), R(1500));
  assert.equal(f('15'), R(300)); // R150 on the fuel slip excluded
  assert.equal(f('20'), R(1200));
});

test('documents: wrong file contents rejected; duplicates detected by hash', () => {
  assert.throws(() => docs.uploadDocument(A(), { name: 'fake.pdf', bytes: Buffer.from('not a pdf') }), /don't match/);
  assert.throws(() => docs.uploadDocument(A(), { name: 'x.exe', bytes: Buffer.from('MZ') }), /Upload a PDF/);
  const a = docs.uploadDocument(A(), { name: 'slip.pdf', bytes: Buffer.from('%PDF-1.4 slip') });
  const b = docs.uploadDocument(A(), { name: 'slip-copy.pdf', bytes: Buffer.from('%PDF-1.4 slip') });
  assert.equal(b.duplicateOf, a.id);
});

test('bank: CSV import, duplicate import skipped, auto-match, categorise, reconciliation never forced', () => {
  const csv = 'Date,Description,Amount,Balance\n2026-03-05,Owner deposit,50000.00,50000.00\n2026-03-20,ACME RENT MARCH,-8000.00,42000.00\n2026-03-21,Unknown deposit,1000.00,43000.00\n';
  const up = docs.uploadDocument(A(), { name: 'statement.csv', bytes: Buffer.from(csv) });
  const d = docs.getDocument(A(), up.id);
  assert.equal(d.doc.document_type, 'bank_statement');
  const bankAcc = bank.listBankAccounts(A())[0];
  const res = docs.reviewDocument(A(), up.id, { action: 'bank_statement', bankAccountId: bankAcc.id }) as { imported: number; autoMatched: number };
  assert.equal(res.imported, 3);
  assert.equal(res.autoMatched, 1); // the posted owner contribution of R50 000 on 2026-03-05
  const again = bank.importTransactions(A(), bankAcc.id, [{ date: '2026-03-20', description: 'ACME RENT MARCH', reference: null, amount: R(-8000), balance: R(42000) }]);
  assert.equal(again.duplicates, 1);

  const rent = all<{ id: string }>("SELECT id FROM bank_transactions WHERE description='ACME RENT MARCH'")[0];
  const entry = bank.categorise(A(), rent.id, { account_id: acc(coA, '6100'), vat_code: 'IS' });
  let summary = bank.reconciliationSummary(A(), bankAcc.id, '2026-03-31', R(43000));
  assert.equal(summary.unexplained, 0); // difference fully explained by listed reconciling items
  ledger.postEntry(A(), entry);
  assert.equal(get<{ status: string }>('SELECT status FROM bank_transactions WHERE id=?', rent.id)!.status, 'matched');
  // A wrong statement balance must not be "fixed" by an adjustment.
  assert.throws(() => bank.completeReconciliation(A(), bankAcc.id, '2026-03-01', '2026-03-31', R(43100)), /unexplained difference/);
  summary = bank.reconciliationSummary(A(), bankAcc.id, '2026-03-31', R(43000));
  assert.equal(summary.unexplained, 0);
});

test('reports: balance sheet balances, cash flow reconciles, xlsx round-trip', () => {
  const bs = reports.balanceSheet(A(), '2026-03-31');
  assert.ok(bs.balanced, `assets ${bs.totalAssets} vs L+E ${bs.totalLiabilities + bs.totalEquity}`);
  const cf = reports.cashFlow(A(), '2026-03-01', '2026-03-31');
  assert.ok(cf.reconciles);
  const pl = reports.incomeStatement(A(), '2026-03-01', '2026-03-31');
  assert.equal(pl.revenue, R(10000));
  const bytes = writeXlsx([{ name: 'Test', rows: [['Account', 'Amount'], ['Sales', R(10000)]], moneyCols: [1] }]);
  const rows = readXlsx(bytes);
  assert.deepEqual(rows[0], ['Account', 'Amount']);
  assert.equal(rows[1][1], '10000');
  assert.deepEqual(parseCSV('a;b\n"x;y";2\n'), [['a', 'b'], ['x;y', '2']]);
});

test('client access requires explicit authorisation and is revocable', () => {
  const practiceCtx = { userId: carol, orgId: practice };
  const code = orgs.getOrganisation(practice).invite_code!;
  assert.throws(() => ledger.listAccounts({ userId: carol, orgId: coA }), /do not have access/);
  orgs.authorisePractice(A(), code);
  const client = orgs.listClients(practiceCtx)[0];
  // engagement alone gives no one access until staff are assigned
  assert.throws(() => ledger.listAccounts({ userId: carol, orgId: coA }), /do not have access/);
  run('INSERT INTO organisation_members (id, organisation_id, user_id, role) VALUES (?,?,?,?)', crypto.randomUUID(), practice, carol, 'tax_practitioner');
  const auth = orgs.assignStaff(practiceCtx, client.id, carol, 'tax_practitioner');
  assert.ok(ledger.listAccounts({ userId: carol, orgId: coA }).length > 10);
  // the practice still cannot see another client's (Beta's) records
  assert.throws(() => ledger.listAccounts({ userId: carol, orgId: coB }), /do not have access/);
  orgs.revokeStaff(practiceCtx, auth);
  assert.throws(() => ledger.listAccounts({ userId: carol, orgId: coA }), /do not have access/);
  orgs.assignStaff(practiceCtx, client.id, carol, 'tax_practitioner');
  orgs.endEngagement(A(), client.id); // client ends the engagement: access stops immediately
  assert.throws(() => ledger.listAccounts({ userId: carol, orgId: coA }), /do not have access/);
  orgs.authorisePractice(A(), code);
  orgs.assignStaff(practiceCtx, client.id, carol, 'tax_practitioner');
});

test('tax workflow: unverified rules block approval; preparer cannot self-approve; submission gated', () => {
  const carolCtx = { userId: carol, orgId: coA };
  // Post everything so the VAT period has no drafts.
  for (const e of all<{ id: string }>("SELECT id FROM journal_entries WHERE organisation_id=? AND status='draft'", coA)) ledger.postEntry(A(), e.id);
  const id = all<{ id: string }>("SELECT id FROM tax_returns WHERE organisation_id=? AND tax_type='VAT201'", coA)[0].id;
  returns.refreshInputs(carolCtx, id);
  returns.saveOverrides(carolCtx, id, {}, true);
  assert.throws(() => returns.sendForApproval(carolCtx, id), /has not been verified/);
  const vatRule = all<{ id: string }>("SELECT id FROM tax_rule_versions WHERE tax_type='VAT'")[0].id;
  assert.throws(() => returns.verifyRuleVersion(dave, vatRule, 'checked'), /Only a tax practitioner/);
  returns.verifyRuleVersion(carol, vatRule, 'Checked against VAT Act s 7(1) and SARS VAT page');
  returns.sendForApproval(carolCtx, id);
  assert.equal(returns.getReturn(A(), id).status, 'awaiting_approval');
  // AI and bookkeepers cannot approve; the preparer (a practitioner) cannot approve their own work.
  assert.throws(() => returns.approveReturn({ ...A(), agent: 'tax' }, id, { decision: 'approved', comments: '', declarationAccepted: true, stepUpVerified: true }), /AI assistant cannot/);
  assert.throws(() => returns.approveReturn({ userId: dave, orgId: coA }, id, { decision: 'approved', comments: '', declarationAccepted: true, stepUpVerified: true }), /does not allow/);
  assert.throws(() => returns.approveReturn(carolCtx, id, { decision: 'approved', comments: '', declarationAccepted: true, stepUpVerified: true }), /someone else/);
  assert.throws(() => returns.approveReturn(A(), id, { decision: 'approved', comments: '', declarationAccepted: false, stepUpVerified: true }), /declaration/);
  assert.throws(() => returns.recordSubmission(A(), id, { method: 'efiling_manual', reference: 'X', date: '2026-05-20', stepUpVerified: true }), /ready for submission/);
  returns.approveReturn(A(), id, { decision: 'approved', comments: 'Reviewed', declarationAccepted: true, stepUpVerified: true });
  returns.markReadyForSubmission(A(), id);
  returns.recordSubmission(A(), id, { method: 'efiling_manual', reference: 'EF-123', date: '2026-05-20', stepUpVerified: true });
  returns.recordSarsResponse(A(), id, { outcome: 'rejected', reference: '', details: 'Field 15 query' });
  assert.equal(returns.getReturn(A(), id).status, 'rejected');
  returns.startCorrection(A(), id);
  assert.equal(returns.getReturn(A(), id).status, 'draft');
  const approvals = all('SELECT * FROM approval_records WHERE resource_id=?', id);
  assert.equal(approvals.length, 1);
  assert.throws(() => run("UPDATE approval_records SET decision='rejected' WHERE resource_id=?", id), /immutable/);
});

test('approval is invalidated if the calculation changes after approval', () => {
  const id = returns.createReturn(A(), { type: 'EMP201', month: '2026-03' });
  orgs.updateOrganisation(A(), { ...orgs.getOrganisation(coA), paye_reference: '7123456789', ai_document_consent: false } as never);
  const paye = all<{ id: string }>("SELECT id FROM tax_rule_versions WHERE tax_type='PAYE'")[0].id;
  returns.verifyRuleVersion(carol, paye, 'Checked UIF and SDL Acts');
  assert.throws(() => returns.saveOverrides({ userId: dave, orgId: coA }, id, { paye: R(1000) }, true), /does not allow/); // bookkeepers cannot prepare tax
  returns.saveOverrides({ userId: carol, orgId: coA }, id, { paye: R(1000) }, true);
  returns.sendForApproval({ userId: carol, orgId: coA }, id);
  // A second practitioner may approve – but only once registered with a controlling body (s 240 of the TAA).
  const erin = user('erin@example.com');
  run('INSERT INTO organisation_members (id, organisation_id, user_id, role) VALUES (?,?,?,?)', crypto.randomUUID(), practice, erin, 'tax_practitioner');
  orgs.assignStaff({ userId: carol, orgId: practice }, orgs.listClients({ userId: carol, orgId: practice })[0].id, erin, 'tax_practitioner');
  const approve = { decision: 'approved' as const, comments: '', declarationAccepted: true, stepUpVerified: true };
  assert.throws(() => returns.approveReturn({ userId: erin, orgId: coA }, id, approve), /s 240/);
  users.savePractitionerProfile(erin, { number: 'PR-0012345', body: 'SAIT', bodyNumber: '12345' });
  returns.approveReturn({ userId: erin, orgId: coA }, id, approve);
  run("UPDATE tax_returns SET status='awaiting_approval' WHERE id=?", id); // re-open to exercise the tamper check with the owner's approval too
  returns.approveReturn(A(), id, { decision: 'approved', comments: '', declarationAccepted: true, stepUpVerified: true });
  run("UPDATE tax_calculations SET results=replace(results, '\"result\":100000', '\"result\":1') WHERE tax_return_id=?", id); // simulate tampering
  assert.throws(() => returns.markReadyForSubmission(A(), id), /changed after it was approved/);
  assert.equal(returns.getReturn(A(), id).status, 'draft');
});

test('compliance checks and deadlines', () => {
  const checks = compliance.complianceChecks(A(), '2026-05-15');
  assert.ok(checks.some((c) => c.key.startsWith('deadline:VAT201')));
  const due = returns.dueDate({ tax_type: 'VAT201', period_end: '2026-04-30', tax_period: '2026-03 to 2026-04', tax_year: null, period_start: '2026-03-01' });
  assert.equal(due.date, '2026-05-29'); // last business day of May 2026 (31st is a Sunday)
  const emp = returns.dueDate({ tax_type: 'EMP201', period_end: '2026-02-28', tax_period: '2026-02', tax_year: null, period_start: '2026-02-01' });
  assert.equal(emp.date, '2026-03-06'); // 7 March 2026 is a Saturday
});

test('audit log records important actions and cannot be altered', () => {
  const actions = all<{ action: string }>('SELECT DISTINCT action FROM audit_logs WHERE organisation_id=?', coA).map((a) => a.action);
  for (const a of ['organisation.created', 'journal.posted', 'journal.reversed', 'invoice.created', 'bank.statement_imported', 'tax_return.approved', 'tax_return.submitted', 'client.practice_authorised'])
    assert.ok(actions.includes(a), `missing audit action ${a}`);
  assert.throws(() => run("UPDATE audit_logs SET action='x'"), /append-only/);
  assert.throws(() => run('DELETE FROM audit_logs'), /append-only/);
});
