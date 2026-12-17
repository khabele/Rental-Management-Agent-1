import { appContext } from '@/lib/session.ts';
import { buildReport } from '@/lib/reportTables.ts';
import { writeXlsx, toCSV } from '@/lib/sheets.ts';
import { requireAccess } from '@/lib/access.ts';
import { audit } from '@/lib/audit.ts';
import { UserError } from '@/lib/db.ts';
import { todayISO, addMonths, isISODate } from '@/lib/dates.ts';

export async function GET(req: Request) {
  const a = await appContext();
  const u = new URL(req.url);
  try {
    requireAccess(a.ctx, 'export');
    const to = isISODate(u.searchParams.get('to')) ? u.searchParams.get('to')! : todayISO();
    const from = isISODate(u.searchParams.get('from')) ? u.searchParams.get('from')! : addMonths(to, -12);
    const report = buildReport(a.ctx, u.searchParams.get('report') ?? '', from, to, { account: u.searchParams.get('account') ?? undefined });
    const format = u.searchParams.get('format') === 'csv' ? 'csv' : 'xlsx';
    audit({ orgId: a.org.id, userId: a.user.id, action: 'report.exported', metadata: { report: report.title, format, from, to } });
    const base = `${report.title} ${to}`.replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-');
    if (format === 'csv') {
      const s = report.sheets[0];
      const rows = s.rows.map((r) => r.map((c, i) => (typeof c === 'number' && s.moneyCols.includes(i) ? (c / 100).toFixed(2) : c)));
      return new Response('\ufeff' + toCSV(rows), { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${base}.csv"` } });
    }
    const title = [[report.title], [report.subtitle], []];
    const bytes = writeXlsx(report.sheets.map((s) => ({ name: s.name, rows: [...title, ...s.rows], moneyCols: s.moneyCols, boldRows: [0, ...s.boldRows.map((b) => b + title.length)] })));
    return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${base}.xlsx"` } });
  } catch (e) {
    return new Response(e instanceof UserError ? e.message : 'Export failed', { status: e instanceof UserError ? 400 : 500 });
  }
}
