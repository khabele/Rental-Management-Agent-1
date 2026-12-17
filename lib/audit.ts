import { run, uuid } from './db.ts';

export type Actor = 'user' | 'agent' | 'system';

/** Append an immutable audit event. */
export function audit(e: {
  orgId?: string | null; userId?: string | null; actor?: Actor; action: string;
  resourceType?: string; resourceId?: string | null; metadata?: Record<string, unknown>;
}) {
  run(
    'INSERT INTO audit_logs (id, organisation_id, user_id, actor, action, resource_type, resource_id, metadata) VALUES (?,?,?,?,?,?,?,?)',
    uuid(), e.orgId ?? null, e.userId ?? null, e.actor ?? 'user', e.action, e.resourceType ?? null, e.resourceId ?? null,
    JSON.stringify(e.metadata ?? {}),
  );
}
