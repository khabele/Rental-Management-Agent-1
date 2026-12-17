import Link from 'next/link';
import { appContext } from '@/lib/session.ts';
import { Card, PageHeader, link } from '@/components/ui';
import { JournalEditor } from '@/components/Editors';
import { accountOptions } from '@/components/accounts';
import { saveJournal } from '../../../actions/books';

export const metadata = { title: 'New journal' };

export default async function NewJournal() {
  const a = await appContext();
  return (
    <>
      <PageHeader title="New journal entry" subtitle={<Link className={link} href="/journals">← Journals</Link>} />
      <Card><JournalEditor action={saveJournal} accounts={accountOptions(a.ctx)} /></Card>
    </>
  );
}
