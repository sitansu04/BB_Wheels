// Pretend GST records, bank and payment gateway. No outside service is asked and no money moves.
import { createHash } from 'node:crypto';
import type { Sql } from '../src/db/sql.ts';
import type { BankLookup } from '../src/payments/services/bank-lookup.service.ts';
import type { GatewayOrder, PaymentGateway } from '../src/payments/services/gateway.service.ts';
import type { PayoutProvider } from '../src/payments/services/payout.service.ts';
import type { GstLookup } from '../src/services/gst-lookup.service.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Any new GSTIN is reported as active under the name typed in. Names containing "Cancelled" show a failure. */
export const pretendGst = (sql: Sql): GstLookup => async (gstin) => {
  await pause(800);
  const { rows } = await sql.query<{ company_name: string }>('SELECT company_name FROM profiles WHERE gstin = $1', [gstin]);
  const name = rows[0]?.company_name ?? '';
  return { found: true, status: /cancelled/i.test(name) ? 'Cancelled' : 'Active', names: [name] };
};
/** Knows every account, except those ending in 00. Accounts ending in 11 belong to someone else. */
export const pretendBank: BankLookup = async ({ accountNumber, name }) => {
  await pause(1200);
  if (accountNumber.endsWith('00')) return { result: 'INVALID', code: 'INVALID_ACCOUNT_FAIL', nameAtBank: null, bankName: null, nameMatches: false };
  const own = !accountNumber.endsWith('11');
  return { result: 'VALID', code: 'ACCOUNT_IS_VALID', nameAtBank: own ? name : 'Demo Other Person', bankName: 'Demo Bank', nameMatches: own };
};
/** The website shows its own "demo payment" box. */
export const pretendGateway = (sql: Sql): PaymentGateway => {
  const find = async (id: string): Promise<GatewayOrder | null> => {
    const { rows: [order] } = await sql.query<{ amount: number; paid: boolean }>('SELECT amount, paid FROM demo_orders WHERE id = $1', [id]);
    return order ? { status: order.paid ? 'PAID' : 'ACTIVE', amount: order.amount, sessionId: id } : null;
  };
  return {
    mode: 'demo', find, readWebhook: () => null,
    create: async ({ id, amount }) => {
      await sql.query('INSERT INTO demo_orders (id, amount) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [id, amount]);
      return (await find(id))!;
    },
  };
};
/** Transfers always arrive. The same transfer always gets the same reference. */
const arrived = (id: string) => ({ status: 'PAID' as const, reference: `DEMO${createHash('sha256').update(id).digest('hex').slice(0, 8).toUpperCase()}` });
export const pretendPayouts: PayoutProvider = { mode: 'demo', send: async ({ id }) => arrived(id), find: async (id) => arrived(id) };
