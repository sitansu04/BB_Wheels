import { run, runOne, type Db, type Row } from '../../models/query.ts';
import type { Side } from './booking.model.ts';

const newest = { ascending: false };
/** The newest trips shown on screen. Trips on hold are always shown as well. */
const SHOWN = 100;
const OPEN = ['ISSUED', 'ENTERED', 'WEIGHED_EMPTY', 'ON_THE_WAY'];

/** One truck trip. */
export const passModel = (db: Db) => ({
  async shown(side: Side, id: string): Promise<Row[]> {
    const [latest, held] = await Promise.all([
      run(db.from('freight_passes').select('*').eq(side, id).order('created_at', newest).limit(SHOWN)) as Promise<Row[]>,
      run(db.from('freight_passes').select('*').eq(side, id).eq('result', 'HOLD').order('created_at', newest)) as Promise<Row[]>,
    ]);
    return [...latest, ...held.filter((h) => !latest.some((p) => p.id === h.id))];
  },
  find: (id: string) => runOne(db.from('freight_passes').select('*').eq('id', id).maybeSingle()),
  byCode: (code: string) => runOne(db.from('freight_passes').select('*').eq('code', code).maybeSingle()),
  openOfTruck: (truckId: string) => runOne(db.from('freight_passes').select('*').eq('truck_id', truckId).in('status', OPEN).maybeSingle()),
  totals: (companyId: string): Promise<Row[]> => run(db.rpc('freight_pass_totals', { p_company_id: companyId })) as Promise<Row[]>,
  issue: (bookingId: string, carrier: string, truckId: string, tonnes: number, code: string): Promise<Row> =>
    run(db.rpc('issue_freight_pass', { p_booking_id: bookingId, p_carrier_id: carrier, p_truck_id: truckId, p_tonnes: tonnes, p_code: code }).single()) as Promise<Row>,
  /** Changes a trip only if it is still at the step it was read at. */
  step: (pass: Row, changes: Row) => runOne(db.from('freight_passes').update(changes).eq('id', pass.id).eq('status', pass.status).select().maybeSingle()),
  setReweigh: (pass: Row, tonnes: number) => runOne(db.from('freight_passes').update({ reweighed_tonnes: tonnes })
    .eq('id', pass.id).eq('status', 'ON_THE_WAY').is('reweighed_tonnes', null).select().maybeSingle()),
  setGps: (id: string, gps: Row) => run(db.from('freight_passes').update({ gps }).eq('id', id).eq('status', 'ON_THE_WAY')),
  setSamples: (pass: Row, samples: Row) => runOne(db.from('freight_passes').update({ samples }).eq('id', pass.id).is('result', null).select().maybeSingle()),
  /** The result of the checks. It is set once and never overwritten here. */
  conclude: (id: string, result: 'CLEAN' | 'HOLD', problems: Row[]) => runOne(db.from('freight_passes').update({ result, problems })
    .eq('id', id).eq('status', 'DELIVERED').is('result', null).select().maybeSingle()),
  unsettled: (result: 'CLEAN' | 'RELEASED', limit: number): Promise<Row[]> => run(db.from('freight_passes').select('*')
    .eq('status', 'DELIVERED').eq('result', result).is('settled_at', null).order('created_at', { ascending: true }).limit(limit)),
});

/** A manual change, waiting for two approvals. */
export const correctionModel = (db: Db) => ({
  pendingOf: (side: Side, id: string): Promise<Row[]> => run(db.from('freight_corrections').select('*').eq(side, id).eq('status', 'PENDING')),
  allPending: (): Promise<Row[]> => run(db.from('freight_corrections').select('*').eq('status', 'PENDING').order('created_at', { ascending: true })),
  create: (correction: Row): Promise<Row> => run(db.from('freight_corrections').insert(correction).select().single()),
  answer: (id: string, userId: string, approve: boolean): Promise<Row> =>
    run(db.rpc('answer_freight_correction', { p_id: id, p_user_id: userId, p_approve: approve }).single()) as Promise<Row>,
});

export interface LogLine { pass_id?: string | null; company_id?: string | null; actor: string; action: string; details?: Row }
/** Lines can only be added. The database refuses every change and removal. */
export const logModel = (db: Db) => ({
  add: (line: LogLine) => run(db.from('freight_log').insert({ details: {}, ...line })),
  ofPass: (passId: string): Promise<Row[]> => run(db.from('freight_log').select('*').eq('pass_id', passId).order('id', { ascending: true })),
});
