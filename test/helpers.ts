import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { Db, type Query } from '../src/db/db.ts';
import { connectLocal, connectServer, type Sql } from '../src/db/sql.ts';
import { createPaymentApp, type PaymentDependencies } from '../src/payments/app.ts';
import { gstinCheckDigit } from '../src/utils/gst.ts';
import { createPaymentClient } from '../src/wheels/services/payment-client.service.ts';

const SCHEMA = readFileSync(new URL('../database/schema.sql', import.meta.url), 'utf8');

/**
 * A new, empty database in memory, or on the server in TEST_DATABASE_URL, whose tables are then deleted first.
 * To keep the tests short, every account made by a test gets a profile, and a session whose key is the account's id.
 */
export async function createDatabase(): Promise<Sql> {
  const url = process.env.TEST_DATABASE_URL;
  const sql = url ? connectServer(url) : await connectLocal();
  if (url) {
    if (!['localhost', '127.0.0.1'].includes(new URL(url).hostname)) throw new Error('The tests delete everything, so they run only on a database on this computer.');
    await sql.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  }
  await sql.exec(SCHEMA);
  await sql.exec(`
    CREATE FUNCTION test_account() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN
      INSERT INTO sessions (id, account_id, expires_at) VALUES (encode(sha256(convert_to(NEW.id::text, 'UTF8')), 'hex'), NEW.id, NOW() + INTERVAL '1 day');
      IF NEW.password_hash IS NULL AND NEW.email IS NOT NULL THEN
        INSERT INTO profiles (id, role, full_name, company_name, email, state, city) VALUES (NEW.id, 'vendor', 'Test', 'Test', NEW.email, '', '');
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER test_account AFTER INSERT ON accounts FOR EACH ROW EXECUTE FUNCTION test_account();
  `);
  return sql;
}

export const applySchemaAgain = (sql: Sql) => sql.exec(SCHEMA);

/** A database whose saves can be made to fail: failing.add('insert:profiles'). */
export class TestDb extends Db {
  readonly failing: Set<string>;
  constructor(sql: Sql, failing = new Set<string>()) { super(sql); this.failing = failing; }
  override from(table: string): Query {
    const query = super.from(table) as any;
    for (const action of ['insert', 'update', 'upsert', 'delete']) {
      const real = query[action].bind(query);
      query[action] = (...values: unknown[]) => {
        const next = real(...values);
        if (this.failing.has(`${action}:${table}`)) next.run = async () => ({ data: null, error: { code: 'TEST', message: 'forced failure' } });
        return next;
      };
    }
    return query;
  }
  override transaction<T>(work: (tx: Db) => Promise<T>): Promise<T> { return this.sql.transaction((sql) => work(new TestDb(sql, this.failing))); }
}

export function makeGstin(pan: string, stateCode = '19') {
  const first14 = `${stateCode}${pan}1Z`;
  return first14 + gstinCheckDigit(first14);
}

/** Runs the payment service as its own program does, on a port of its own. */
export async function startPayments(options: Omit<PaymentDependencies, 'serviceKey' | 'website'> & { website?: string; port?: number }) {
  const serviceKey = 'test-service-key-that-only-the-backend-knows';
  const { app, run } = createPaymentApp({ website: 'https://site.test', ...options, serviceKey });
  const server = app.listen(options.port ?? 0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, run, client: createPaymentClient(url, serviceKey), close: () => server.close() };
}
