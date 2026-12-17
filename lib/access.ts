// Tenant isolation and role-based access. Every service function takes a Ctx and calls requireAccess first.
// This is the application's equivalent of row-level security: access is resolved from the database on every call
// (memberships and client authorisations), never from the browser.
import { AccessDenied, all, get } from './db.ts';
import { ROLE_PERMISSIONS, type Permission, type Role } from './constants.ts';

export type Ctx = {
  userId: string;
  orgId: string;
  /** Set when an AI agent acts on the user's behalf. Agents can only ever draft. */
  agent?: string;
};

export type Access = { roles: Role[]; via: 'member' | 'client' | 'both'; permissions: Set<Permission> };

export function resolveAccess(userId: string, orgId: string): Access | null {
  const member = all<{ role: Role }>(
    "SELECT role FROM organisation_members WHERE organisation_id=? AND user_id=? AND status='active'", orgId, userId,
  ).map((r) => r.role);
  const now = new Date().toISOString();
  const client = all<{ role: Role }>(
    `SELECT ca.permission_type AS role
       FROM client_authorisations ca
       JOIN clients c ON c.id = ca.client_id
       JOIN organisation_members pm ON pm.organisation_id = c.practice_organisation_id AND pm.user_id = ca.authorised_user_id AND pm.status = 'active'
      WHERE c.client_organisation_id = ? AND ca.authorised_user_id = ?
        AND c.engagement_status = 'active' AND ca.revoked_at IS NULL
        AND (ca.expires_at IS NULL OR ca.expires_at > ?)`,
    orgId, userId, now,
  ).map((r) => r.role);
  if (!member.length && !client.length) return null;
  const roles = Array.from(new Set([...member, ...client]));
  const permissions = new Set<Permission>(roles.flatMap((r) => ROLE_PERMISSIONS[r]));
  return { roles, via: member.length && client.length ? 'both' : member.length ? 'member' : 'client', permissions };
}

const AGENT_FORBIDDEN: Permission[] = ['post', 'approve_tax', 'submit_tax', 'manage_org', 'manage_clients'];

export function requireAccess(ctx: Ctx, permission: Permission = 'view'): Access {
  const access = resolveAccess(ctx.userId, ctx.orgId);
  if (!access) throw new AccessDenied('You do not have access to this organisation.');
  if (ctx.agent && AGENT_FORBIDDEN.includes(permission))
    throw new AccessDenied('The AI assistant cannot do this. A person with the right authority must do it in the app.');
  if (!access.permissions.has(permission))
    throw new AccessDenied(`Your role (${access.roles.join(', ')}) does not allow this action.`);
  return access;
}

export function can(ctx: Ctx, permission: Permission): boolean {
  try { requireAccess(ctx, permission); return true; } catch { return false; }
}

/** Check that a row belongs to the context's organisation (prevents cross-tenant id guessing). */
export function ownedRow<T>(table: string, id: string, orgId: string, what = 'Record'): T {
  if (!/^[a-z_]+$/.test(table)) throw new Error('bad table');
  const row = get<T>(`SELECT * FROM ${table} WHERE id=? AND organisation_id=?`, String(id ?? ''), orgId);
  if (!row) throw new AccessDenied(`${what} not found.`);
  return row;
}

export function isPlatformAdmin(userId: string): boolean {
  return get<{ a: number }>('SELECT is_platform_admin AS a FROM profiles WHERE id=?', userId)?.a === 1;
}

/** Organisations a user can open: their own memberships plus clients they're actively authorised for. */
export function accessibleOrganisations(userId: string) {
  const now = new Date().toISOString();
  return all<{ id: string; name: string; entity_type: string; is_practice: number; is_demo: number; via: string; roles: string }>(
    `SELECT o.id, o.name, o.entity_type, o.is_practice, o.is_demo, x.via, GROUP_CONCAT(DISTINCT x.role) AS roles FROM (
        SELECT organisation_id AS org, role, 'member' AS via FROM organisation_members WHERE user_id=? AND status='active'
        UNION ALL
        SELECT c.client_organisation_id, ca.permission_type, 'client'
          FROM client_authorisations ca JOIN clients c ON c.id=ca.client_id
          JOIN organisation_members pm ON pm.organisation_id=c.practice_organisation_id AND pm.user_id=ca.authorised_user_id AND pm.status='active'
         WHERE ca.authorised_user_id=? AND c.engagement_status='active' AND ca.revoked_at IS NULL AND (ca.expires_at IS NULL OR ca.expires_at > ?)
      ) x JOIN organisations o ON o.id = x.org
      GROUP BY o.id ORDER BY x.via DESC, o.name`,
    userId, userId, now,
  );
}
