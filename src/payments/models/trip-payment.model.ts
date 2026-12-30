import { now, run, runOne, type Db, type Row } from '../../models/query.ts';

/** What each payee gets for one truck trip. */
export const tripPaymentModel = (db: Db) => ({
  ofPasses: async (passIds: string[]): Promise<Row[]> => (passIds.length ? run(db.from('trip_payments').select('*').in('pass_id', passIds)) as Promise<Row[]> : []),
  find: (id: string) => runOne(db.from('trip_payments').select('*').eq('id', id).maybeSingle()),
  /** Saves the payments of a trip once. Returns nothing if that was already done. */
  settle: (passId: string, lines: Row[], dueOn: string): Promise<Row[]> =>
    run(db.rpc('settle_freight_pass', { p_pass_id: passId, p_lines: lines, p_due_on: dueOn })) as Promise<Row[]>,
  due: (today: string, limit: number): Promise<Row[]> => run(db.from('trip_payments').select('*').eq('status', 'WAITING').lte('due_on', today).order('created_at', { ascending: true }).limit(limit)),
  sent: (limit: number): Promise<Row[]> => run(db.from('trip_payments').select('*').eq('status', 'SENT').order('created_at', { ascending: true }).limit(limit)),
  /** Moves a payment on, only if it is still in the status it was read in. */
  move: (payment: Row, changes: Row) => runOne(db.from('trip_payments').update(changes).eq('id', payment.id).eq('status', payment.status).select().maybeSingle()),
  markPaid: (payment: Row, reference: string) => runOne(db.from('trip_payments').update({ status: 'PAID', reference, paid_at: now() })
    .eq('id', payment.id).eq('status', payment.status).select().maybeSingle()),
  failedOf: (payeeId: string): Promise<Row[]> => run(db.from('trip_payments').select('*').eq('payee_id', payeeId).eq('status', 'FAILED')),
});
