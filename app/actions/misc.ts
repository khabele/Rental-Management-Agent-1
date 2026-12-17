'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { markNotificationsRead } from '@/lib/compliance.ts';
import { requireUser } from '@/lib/session.ts';
import { s } from './util';

export async function markRead(fd: FormData) {
  const { user } = await requireUser();
  markNotificationsRead(user.id, s(fd, 'id') || undefined);
  revalidatePath('/', 'layout');
  const go = s(fd, 'go');
  if (go.startsWith('/') && !go.startsWith('//')) redirect(go);
}
