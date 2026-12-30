import { waitUntil } from '@vercel/functions';

/** Work that goes on after the reply. Vercel would otherwise stop the program as soon as the reply is sent. */
export function inBackground(work: Promise<unknown>) {
  const safe = work.catch((e) => console.error('Background work failed:', e));
  try { waitUntil(safe); } catch { /* not on Vercel */ }
}
