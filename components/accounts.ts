import { listAccounts } from '@/lib/ledger.ts';
import type { Ctx } from '@/lib/access.ts';
export const accountOptions = (ctx: Ctx) => listAccounts(ctx, { activeOnly: true }).map((x) => ({ id: x.id, code: x.account_code, name: x.account_name, type: x.account_type, subtype: x.subtype }));
export const TREATMENTS: Record<string, string> = { deductible: 'Deductible', non_deductible: 'Not deductible', capital: 'Capital', review: 'Review', not_applicable: '—' };
