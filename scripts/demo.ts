// Creates a clearly labelled DEMO environment: a fictional company flagged is_demo (a banner shows on every page),
// a fictional practice, and three demo users. None of these figures are real taxpayer records.
//
//   npm run demo            (uses DATA_DIR, default ./data)
//
// Safe to re-run: it stops if the demo owner already exists.
export {};
const { get } = await import('../lib/db.ts');
const users = await import('../lib/users.ts');
const orgs = await import('../lib/orgs.ts');
const ledger = await import('../lib/ledger.ts');
const inv = await import('../lib/invoices.ts');
const bank = await import('../lib/bank.ts');
const assets = await import('../lib/assets.ts');
const returns = await import('../lib/tax/returns.ts');
const compliance = await import('../lib/compliance.ts');
const { addDays, addMonths, todayISO } = await import('../lib/dates.ts');

const PASSWORD = 'DemoPassword1';
const R = (r: number) => Math.round(r * 100);

if (get('SELECT 1 FROM profiles WHERE email=?', 'owner@demo.taxpilot.local')) {
  console.log('The demo data already exists. Sign in as owner@demo.taxpilot.local with password', PASSWORD);
  process.exit(0);
}

function person(email: string, fullName: string) {
  const { user, verifyToken } = users.registerUser({ email, fullName, password: PASSWORD });
  users.verifyEmail(verifyToken);
  return user.id;
}
const owner = person('owner@demo.taxpilot.local', 'Demo Owner');
const bookkeeper = person('bookkeeper@demo.taxpilot.local', 'Demo Bookkeeper');
const practitioner = person('practitioner@demo.taxpilot.local', 'Demo Practitioner');

const orgId = orgs.createOrganisation(owner, {
  name: 'DEMO – Fictional Design Studio (Pty) Ltd', trading_name: 'Demo Studio', entity_type: 'private_company',
  tax_reference: '9000000001', vat_number: '4000000001', paye_reference: '7000000001', vat_period_months: 2, financial_year_end_month: 2,
  contact_email: 'owner@demo.taxpilot.local', ai_document_consent: false, is_demo: true,
});
const practiceId = orgs.createOrganisation(practitioner, { name: 'DEMO – Fictional Tax Practice', entity_type: 'accounting_practice', is_demo: true });
const ctx = { userId: owner, orgId };
orgs.addMember(ctx, 'bookkeeper@demo.taxpilot.local', 'bookkeeper');
orgs.addMember({ userId: practitioner, orgId: practiceId }, 'practitioner@demo.taxpilot.local', 'tax_practitioner');
users.savePractitionerProfile(practitioner, { number: 'DEMO-0001', body: 'Demo controlling body', bodyNumber: 'DEMO' });

const id = (code: string) => ledger.accountByCode(orgId, code)!.id;
const bankAcc = bank.listBankAccounts(ctx)[0];

// Four months of activity ending last month.
const today = todayISO();
const firstMonth = addMonths(`${today.slice(0, 7)}-01`, -4);
const months = [0, 1, 2, 3].map((i) => addMonths(firstMonth, i));
const statement: { date: string; description: string; reference: string | null; amount: number; balance: number | null }[] = [];
let balance = 0;
const onStatement = (date: string, description: string, amount: number) => { balance += amount; statement.push({ date, description, reference: null, amount, balance }); };

const capital = ledger.createDraft(ctx, { date: months[0], description: 'Share capital paid in', lines: [
  { account_id: id('1000'), debit: R(120000) }, { account_id: id('3000'), credit: R(120000) },
] });
ledger.postEntry(ctx, capital);
onStatement(months[0], 'CAPITAL DEPOSIT', R(120000));

