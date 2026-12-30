import { now, run, runOne, type Db, type Row } from '../../models/query.ts';

export type Side = 'shipper_id' | 'carrier_id';
/** The part of a load that one transporter has booked. */
export const bookingModel = (db: Db) => ({
  of: (side: Side, id: string): Promise<Row[]> => run(db.from('freight_bookings').select('*').eq(side, id).order('created_at', { ascending: false })),
  find: (id: string) => runOne(db.from('freight_bookings').select('*').eq('id', id).maybeSingle()),
  findMine: (id: string, side: Side, userId: string) => runOne(db.from('freight_bookings').select('*').eq('id', id).eq(side, userId).maybeSingle()),
  onLoad: (loadId: string, carrier: string): Promise<Row[]> => run(db.from('freight_bookings').select('status').eq('load_id', loadId).eq('carrier_id', carrier)),
  /** One database function checks the balance and books, so a load can never be overbooked. */
  book: (loadId: string, carrier: string, tonnes: number, version: number): Promise<Row> =>
    run(db.rpc('book_freight', { p_load_id: loadId, p_carrier_id: carrier, p_tonnes: tonnes, p_version: version }).single()) as Promise<Row>,
  cancel: (id: string, carrier: string, readyFrom: string, undoMinutes: number): Promise<Row> =>
    run(db.rpc('cancel_freight', { p_booking_id: id, p_carrier_id: carrier, p_ready_from: readyFrom, p_undo_minutes: undoMinutes }).single()) as Promise<Row>,
  release: (id: string, shipper: string): Promise<Row> =>
    run(db.rpc('release_freight', { p_booking_id: id, p_shipper_id: shipper }).single()) as Promise<Row>,
  finishPasses: (id: string, carrier: string): Promise<Row> =>
    run(db.rpc('finish_freight_passes', { p_booking_id: id, p_carrier_id: carrier }).single()) as Promise<Row>,

  // The step before is matched again in each update, so a double tap or another change in between does nothing.
  move: (booking: Row, before: string, status: string) => runOne(db.from('freight_bookings')
    .update({ status, status_times: { ...booking.status_times, [status]: now() } })
    .eq('id', booking.id).eq('status', before).select().maybeSingle()),
  deliver: (booking: Row, delivered_tonnes: number) => runOne(db.from('freight_bookings').update({
    status: 'DELIVERED', delivered_tonnes, problem: null,
    ...(booking.status !== 'DELIVERED' && { status_times: { ...booking.status_times, DELIVERED: now() } }),
  }).eq('id', booking.id).eq('status', booking.status).is('confirmed_at', null).select().maybeSingle()),
  confirm: (id: string, shipper: string, delivered_tonnes: number) => runOne(db.from('freight_bookings').update({ confirmed_at: now(), problem: null })
    .eq('id', id).eq('shipper_id', shipper).eq('status', 'DELIVERED').eq('delivered_tonnes', delivered_tonnes).is('confirmed_at', null).select().maybeSingle()),
  reportProblem: (id: string, shipper: string, problem: string) => runOne(db.from('freight_bookings').update({ problem })
    .eq('id', id).eq('shipper_id', shipper).eq('status', 'DELIVERED').is('confirmed_at', null).select().maybeSingle()),
});
