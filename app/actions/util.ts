// Helpers shared by server actions. Not a 'use server' module itself.
import 'server-only';
import { revalidatePath } from 'next/cache';
import { UserError } from '@/lib/db.ts';
import { parseMoney } from '@/lib/money.ts';
import { appContext, sessionToken, type AppContext } from '@/lib/session.ts';
import { confirmPassword } from '@/lib/users.ts';
import type { FormState } from '@/components/ActionForm';

export type Result<T> = { ok: true; value: T } | { ok: false; state: FormState };

/** Run a service call for the current user and organisation; turn validation / permission errors into form errors. */
export async function act<T>(fn: (a: AppContext) => T | Promise<T>): Promise<Result<T>> {
  const a = await appContext();
  try {
    return { ok: true, value: await fn(a) };
  } catch (e) {
    if (e instanceof UserError) return { ok: false, state: { error: e.message } };
    console.error(e);
    return { ok: false, state: { error: 'Something went wrong. Please try again.' } };
  }
}

export function done(message: string, path = '/'): FormState {
  revalidatePath(path, 'layout');
  return { ok: message };
}

export const s = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();
export const has = (fd: FormData, k: string) => fd.get(k) === 'on' || fd.get(k) === 'true' || fd.get(k) === '1';
export function money(fd: FormData, k: string, label = 'amount', opts: { optional?: boolean; allowNegative?: boolean } = {}): number {
  const raw = s(fd, k);
  if (!raw && opts.optional) return 0;
  const v = parseMoney(raw);
  if (v == null) throw new UserError(`Enter a valid ${label}.`);
  if (v < 0 && !opts.allowNegative) throw new UserError(`The ${label} cannot be negative.`);
  return v;
}

/** Sensitive actions require the password to be re-entered (step-up). Returns true once confirmed. */
export async function stepUp(a: AppContext, fd: FormData): Promise<boolean> {
  if (a.stepUpFresh && !s(fd, 'password')) return true;
  const token = await sessionToken();
  if (!token) throw new UserError('Your session has ended. Sign in again.');
  if (!s(fd, 'password')) throw new UserError('Re-enter your password to confirm this action.');
  confirmPassword(token, a.user.id, String(fd.get('password')));
  return true;
}
