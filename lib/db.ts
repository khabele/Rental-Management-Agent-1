// Database access. Pure Node (no Next.js imports) so the service layer and tests can use it directly.
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const SCHEMA = path.join(process.cwd(), 'lib', 'schema.sql');

type G = typeof globalThis & { __taxpilotDb?: DatabaseSync; __taxpilotSeeded?: boolean };

function open(): DatabaseSync {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true, mode: 0o700 });
  const d = new DatabaseSync(path.join(DATA_DIR, 'taxpilot.db'));
  d.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  d.exec(fs.readFileSync(SCHEMA, 'utf8'));
  return d;
}

export function db(): DatabaseSync {
  const g = globalThis as G;
  if (!g.__taxpilotDb) {
    g.__taxpilotDb = open();
    if (!g.__taxpilotSeeded) {
      g.__taxpilotSeeded = true;
      for (const fn of seeders) fn();
    }
  }
  return g.__taxpilotDb;
}

// Reference-data seeders (plans, tax codes, tax rules) register themselves here; they must be idempotent.
const seeders: (() => void)[] = [];
export function registerSeeder(fn: () => void) {
  seeders.push(fn);
  if ((globalThis as G).__taxpilotDb) fn();
}

export type Param = string | number | null;

// node:sqlite returns null-prototype rows; copy them to plain objects so they can cross into client components.
export function all<T>(sql: string, ...params: Param[]): T[] {
  return db().prepare(sql).all(...params).map((r) => ({ ...r })) as T[];
}
export function get<T>(sql: string, ...params: Param[]): T | undefined {
  const r = db().prepare(sql).get(...params);
  return (r ? { ...r } : undefined) as T | undefined;
}
export function run(sql: string, ...params: Param[]) {
  const r = db().prepare(sql).run(...params);
  return { changes: Number(r.changes) };
}

let depth = 0;
/** Run fn in a transaction (nested calls join the outer transaction). */
export function tx<T>(fn: () => T): T {
  const d = db();
  if (depth > 0) return fn();
  d.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const r = fn();
    d.exec('COMMIT');
    return r;
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  } finally {
    depth--;
  }
}

export const uuid = () => crypto.randomUUID();
export const nowISO = () => new Date().toISOString();

/** Errors whose message is safe and useful to show to the user. */
export class UserError extends Error {}
export class AccessDenied extends UserError {}
