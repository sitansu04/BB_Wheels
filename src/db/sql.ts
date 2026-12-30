import pg from 'pg';

/** A Postgres database: a server through `pg`, or PGlite on this computer. */
export interface Sql {
  query<T = any>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Several statements at once, without values. */
  exec(text: string): Promise<unknown>;
  transaction<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Dates stay text, moments become ISO text, and amounts become numbers, whichever driver is used. */
const READ: Record<number, (value: string) => unknown> = {
  1082: (v) => v, // DATE
  1184: (v) => new Date(v.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')).toISOString(), // TIMESTAMPTZ
  1700: Number, // NUMERIC
  20: Number, // BIGINT
};

export function connectServer(url: string): Sql {
  const types = { getTypeParser: (oid: number, format?: any) => READ[oid] ?? pg.types.getTypeParser(oid, format) };
  const pool = new pg.Pool({ connectionString: url, types: types as any, max: 5, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 15_000 });
  // A dropped idle connection is replaced by the next query.
  pool.on('error', (e) => console.error('Database connection lost:', e.message));
  const on = (client: pg.Pool | pg.PoolClient) => ({
    query: (text: string, params?: unknown[]) => client.query(text, params as any[]) as Promise<{ rows: any[] }>,
    exec: (text: string) => client.query(text),
  });
  return {
    ...on(pool),
    async transaction(work) {
      const client = await pool.connect();
      let broken = false;
      const tx: Sql = { ...on(client), transaction: (inner) => inner(tx), close: async () => {} };
      try {
        await client.query('BEGIN');
        const result = await work(tx);
        await client.query('COMMIT');
        return result;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => { broken = true; });
        throw e;
      } finally { client.release(broken); }
    },
    close: () => pool.end(),
  };
}

/** Postgres inside this program, for the demo and the tests. `folder` keeps the data on disk; without it, it is gone at the end. */
export async function connectLocal(folder?: string): Promise<Sql> {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = await PGlite.create({ dataDir: folder, parsers: READ });
  const on = (client: { query: any; exec: any }) => ({
    query: (text: string, params?: unknown[]) => client.query(text, params) as Promise<{ rows: any[] }>,
    exec: (text: string) => client.exec(text) as Promise<unknown>,
  });
  return {
    ...on(db),
    transaction: (work) => db.transaction((t) => {
      const tx: Sql = { ...on(t), transaction: (inner) => inner(tx), close: async () => {} };
      return work(tx);
    }) as Promise<any>,
    close: () => db.close(),
  };
}
