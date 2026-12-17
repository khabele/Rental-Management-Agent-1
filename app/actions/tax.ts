'use server';
import { redirect } from 'next/navigation';
import { UserError } from '@/lib/db.ts';
import { parseMoney } from '@/lib/money.ts';
import * as R from '@/lib/tax/returns.ts';
import { requireAccess } from '@/lib/access.ts';
import type { FormState } from '@/components/ActionForm';
import { BOOL_KEYS, COUNT_KEYS, editableKeys } from '@/components/taxLabels';
import { act, done, has, money, s, stepUp } from './util';

export async function createReturn(_: FormState, fd: FormData): Promise<FormState> {
  const type = s(fd, 'type');
  const r = await act(({ ctx }) => R.createReturn(ctx, {
    type, taxYear: Number(s(fd, 'tax_year')) || undefined, month: s(fd, 'month') || undefined,
    provisionalPeriod: Number(s(fd, 'provisional_period')) || undefined, emp501: (s(fd, 'emp501') || undefined) as 'interim' | 'annual' | undefined,
  }));
  if (!r.ok) return r.state;
  redirect(`/tax/${r.value}`);
}

export async function saveInputs(_: FormState, fd: FormData): Promise<FormState> {
  const id = s(fd, 'id');
  const r = await act(({ ctx }) => {
    const { inputs } = R.returnDetail(ctx, id);
    const overrides: Record<string, unknown> = {};
    for (const k of editableKeys(inputs)) {
      let v: unknown;
      if (BOOL_KEYS.has(k)) v = has(fd, `in_${k}`);
      else {
        const raw = s(fd, `in_${k}`);
        if (raw === '') v = inputs[k] === null ? null : 0;
        else if (COUNT_KEYS.has(k)) { v = Number(raw); if (!Number.isInteger(v) || (v as number) < 0) throw new UserError(`Enter a whole number for ${k.replace(/_/g, ' ')}.`); }
        else { v = parseMoney(raw); if (v == null) throw new UserError(`Enter a valid amount for ${k.replace(/_/g, ' ')}.`); }
      }
      if (v !== inputs[k]) overrides[k] = v;
    }
    R.saveOverrides(ctx, id, overrides, has(fd, 'confirmed'));
    return Object.keys(overrides).length;
  });
  if (!r.ok) return r.state;
  return done(`Saved${r.value ? ` (${r.value} value${r.value === 1 ? '' : 's'} changed)` : ''} and recalculated.`, '/tax');
}

export async function refreshReturn(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => R.refreshInputs(ctx, s(fd, 'id')));
  if (!r.ok) return r.state;
  return done('Inputs refreshed from your records and recalculated. Confirm them again.', '/tax');
}

export async function sendForApproval(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => R.sendForApproval(ctx, s(fd, 'id')));
  if (!r.ok) return r.state;
  return done('Sent for approval.', '/tax');
}

export async function approveReturn(_: FormState, fd: FormData): Promise<FormState> {
  const decision = s(fd, 'decision') === 'rejected' ? 'rejected' : 'approved';
  const r = await act(async (a) => {
    const ok = await stepUp(a, fd);
    return R.approveReturn(a.ctx, s(fd, 'id'), { decision, comments: s(fd, 'comments'), declarationAccepted: has(fd, 'declaration'), stepUpVerified: ok });
  });
  if (!r.ok) return r.state;
  return done(decision === 'approved' ? 'Approved. Your name, role and the time are recorded.' : 'Returned to the preparer.', '/tax');
}

export async function markReady(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => R.markReadyForSubmission(ctx, s(fd, 'id')));
  if (!r.ok) return r.state;
  return done('Ready for submission. File it on SARS eFiling, then record the submission here.', '/tax');
}

export async function recordSubmission(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(async (a) => {
    const ok = await stepUp(a, fd);
    return R.recordSubmission(a.ctx, s(fd, 'id'), { method: s(fd, 'method') as 'efiling_manual' | 'branch', reference: s(fd, 'reference'), date: s(fd, 'date'), stepUpVerified: ok });
  });
  if (!r.ok) return r.state;
  return done('Submission recorded. Record SARS\'s acknowledgement when you receive it.', '/tax');
}

export async function recordResponse(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => R.recordSarsResponse(ctx, s(fd, 'id'), { outcome: s(fd, 'outcome') as 'acknowledged' | 'rejected', reference: s(fd, 'reference'), details: s(fd, 'details') }));
  if (!r.ok) return r.state;
  return done('SARS response recorded.', '/tax');
}

export async function startCorrection(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => R.startCorrection(ctx, s(fd, 'id')));
  if (!r.ok) return r.state;
  return done('The return is back in draft for correction.', '/tax');
}

export async function recordAssessment(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => R.recordAssessment(ctx, s(fd, 'id'), { reference: s(fd, 'reference'), amount: money(fd, 'amount', 'assessed amount', { allowNegative: true }), date: s(fd, 'date') }));
  if (!r.ok) return r.state;
  const diff = r.value.difference;
  return done(diff ? `Assessment recorded. It differs from TaxPilot's calculation by R ${(diff / 100).toFixed(2)} – review it and dispute if needed.` : 'Assessment recorded; it agrees with the calculation.', '/tax');
}

export async function resolveAssessment(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => R.resolveAssessment(ctx, s(fd, 'assessment'), s(fd, 'status') === 'disputed' ? 'disputed' : 'resolved'));
  if (!r.ok) return r.state;
  return done('Saved.', '/tax');
}

export async function recordTaxPayment(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ ctx }) => R.recordTaxPayment(ctx, { taxType: s(fd, 'tax_type'), returnId: s(fd, 'id') || null, date: s(fd, 'date'), amount: money(fd, 'amount'), reference: s(fd, 'reference') }));
  if (!r.ok) return r.state;
  return done('Payment recorded.', '/tax');
}

// ---------------------------------------------------------------- rule versions (tax practitioners / platform admins)
export async function verifyRule(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(async (a) => { await stepUp(a, fd); R.verifyRuleVersion(a.user.id, s(fd, 'id'), s(fd, 'note')); });
  if (!r.ok) return r.state;
  return done('Rule version verified. Returns using it can now be sent for approval.', '/tax');
}
export async function newRuleVersion(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(async (a) => {
    requireAccess(a.ctx, 'view');
    await stepUp(a, fd);
    return R.createRuleVersion(a.user.id, s(fd, 'base'), String(fd.get('parameters') ?? ''), { from: s(fd, 'from'), to: s(fd, 'to') || null, reference: s(fd, 'reference'), url: s(fd, 'url'), note: s(fd, 'note') });
  });
  if (!r.ok) return r.state;
  return done('New unverified version created. Have it verified before use.', '/tax');
}
export async function supersede(_: FormState, fd: FormData): Promise<FormState> {
  const r = await act(({ user }) => R.supersedeOlder(user.id, s(fd, 'id')));
  if (!r.ok) return r.state;
  return done('Older versions superseded.', '/tax');
}
