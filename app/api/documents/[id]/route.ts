import { appContext } from '@/lib/session.ts';
import { readDocumentFile } from '@/lib/documents.ts';
import { UserError } from '@/lib/db.ts';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const a = await appContext();
  try {
    const { doc, bytes } = readDocumentFile(a.ctx, id);
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': doc.mime_type,
        'Content-Disposition': `${doc.mime_type === 'application/pdf' || doc.mime_type.startsWith('image/') ? 'inline' : 'attachment'}; filename="${doc.original_name.replace(/"/g, '')}"`,
        'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'",
        'Cache-Control': 'private, no-store',
        'X-Frame-Options': 'SAMEORIGIN',
      },
    });
  } catch (e) {
    return new Response(e instanceof UserError ? e.message : 'Not found', { status: 404 });
  }
}
