// Accounts, password hashing, server-side sessions and one-time tokens. No Next.js imports (testable).
import crypto from 'node:crypto';
import { get, run, tx, uuid, UserError } from './db.ts';
import { audit } from './audit.ts';

const SESSION_HOURS = 12;
export const STEP_UP_MINUTES = 15;

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}
export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'base64'), expected.length, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return crypto.timingSafeEqual(actual, expected);
}

export function validatePassword(pw: string) {
  if (pw.length < 10) throw new UserError('Use a password of at least 10 characters.');
  if (pw.length > 200) throw new UserError('That password is too long.');
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw new UserError('Use letters and at least one number in your password.');
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type Profile = {
  id: string; email: string; full_name: string; phone: string | null; preferred_language: string;
  email_verified_at: string | null; is_platform_admin: number; created_at: string;
};

export function registerUser(input: { email: string; fullName: string; password: string; phone?: string }): { user: Profile; verifyToken: string } {
  const email = input.email.trim().toLowerCase();
  const fullName = input.fullName.trim();
  if (!EMAIL_RE.test(email)) throw new UserError('Enter a valid email address.');
  if (fullName.length < 2) throw new UserError('Enter your full name.');
  validatePassword(input.password);
  if (get('SELECT 1 FROM profiles WHERE email=?', email)) throw new UserError('An account with this email already exists. Sign in or reset your password.');
  const id = uuid();
  return tx(() => {
    run('INSERT INTO profiles (id, email, full_name, phone, password_hash) VALUES (?,?,?,?,?)', id, email, fullName, input.phone?.trim() || null, hashPassword(input.password));
    audit({ userId: id, action: 'user.registered', resourceType: 'profile', resourceId: id });
    return { user: getProfile(id)!, verifyToken: createToken(id, 'verify_email', 48) };
  });
}

export function getProfile(id: string): Profile | undefined {
  return get<Profile>('SELECT id, email, full_name, phone, preferred_language, email_verified_at, is_platform_admin, created_at FROM profiles WHERE id=?', id);
}

// Simple in-memory throttle against password guessing (per email).
const attempts = new Map<string, { n: number; until: number }>();
export function authenticate(emailInput: string, password: string): Profile {
  const email = emailInput.trim().toLowerCase();
  const a = attempts.get(email);
  if (a && a.n >= 5 && a.until > Date.now()) throw new UserError('Too many attempts. Wait 15 minutes or reset your password.');
  const row = get<{ id: string; password_hash: string }>('SELECT id, password_hash FROM profiles WHERE email=?', email);
  // Always run a hash to keep timing similar whether or not the account exists.
  const ok = row ? verifyPassword(password, row.password_hash) : (verifyPassword(password, 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '=='), false);
  if (!row || !ok) {
    const cur = attempts.get(email);
    attempts.set(email, { n: (cur && cur.until > Date.now() ? cur.n : 0) + 1, until: Date.now() + 15 * 60_000 });
    audit({ userId: row?.id ?? null, action: 'auth.login_failed', metadata: { email } });
    throw new UserError('Email or password is incorrect.');
  }
  attempts.delete(email);
  audit({ userId: row.id, action: 'auth.login' });
  return getProfile(row.id)!;
}

export function createSession(userId: string): string {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString();
  run('INSERT INTO sessions (token_hash, user_id, expires_at, last_verified_at) VALUES (?,?,?,?)', sha256(token), userId, expires, new Date().toISOString());
  run('DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString());
  return token;
}
export function sessionUser(token: string | undefined): { user: Profile; lastVerifiedAt: string | null } | null {
  if (!token) return null;
  const s = get<{ user_id: string; expires_at: string; last_verified_at: string | null }>('SELECT user_id, expires_at, last_verified_at FROM sessions WHERE token_hash=?', sha256(token));
  if (!s || s.expires_at < new Date().toISOString()) return null;
  const user = getProfile(s.user_id);
  return user ? { user, lastVerifiedAt: s.last_verified_at } : null;
}
export function destroySession(token: string) {
  run('DELETE FROM sessions WHERE token_hash=?', sha256(token));
}
/** Step-up verification: re-enter the password before a sensitive action. */
export function confirmPassword(token: string, userId: string, password: string) {
  const row = get<{ password_hash: string }>('SELECT password_hash FROM profiles WHERE id=?', userId);
  if (!row || !verifyPassword(password, row.password_hash)) {
    audit({ userId, action: 'auth.step_up_failed' });
    throw new UserError('Password is incorrect.');
  }
  run('UPDATE sessions SET last_verified_at=? WHERE token_hash=?', new Date().toISOString(), sha256(token));
}
export function recentlyVerified(lastVerifiedAt: string | null): boolean {
  return !!lastVerifiedAt && Date.now() - new Date(lastVerifiedAt).getTime() < STEP_UP_MINUTES * 60_000;
}

export function createToken(userId: string, kind: 'verify_email' | 'reset_password', hours: number): string {
  const token = crypto.randomBytes(32).toString('base64url');
  run('INSERT INTO auth_tokens (token_hash, user_id, kind, expires_at) VALUES (?,?,?,?)', sha256(token), userId, kind, new Date(Date.now() + hours * 3600_000).toISOString());
  return token;
}
function useToken(token: string, kind: string): string {
  const t = get<{ user_id: string; expires_at: string; used_at: string | null }>('SELECT user_id, expires_at, used_at FROM auth_tokens WHERE token_hash=? AND kind=?', sha256(token), kind);
  if (!t || t.used_at || t.expires_at < new Date().toISOString()) throw new UserError('This link is invalid or has expired. Request a new one.');
  run('UPDATE auth_tokens SET used_at=? WHERE token_hash=?', new Date().toISOString(), sha256(token));
  return t.user_id;
}
export function verifyEmail(token: string) {
  const userId = useToken(token, 'verify_email');
  run('UPDATE profiles SET email_verified_at=COALESCE(email_verified_at, ?) WHERE id=?', new Date().toISOString(), userId);
  audit({ userId, action: 'user.email_verified' });
  return userId;
}
export function requestPasswordReset(emailInput: string): { userId: string; token: string } | null {
  const row = get<{ id: string }>('SELECT id FROM profiles WHERE email=?', emailInput.trim().toLowerCase());
  if (!row) return null;
  audit({ userId: row.id, action: 'auth.password_reset_requested' });
  return { userId: row.id, token: createToken(row.id, 'reset_password', 1) };
}
export function resetPassword(token: string, password: string) {
  validatePassword(password);
  tx(() => {
    const userId = useToken(token, 'reset_password');
    run('UPDATE profiles SET password_hash=? WHERE id=?', hashPassword(password), userId);
    run('DELETE FROM sessions WHERE user_id=?', userId); // sign out everywhere
    audit({ userId, action: 'auth.password_reset' });
  });
}
export function updateProfile(userId: string, input: { fullName: string; phone: string; language: string }) {
  if (input.fullName.trim().length < 2) throw new UserError('Enter your full name.');
  run('UPDATE profiles SET full_name=?, phone=?, preferred_language=? WHERE id=?', input.fullName.trim(), input.phone.trim() || null, input.language || 'en', userId);
  audit({ userId, action: 'user.profile_updated' });
}
export function savePractitionerProfile(userId: string, input: { number: string; body: string; bodyNumber: string }) {
  run(
    `INSERT INTO practitioner_profiles (user_id, practitioner_number, controlling_body, controlling_body_number, registration_status)
     VALUES (?,?,?,?,'unverified')
     ON CONFLICT(user_id) DO UPDATE SET practitioner_number=excluded.practitioner_number, controlling_body=excluded.controlling_body,
       controlling_body_number=excluded.controlling_body_number, registration_status='unverified', updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    userId, input.number.trim() || null, input.body.trim() || null, input.bodyNumber.trim() || null,
  );
  audit({ userId, action: 'practitioner.profile_saved', metadata: { number: input.number, body: input.body } });
}

/** Change password while signed in: requires the current password; other sessions are signed out. */
export function changePassword(userId: string, currentToken: string, current: string, next: string) {
  const row = get<{ password_hash: string }>('SELECT password_hash FROM profiles WHERE id=?', userId);
  if (!row || !verifyPassword(current, row.password_hash)) throw new UserError('Your current password is incorrect.');
  validatePassword(next);
  tx(() => {
    run('UPDATE profiles SET password_hash=? WHERE id=?', hashPassword(next), userId);
    run('DELETE FROM sessions WHERE user_id=? AND token_hash!=?', userId, sha256(currentToken));
    audit({ userId, action: 'auth.password_changed' });
  });
}
