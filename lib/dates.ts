// Date helpers working on ISO date strings (YYYY-MM-DD), in South African time (UTC+2, no DST).

export function todayISO(): string {
  return new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 10);
}
export function isISODate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
const toDate = (s: string) => new Date(`${s}T00:00:00Z`);
const fmt = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(s: string, n: number): string {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}
export function daysBetween(a: string, b: string): number {
  return Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86400_000);
}
export function endOfMonth(year: number, month1: number): string {
  return fmt(new Date(Date.UTC(year, month1, 0)));
}
export function addMonths(s: string, n: number): string {
  const d = toDate(s);
  const day = d.getUTCDate();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return fmt(target);
}
export function monthKey(s: string) { return s.slice(0, 7); }

/** Last weekday (Mon–Fri) on or before the date. Public holidays are not modelled. */
export function lastBusinessDayOnOrBefore(s: string): string {
  let d = s;
  while ([0, 6].includes(toDate(d).getUTCDay())) d = addDays(d, -1);
  return d;
}
/** Last weekday of a month. */
export function lastBusinessDayOfMonth(year: number, month1: number): string {
  return lastBusinessDayOnOrBefore(endOfMonth(year, month1));
}

/**
 * Financial year containing `date` for a year-end month. The year is labelled by the calendar year in which it ends,
 * which is how SARS labels years of assessment (2026 = 1 Mar 2025 – 28 Feb 2026 for a February year-end).
 */
export function financialYearFor(date: string, yearEndMonth: number) {
  const y = Number(date.slice(0, 4)), m = Number(date.slice(5, 7));
  const endYear = m > yearEndMonth ? y + 1 : y;
  return financialYear(endYear, yearEndMonth);
}
export function financialYear(endYear: number, yearEndMonth: number) {
  const end = endOfMonth(endYear, yearEndMonth);
  const start = addDays(endOfMonth(endYear - 1, yearEndMonth), 1);
  return { year: endYear, start, end };
}

export function formatDate(s: string | null | undefined): string {
  if (!s) return '—';
  const d = toDate(s.slice(0, 10));
  return d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
export function formatDateTime(s: string | null | undefined): string {
  if (!s) return '—';
  return new Date(s).toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg', dateStyle: 'medium', timeStyle: 'short' });
}

/** Parse common statement date formats into ISO. */
export function parseDate(input: unknown): string | null {
  const s = String(input ?? '').trim();
  if (!s) return null;
  if (isISODate(s.slice(0, 10)) && /^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  let m = s.match(/^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/);
  if (m) return norm(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})$/); // SA convention: day first
  if (m) return norm(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  m = s.match(/^(\d{1,2})[\s\-]([A-Za-z]{3,9})[\s\-,]*(\d{2,4})$/);
  if (m) {
    const mi = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    if (mi >= 0) return norm(m[3].length === 2 ? 2000 + +m[3] : +m[3], mi + 1, +m[1]);
  }
  if (/^\d{8}$/.test(s)) return norm(+s.slice(0, 4), +s.slice(4, 6), +s.slice(6, 8));
  return null;
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function norm(y: number, m: number, d: number) {
  const s = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isISODate(s) ? s : null;
}
