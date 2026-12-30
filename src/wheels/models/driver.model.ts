import { now, run, runOne, type Db, type Row } from '../../models/query.ts';
import type { Side } from './booking.model.ts';

/** A driver's phone on one trip. The database ends it, and erases the position, when the trip is over. */
export const driverModel = (db: Db) => ({
  active: (side: Side, id: string): Promise<Row[]> => run(db.from('freight_drivers').select('*').eq(side, id).is('ended_at', null).order('created_at', { ascending: true })),
  ofBooking: (bookingId: string): Promise<Row[]> => run(db.from('freight_drivers').select('*').eq('booking_id', bookingId).is('ended_at', null)),
  byKey: (hash: string) => runOne(db.from('freight_drivers').select('*').eq('key_hash', hash).maybeSingle()),
  create: (driver: Row): Promise<Row> => run(db.from('freight_drivers').insert(driver).select().single()),
  removeOfPass: (passId: string) => run(db.from('freight_drivers').delete().eq('pass_id', passId)),
  remove: (id: string, carrier: string) => runOne(db.from('freight_drivers').delete().eq('id', id).eq('carrier_id', carrier).select().maybeSingle()),
  /** Null if the trip has ended in the meantime. */
  place: (id: string, at: { lat: number; lng: number; accuracy_m: number | null }) =>
    runOne(db.from('freight_drivers').update({ ...at, seen_at: now() }).eq('id', id).is('ended_at', null).select().maybeSingle()),
  erase: (id: string) => run(db.from('freight_drivers').update({ lat: null, lng: null, accuracy_m: null, seen_at: null }).eq('id', id)),
});
