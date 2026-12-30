import { now, run, runOne, type Db, type Row } from '../../models/query.ts';

/** Online payments of the BB Wheels fee. */
export const feeOrderModel = (db: Db) => ({
  paidBy: (shipper: string): Promise<Row[]> => run(db.from('freight_fee_orders').select('*').eq('shipper_id', shipper).eq('status', 'PAID')),
  find: (id: string) => runOne(db.from('freight_fee_orders').select('*').eq('id', id).maybeSingle()),
  last: async (bookingId: string): Promise<Row | undefined> =>
    (await run(db.from('freight_fee_orders').select('*').eq('booking_id', bookingId).order('attempt', { ascending: false }).limit(1)) as Row[])[0],
  create: (order: Row) => run(db.from('freight_fee_orders').insert(order)),
  /** Only the first of several checks at the same moment gets the row back. */
  markPaid: (id: string) => runOne(db.from('freight_fee_orders').update({ status: 'PAID', paid_at: now() }).eq('id', id).eq('status', 'CREATED').select().maybeSingle()),
  totals: (): Promise<Row> => run(db.rpc('freight_fee_totals', {}).single()) as Promise<Row>,
});
