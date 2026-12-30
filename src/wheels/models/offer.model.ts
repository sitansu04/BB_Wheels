import { run, runOne, type Db, type Row } from '../../models/query.ts';
import type { Side } from './booking.model.ts';

/** A transporter's own price for part of a load. */
export const offerModel = (db: Db) => ({
  of: (side: Side, id: string): Promise<Row[]> => run(db.from('freight_offers').select('*').eq(side, id).order('created_at', { ascending: false })),
  create: (offer: Row): Promise<Row> => run(db.from('freight_offers').insert(offer).select().single()),
  accept: (id: string, shipper: string): Promise<Row> =>
    run(db.rpc('accept_freight_offer', { p_offer_id: id, p_shipper_id: shipper }).single()) as Promise<Row>,
  end: (id: string, side: Side, userId: string, status: 'DECLINED' | 'WITHDRAWN') => runOne(db.from('freight_offers').update({ status })
    .eq('id', id).eq(side, userId).eq('status', 'PENDING').select().maybeSingle()),
  closeOnLoad: (loadId: string) => run(db.from('freight_offers').update({ status: 'CLOSED' }).eq('load_id', loadId).eq('status', 'PENDING')),
  closeAll: () => run(db.from('freight_offers').update({ status: 'CLOSED' }).eq('status', 'PENDING')),
});
