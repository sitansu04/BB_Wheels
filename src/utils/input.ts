import { z } from 'zod';

export const text = (label: string, max = 200) =>
  z.string({ error: `${label} is required.` }).trim()
    .min(1, `${label} is required.`).max(max, `${label} is too long.`);

export const uuid = z.uuid('Not found.');

/** Accepts numbers and numeric strings, but not empty strings. */
export const amount = (label: string) =>
  z.union([z.number(), z.string().trim().min(1)], { error: `${label} is required.` })
    .pipe(z.coerce.number({ error: `${label} must be a number.` }))
    .refine((n) => Number.isFinite(n) && n >= 0.01 && n < 1e10, `${label} must be at least 0.01.`);

export const days = (label: string) =>
  z.coerce.number({ error: `${label} must be a whole number of days.` })
    .int(`${label} must be a whole number of days.`)
    .min(1, `${label} must be at least 1 day.`).max(3650, `${label} is too long.`);

/** Trusts the file's own first bytes, not the type the browser claims. */
export function detectType(file: Buffer): string | null {
  if (file.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (file.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (file.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

/** The date in India at a moment, as YYYY-MM-DD. */
export const indiaDay = (moment: string | Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(moment));
export const todayInIndia = (): string => indiaDay(new Date());

export function addDays(isoDate: string, count: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + count);
  return date.toISOString().slice(0, 10);
}
