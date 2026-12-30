export type { Db } from '../db/db.ts';
export type Row = Record<string, any>;

/** Waits for a query and returns its data. A database error is thrown as it is, with its `code`. */
export async function run<T>(query: PromiseLike<{ data: T; error: unknown }>): Promise<NonNullable<T>> {
  const { data, error } = await query;
  if (error) throw error;
  return data as NonNullable<T>;
}
/** The same for a query that may find nothing. */
export async function runOne(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<Row | null> {
  const { data, error } = await query;
  if (error) throw error;
  return data as Row | null;
}
export const errorCode = (error: unknown) => (error as { code?: string } | null)?.code;
export const now = () => new Date().toISOString();