const clients = ['Demo Client A', 'Demo Client B', 'Demo Client C'];
let n = 1;
months.forEach((m, i) => {
  for (const [j, client] of clients.entries()) {
    const fee = R([18000, 24500, 9500][j] + i * 750);
    const date = addDays(m, 4 + j * 6);
    const sale = inv.createInvoice(ctx, {
      kind: 'sales', party: client, number: `DEMO-INV-${String(n++).padStart(3, '0')}`, date, dueDate: addDays(date, 30),
      lines: [{ description: 'Design services', account_id: id('4100'), vat_code: 'S', amount_excl: fee }],
    });
    ledger.postEntry(ctx, sale.entryId);
    // Most clients pay within the month; the last month's invoices stay outstanding for the aged debtors report.
    // Months 1-2 payments are already recorded in the books (they auto-match); month 3 payments are only on the bank
    // statement, for the user to match to the invoice on the reconciliation screen.
    const paid = Math.round(fee * 1.15);
    if (i < 2) ledger.postEntry(ctx, inv.recordInvoicePayment(ctx, sale.invoiceId, { date: addDays(date, 21), amount: paid, bankAccountId: id('1000') }));
    if (i < 3 && !(i === 2 && j === 2)) onStatement(addDays(date, 21), `PAYMENT ${client.toUpperCase()}`, paid);
  }
  const rent = inv.createExpense(ctx, { date: addDays(m, 0), supplier: 'Demo Landlord', description: 'Office rent', account_id: id('6100'), paidFromAccountId: id('1000'), amountIncl: R(14950), vatCode: 'IS' });
  ledger.postEntry(ctx, rent.entryId);
  onStatement(addDays(m, 0), 'DEMO LANDLORD RENT', -R(14950));
  const software = inv.createExpense(ctx, { date: addDays(m, 9), supplier: 'Demo Software Co', description: 'Design software subscription', account_id: id('6030'), paidFromAccountId: id('1000'), amountIncl: R(1840), vatCode: 'IS' });
  ledger.postEntry(ctx, software.entryId);
  onStatement(addDays(m, 9), 'DEMO SOFTWARE SUBSCRIPTION', -R(1840));
  const salaries = ledger.createDraft(ctx, { date: addDays(m, 24), description: 'Salaries (demo)', lines: [
    { account_id: id('6120'), debit: R(32000) }, { account_id: id('1000'), credit: R(28100) }, { account_id: id('2300'), credit: R(3580) }, { account_id: id('2310'), credit: R(320) },
  ] });
  ledger.postEntry(ctx, salaries);
  onStatement(addDays(m, 24), 'SALARIES', -R(28100));
  onStatement(addDays(m, 27), 'MONTHLY ACCOUNT FEE', -R(185)); // left for the user to categorise
});

// A purchase invoice still owed, and a laptop to depreciate.
const purchase = inv.createInvoice(ctx, { kind: 'purchase', party: 'Demo Print Supplier', partyVat: '4000000002', number: 'DEMO-SUP-17', date: addDays(months[3], 3), dueDate: addDays(months[3], 33),
  lines: [{ description: 'Printing for client project', account_id: id('5000'), vat_code: 'IS', amount_excl: R(6200) }] });
ledger.postEntry(ctx, purchase.entryId);
const laptop = inv.createExpense(ctx, { date: addDays(months[1], 12), supplier: 'Demo Computer Store', description: 'Laptop', account_id: id('1520'), paidFromAccountId: id('1000'), amountIncl: R(28750), vatCode: 'IS' });
ledger.postEntry(ctx, laptop.entryId);
onStatement(addDays(months[1], 12), 'DEMO COMPUTER STORE', -R(28750));
assets.addAsset(ctx, { description: 'Laptop (demo)', date: addDays(months[1], 12), cost: R(25000), accountId: id('1520'), lifeMonths: 36, wearYears: 3 });
onStatement(addDays(months[3], 16), 'UNKNOWN DEPOSIT', R(2300)); // an exception for the reconciliation screen

// A draft the bookkeeper captured, waiting for the owner to post.
ledger.createDraft({ userId: bookkeeper, orgId }, { date: addDays(months[3], 20), description: 'Client lunch (captured by bookkeeper)', lines: [
  { account_id: id('6050'), debit: R(860) }, { account_id: id('1000'), credit: R(860) },
] });

statement.sort((a, b) => a.date.localeCompare(b.date));
let running = 0;
for (const t of statement) { running += t.amount; t.balance = running; }
const imported = bank.importTransactions(ctx, bankAcc.id, statement.filter((t) => t.date <= today));

// A VAT201 draft for the last completed two-month period ending in an even month (the demo's VAT category).
const lastEven = [3, 2, 1].map((i) => months[i]).find((m) => Number(m.slice(5, 7)) % 2 === 0)!;
let vatNote = '';
try {
  const r = returns.createReturn(ctx, { type: 'VAT201', month: lastEven.slice(0, 7) });
  vatNote = `VAT201 draft for the period ending ${lastEven.slice(0, 7)}.`;
} catch (e) { vatNote = `VAT201 not created: ${(e as Error).message}`; }

// The demo company authorises the demo practice, which assigns its practitioner.
orgs.authorisePractice(ctx, orgs.getOrganisation(practiceId).invite_code!);
const client = orgs.listClients({ userId: practitioner, orgId: practiceId })[0];
orgs.assignStaff({ userId: practitioner, orgId: practiceId }, client.id, practitioner, 'tax_practitioner');
compliance.ensureDeadlines(orgId);
compliance.syncRecommendations(ctx);

console.log(`Demo environment created (every page shows a DEMO banner; the figures are fictional).
  Owner:          owner@demo.taxpilot.local
  Bookkeeper:     bookkeeper@demo.taxpilot.local
  Practitioner:   practitioner@demo.taxpilot.local
  Password (all): ${PASSWORD}
  Bank lines imported: ${imported.imported}, auto-matched: ${imported.autoMatched}, suggested: ${imported.suggested}
  ${vatNote}
  Tax rules are seeded UNVERIFIED: a platform admin must verify them before a return can be approved.`);
