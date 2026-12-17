// Agent tools without calling the model: agents can read and draft, never post; money is shown in rand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'taxpilot-agents-'));
const users = await import('../lib/users.ts');
const orgs = await import('../lib/orgs.ts');
const ledger = await import('../lib/ledger.ts');
const { runAgentTool } = await import('../lib/ai/agents.ts');
const { maskSensitive } = await import('../lib/ai/client.ts');

const { user } = users.registerUser({ email: 'owner@example.com', fullName: 'Olive Owner', password: 'Password123' });
const orgId = orgs.createOrganisation(user.id, { name: 'Olive Café (Pty) Ltd', entity_type: 'private_company', vat_number: '4111111111' });
const ctx = { userId: user.id, orgId };

test('bookkeeping agent drafts a journal in rand; the draft cannot be posted by an agent', async () => {
  const { result, drafts } = await runAgentTool(ctx, 'bookkeeping', 'draft_journal', {
    date: '2026-06-01', description: 'Owner loan received',
    lines: [{ account_code: '1000', debit: 2500.5, credit: 0, description: '', vat_code: '' }, { account_code: '2600', debit: 0, credit: 2500.5, description: '', vat_code: '' }],
  });
  const id = (result as { draft_entry_id: string }).draft_entry_id;
  assert.equal(drafts.length, 1);
  const lines = ledger.entryLines(ctx, id);
  assert.equal(lines[0].debit, 250050);
  assert.throws(() => ledger.postEntry({ ...ctx, agent: 'bookkeeping' }, id), /AI assistant cannot/);
  ledger.postEntry(ctx, id);
  const tb = (await runAgentTool(ctx, 'bookkeeping', 'trial_balance', { as_at: '2026-06-30' })).result as { rows: { account_code: string; balance: number }[] };
  assert.equal(tb.rows.find((r) => r.account_code === '1000')!.balance, 2500.5);
});

test('agent tools reject unknown accounts and bad dates with a helpful message', async () => {
  await assert.rejects(runAgentTool(ctx, 'bookkeeping', 'draft_expense', { date: '2026-06-02', supplier: '', description: 'Coffee', account_code: '9999', paid_from_account_code: '1000', amount_incl: 50, vat_code: '', document_id: '' }), /No account with code/);
  await assert.rejects(runAgentTool(ctx, 'bookkeeping', 'trial_balance', { as_at: '01/06/2026' }), /YYYY-MM-DD/);
});

test('tax agent creates a draft return from the engine; it cannot approve', async () => {
  const { result } = await runAgentTool(ctx, 'tax', 'create_return_draft', { type: 'VAT201', tax_year: 0, month: '2026-06', provisional_period: 0, emp501: 'none' });
  const r = result as { return_id: string; validation: { errors: string[] } };
  assert.ok(r.return_id);
  assert.ok(r.validation.errors.some((e) => /verified/.test(e)), 'unverified VAT rule must be reported');
  const rules = (await runAgentTool(ctx, 'tax', 'tax_rules', {})).result as { status: string }[];
  assert.ok(rules.every((x) => x.status === 'unverified'));
});

test('sensitive numbers are masked before reaching the model', () => {
  const s = maskSensitive('ID 8001015009087, card 4111111111111111, tax ref 9123456789');
  assert.ok(!s.includes('8001015009087') && !s.includes('4111111111111111'));
  assert.ok(s.includes('9123456789') && s.includes('1111'));
});
