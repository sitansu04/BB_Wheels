import { now, run, runOne, type Db, type Row } from '../../models/query.ts';
import { storedFileModel } from '../../models/stored-file.model.ts';
import type { Side } from './booking.model.ts';

/** Trip papers. The files are in the stored_files table. */
export const documentModel = (db: Db) => ({
  of: (side: Side, id: string): Promise<Row[]> => run(db.from('freight_documents').select('*').eq(side, id)),
  find: (id: string) => runOne(db.from('freight_documents').select('*').eq('id', id).maybeSingle()),
  async save(trip: Row, kind: string, file_name: string, uploaded_by: string, body: Buffer, contentType: string) {
    const id = `${trip.id}/${kind}`;
    await storedFileModel(db).save(`freight/${id}`, body, contentType);
    await run(db.from('freight_documents').upsert({
      id, booking_id: trip.id, shipper_id: trip.shipper_id, carrier_id: trip.carrier_id, kind, file_name, uploaded_by, uploaded_at: now(),
    }, { onConflict: 'id' }));
  },
  saveFile: (path: string, body: Buffer, contentType: string) => storedFileModel(db).save(`freight/${path}`, body, contentType),
  /** A link that stops working after 5 minutes. */
  link: (path: string) => storedFileModel(db).link(`freight/${path}`),
});

/** Money the load owner has entered by hand: advances, and payments of loads without truck passes. */
export const paymentModel = (db: Db) => ({
  of: (side: Side, id: string): Promise<Row[]> => run(db.from('freight_payments').select('*').eq(side, id).order('created_at', { ascending: true })),
  record: (bookingId: string, shipper: string, amount: number, paidOn: string, reference: string | null): Promise<Row> => run(db.rpc('record_freight_payment', {
    p_booking_id: bookingId, p_shipper_id: shipper, p_amount: amount, p_paid_on: paidOn, p_reference: reference,
  }).single()) as Promise<Row>,
  markReceived: (id: string, carrier: string) => runOne(db.from('freight_payments').update({ received_at: now() })
    .eq('id', id).eq('carrier_id', carrier).is('received_at', null).select().maybeSingle()),
  removeUnreceived: (id: string, shipper: string) => runOne(db.from('freight_payments').delete()
    .eq('id', id).eq('shipper_id', shipper).is('received_at', null).select().maybeSingle()),
});

export const ratingModel = (db: Db) => ({
  by: (raterId: string): Promise<Row[]> => run(db.from('freight_ratings').select('*').eq('rater_id', raterId)),
  totals: async (ids: string[]): Promise<Row[]> => (ids.length ? run(db.rpc('freight_rating_totals', { p_ids: [...new Set(ids)] })) as Promise<Row[]> : []),
  create: (rating: Row) => run(db.from('freight_ratings').insert(rating)),
});

/** Routes a transporter wants to hear about. */
export const savedRouteModel = (db: Db) => ({
  of: (carrier: string): Promise<Row[]> => run(db.from('freight_routes').select('*').eq('carrier_id', carrier).order('created_at', { ascending: true })),
  create: (route: Row): Promise<Row> => run(db.from('freight_routes').insert(route).select().single()),
  remove: (id: string, carrier: string) => run(db.from('freight_routes').delete().eq('id', id).eq('carrier_id', carrier)),
  matches: async (pickup: string, dropoff: string): Promise<string[]> =>
    (await run(db.rpc('freight_route_matches', { p_pickup: pickup, p_dropoff: dropoff })) as { carrier_id: string }[]).map((m) => m.carrier_id),
});
