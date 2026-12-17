// Session handling for the web app (server only). The session token is an httpOnly cookie; the database holds
// only its hash. The current organisation is a separate cookie, re-validated against the database on every request.
import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import * as users from './users.ts';
import { accessibleOrganisations, resolveAccess, isPlatformAdmin, type Ctx, type Access } from './access.ts';
import { getOrganisation, type Organisation } from './orgs.ts';
import type { Permission } from './constants.ts';

const SESSION = 'tp_session';
const ORG = 'tp_org';
const secure = process.env.NODE_ENV === 'production' && process.env.INSECURE_COOKIES !== '1';

export async function setSessionCookie(token: string) {
  (await cookies()).set(SESSION, token, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: 60 * 60 * 24 * 14 });
}
export async function sessionToken() {
  return (await cookies()).get(SESSION)?.value;
}
export async function clearSession() {
  const c = await cookies();
  const t = c.get(SESSION)?.value;
  if (t) users.destroySession(t);
  c.delete(SESSION);
}
export async function setCurrentOrg(orgId: string) {
  (await cookies()).set(ORG, orgId, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: 60 * 60 * 24 * 365 });
}

export const currentUser = cache(async () => users.sessionUser(await sessionToken()));

export async function requireUser() {
  const s = await currentUser();
  if (!s) redirect('/login');
  return s;
}

export type AppContext = {
  ctx: Ctx; user: users.Profile; org: Organisation; access: Access; orgs: ReturnType<typeof accessibleOrganisations>;
  can: (p: Permission) => boolean; stepUpFresh: boolean; admin: boolean;
};

/** The signed-in user and their current organisation. Redirects to login / onboarding when missing. */
export const appContext = cache(async (): Promise<AppContext> => {
  const s = await requireUser();
  const orgs = accessibleOrganisations(s.user.id);
  if (!orgs.length) redirect('/onboarding');
  const wanted = (await cookies()).get(ORG)?.value;
  const chosen = orgs.find((o) => o.id === wanted) ?? orgs[0];
  const access = resolveAccess(s.user.id, chosen.id);
  if (!access) redirect('/onboarding');
  return {
    ctx: { userId: s.user.id, orgId: chosen.id }, user: s.user, org: getOrganisation(chosen.id), access, orgs,
    can: (p) => access.permissions.has(p), stepUpFresh: users.recentlyVerified(s.lastVerifiedAt), admin: isPlatformAdmin(s.user.id),
  };
});
