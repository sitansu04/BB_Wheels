import type { Sql } from './sql.ts';

type Reply = { data: any; error: any };
/** Table and column names come only from the models, but are quoted all the same. */
const ident = (name: string) => `"${name.replaceAll('"', '')}"`;
/** Lists and objects are saved as JSON, except a plain list of texts given to a database function. */
const value = (v: unknown, lists = false) =>
  v === null || typeof v !== 'object' || Buffer.isBuffer(v) || (lists && Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string')) ? v ?? null : JSON.stringify(v);

async function reply(sql: Sql, text: string, params: unknown[], rows: 'many' | 'single' | 'maybe'): Promise<Reply> {
  try {
    const { rows: data } = await sql.query(text, params);
    if (rows === 'many') return { data, error: null };
    if (rows === 'single' && data.length !== 1) return { data: null, error: Object.assign(new Error(`Expected one row, found ${data.length}`), { code: 'NOT_ONE_ROW' }) };
    return { data: data[0] ?? null, error: null };
  } catch (error) { return { data: null, error }; }
}

/** One statement on one table, built step by step. It runs when awaited. */
export class Query implements PromiseLike<Reply> {
  private readonly sql: Sql;
  private readonly table: string;
  private action: 'select' | 'insert' | 'update' | 'delete' = 'select';
  private values: Record<string, unknown> = {};
  private conflict = '';
  private columns: string | null = null;
  private readonly params: unknown[] = [];
  private readonly where: string[] = [];
  private sort = '';
  private max = '';
  private rows: 'many' | 'single' | 'maybe' = 'many';
  constructor(sql: Sql, table: string) { this.sql = sql; this.table = table; }

  private param(v: unknown) { return `$${this.params.push(v)}`; }
  private only(column: string, test: string, v: unknown) { this.where.push(`${ident(column)} ${test} ${this.param(v)}`); return this; }

  select(columns = '*') { this.columns = columns === '*' ? '*' : columns.split(',').map((c) => ident(c.trim())).join(', '); return this; }
  insert(values: Record<string, unknown>) { this.action = 'insert'; this.values = values; return this; }
  upsert(values: Record<string, unknown>, { onConflict }: { onConflict: string }) { this.conflict = onConflict; return this.insert(values); }
  update(values: Record<string, unknown>) { this.action = 'update'; this.values = values; return this; }
  delete() { this.action = 'delete'; return this; }
  eq(column: string, v: unknown) { return this.only(column, '=', v); }
  gte(column: string, v: unknown) { return this.only(column, '>=', v); }
  lte(column: string, v: unknown) { return this.only(column, '<=', v); }
  in(column: string, values: string[]) { this.where.push(`${ident(column)}::text = ANY(${this.param(values)})`); return this; }
  is(column: string, _null: null) { this.where.push(`${ident(column)} IS NULL`); return this; }
  order(column: string, { ascending = true } = {}) { this.sort = ` ORDER BY ${ident(column)} ${ascending ? 'ASC' : 'DESC'}`; return this; }
  limit(n: number) { this.max = ` LIMIT ${Math.trunc(n)}`; return this; }
  single() { this.rows = 'single'; return this; }
  maybeSingle() { this.rows = 'maybe'; return this; }

  private run(): Promise<Reply> {
    const table = `public.${ident(this.table)}`, keys = Object.keys(this.values).filter((k) => this.values[k] !== undefined);
    const set = () => keys.map((k) => this.param(value(this.values[k])));
    let text = `SELECT ${this.columns ?? '*'} FROM ${table}`;
    if (this.action === 'delete') text = `DELETE FROM ${table}`;
    if (this.action === 'update') { const v = set(); text = `UPDATE ${table} SET ${keys.map((k, i) => `${ident(k)} = ${v[i]}`).join(', ')}`; }
    if (this.action === 'insert') {
      text = `INSERT INTO ${table} (${keys.map(ident).join(', ')}) VALUES (${set().join(', ')})`;
      if (this.conflict) text += ` ON CONFLICT (${ident(this.conflict)}) DO UPDATE SET ${keys.map((k) => `${ident(k)} = EXCLUDED.${ident(k)}`).join(', ')}`;
    }
    if (this.where.length) text += ` WHERE ${this.where.join(' AND ')}`;
    if (this.action === 'select') text += this.sort + this.max;
    else if (this.columns) text += ` RETURNING ${this.columns}`;
    return reply(this.sql, text, this.params, this.rows);
  }
  then<A = Reply, B = never>(ok?: ((v: Reply) => A | PromiseLike<A>) | null, fail?: ((e: any) => B | PromiseLike<B>) | null) { return this.run().then(ok, fail); }
}

/** What the models use to reach the database. */
export class Db {
  readonly sql: Sql;
  constructor(sql: Sql) { this.sql = sql; }
  from(table: string) { return new Query(this.sql, table); }
  /** Runs a database function with named values. */
  rpc(name: string, args: Record<string, unknown>): PromiseLike<Reply> & { single(): Promise<Reply> } {
    const keys = Object.keys(args), text = `SELECT * FROM public.${ident(name)}(${keys.map((k, i) => `${ident(k)} => $${i + 1}`).join(', ')})`;
    const params = keys.map((k) => value(args[k], true));
    return { single: () => reply(this.sql, text, params, 'single'), then: (ok, fail) => reply(this.sql, text, params, 'many').then(ok, fail) };
  }
  /** Everything done with `tx` is saved together or not at all. */
  transaction<T>(work: (tx: Db) => Promise<T>): Promise<T> { return this.sql.transaction((sql) => work(new Db(sql))); }
}
