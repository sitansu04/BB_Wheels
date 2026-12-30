import type { Row } from '../../models/query.ts';
import { numbers } from './freight.view.ts';

const pick = (row: Row, keys: string[]) => Object.fromEntries(keys.map((k) => [k, row[k]]));
export const truckView = (t: Row) => numbers(pick(t, ['id', 'number', 'rfid', 'driver_name', 'driver_licence', 'max_load_tonnes', 'empty_tonnes']));
export const deviceView = (d: Row) => pick(d, ['id', 'name', 'kind', 'side']);
export const workerView = (w: Row) => pick(w, ['id', 'name', 'card']);
export const crewView = (c: Row, workers: Row[] = []) => ({ ...numbers(pick(c, ['id', 'name', 'code', 'kind', 'rate_per_tonne'])), workers: workers.filter((w) => w.crew_id === c.id).map(workerView) });
export const paymentView = (p: Row) => numbers(pick(p, ['id', 'payee_kind', 'payee_id', 'payee_name', 'tonnes', 'rate', 'gross', 'shortage', 'penalty', 'tds', 'advance', 'net', 'due_on', 'status', 'reference', 'paid_at']));
export const correctionView = (c: Row, userId: string, isAdmin = false) => {
  const answered = isAdmin ? c.admin_ok : c.shipper_id === userId ? c.shipper_ok : c.carrier_ok;
  return {
    ...numbers(pick(c, ['id', 'action', 'delivered_tonnes', 'reason', 'asked_name', 'created_at'])),
    approvals: [c.shipper_ok, c.carrier_ok, c.admin_ok].filter(Boolean).length, can_answer: c.asked_by !== userId && !answered,
  };
};
const PASS = ['id', 'code', 'booking_id', 'truck_number', 'driver_name', 'planned_tonnes', 'expires_at', 'status', 'times', 'empty_tonnes', 'loaded_tonnes', 'delivered_tonnes',
  'samples', 'photos', 'reweigh_needed', 'reweighed_tonnes', 'result', 'problems', 'created_at'];
/** A trip as one side sees it. Only the load owner sees who loaded it and what the loaders are paid. */
export function passView(pass: Row, userId: string, payments: Row[], corrections: Row[], crews: Map<string, string>) {
  const owner = pass.shipper_id === userId, change = corrections.find((c) => c.pass_id === pass.id);
  return {
    ...numbers(pick(pass, PASS)),
    crew: owner ? crews.get(pass.crew_id) ?? null : null,
    gps: pass.gps.at ? pick({ long_stops: 0, diversions: 0, lock_opened: false, ...pass.gps }, ['at', 'lat', 'lng', 'long_stops', 'diversions', 'lock_opened']) : null,
    payments: payments.filter((p) => p.pass_id === pass.id && (owner || p.payee_kind === 'TRANSPORTER')).map(paymentView),
    correction: change ? correctionView(change, userId) : null,
  };
}
