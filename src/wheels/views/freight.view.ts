import type { Row } from '../../models/query.ts';
import { feeOf, paise } from '../../payments/services/amounts.ts';
import { addDays } from '../../utils/input.ts';
import { driverView } from './driver.view.ts';

/** Bookings that ended before pickup. */
export const ENDED = ['CANCELLED', 'RELEASED'];
/** A booking can be cancelled until this many days before the load is ready. */
export const CANCEL_DAYS = 2;
/** A booking made by mistake can be cancelled for this long, even closer to the ready date, until it is marked ready for pickup. */
export const UNDO_MINUTES = 5;

const NUMBERS = ['total_tonnes', 'booked_tonnes', 'rate_per_tonne', 'tonnes', 'min_tonnes', 'delivered_tonnes', 'amount', 'average', 'count', 'fee_per_tonne',
  'planned_tonnes', 'loaded_tonnes', 'empty_tonnes', 'reweighed_tonnes', 'max_load_tonnes', 'rate', 'gross', 'shortage', 'penalty', 'tds', 'advance', 'net',
  'trips', 'open_trips', 'on_hold', 'used_tonnes', 'paid', 'unpaid', 'advance_used'];
/** Money and weights always leave the API as numbers. */
export const numbers = <T extends Row>(row: T): T => {
  const out: Row = { ...row };
  for (const key of NUMBERS) if (key in out && out[key] !== null) out[key] = Number(out[key]);
  return out as T;
};
/** Before booking, a transporter gets only the town and a map position rounded to roughly 10 km. */
export const areaOnly = <T extends Row>(row: T): T => {
  const out: Row = { ...row, pickup_address: null, dropoff_address: null };
  for (const key of ['pickup_lat', 'pickup_lng', 'dropoff_lat', 'dropoff_lng']) {
    if (typeof out[key] === 'number') out[key] = Math.round(out[key] * 10) / 10;
  }
  if (typeof out.road_km === 'number') out.road_km = Math.round(out.road_km);
  return out as T;
};
/** Rounded up to 5 km, so distances from many positions cannot be used to find the exact pickup. */
export const roughKm = (km: number) => Math.max(5, Math.ceil(km / 5) * 5);
/** The values most alerts use, from a booking or an offer. */
export const about = (row: Row) => ({ company: row.carrier_name, tonnes: Number(row.tonnes), material: row.material, pickup: row.pickup, dropoff: row.dropoff });

export interface BoardData {
  user: { id: string; role: string }; today: string; settings: Row; payOnline: boolean; capacity: number | null;
  open: Row[]; loads: Row[]; received: Row[]; trips: Row[]; offers: Row[]; documents: Row[]; payments: Row[]; rated: Row[]; routes: Row[]; feeOrders: Row[]; ratingTotals: Row[]; passTotals: Row[]; drivers: Row[];
}
/** Everything one company sees on its screen. Other companies' names and bookings are never included. */
export function boardView({ user, today, settings, ...d }: BoardData) {
  const isCarrier = user.role === 'vendor';
  const ratings = new Map(d.ratingTotals.map(numbers).map((r) => [r.rated_id, { average: r.average, count: r.count }]));
  const withRating = (key: string) => (row: Row): Row => ({ ...row, rating: ratings.get(row[key]) ?? null });
  const withCancelDate = (row: Row): Row => ({ ...row, cancel_until: addDays(row.ready_date, -CANCEL_DAYS) });
  const withUndoTime = (t: Row): Row => ({ ...t, undo_seconds: t.status === 'BOOKED' ? Math.max(0, UNDO_MINUTES * 60 - (Date.now() - Date.parse(t.created_at)) / 1000) : 0 });
  /** Documents, payments and the money still owed. */
  const withDetails = (b: Row): Row => {
    const paidByHand = d.payments.filter((p) => p.booking_id === b.id).map(numbers);
    const totals = d.passTotals.map(numbers).find((t) => t.booking_id === b.id);
    let due = ENDED.includes(b.status) ? 0 : paise((b.delivered_tonnes ?? b.tonnes) * b.rate_per_tonne);
    let paid = paise(paidByHand.reduce((total, p) => total + p.amount, 0));
    // With truck passes, the final amount is the sum of the trips after deductions.
    if (b.uses_passes && b.status === 'DELIVERED' && totals) { paid = paise(totals.paid + totals.advance_used); due = paise(paid + totals.unpaid); }
    return {
      ...b, payments: paidByHand, amount_due: due, paid, balance: paise(due - paid),
      documents: d.documents.filter((x) => x.booking_id === b.id).map((x) => ({ kind: x.kind, file_name: x.file_name, uploaded_at: x.uploaded_at, mine: x.uploaded_by === user.id })),
      drivers: d.drivers.filter((x) => x.booking_id === b.id).map(driverView),
      my_stars: d.rated.find((r) => r.booking_id === b.id)?.stars ?? null,
    };
  };
  /** The BB Wheels fee, which only the load owner sees. */
  const withFee = (b: Row): Row => {
    const fee = feeOf(b), paid = d.feeOrders.find((o) => o.booking_id === b.id);
    return { ...b, fee: fee && { ...fee, status: paid ? 'PAID' : b.confirmed_at ? 'DUE' : 'LATER', paid_at: paid?.paid_at ?? null, order_id: paid?.id ?? null } };
  };
  const bookings = d.received.map(numbers).map(withDetails).map(withFee).map(withRating('carrier_id')).map((b): Row => ({ ...b, release_from: addDays(b.ready_date, settings.release_days) }));
  const inUse = d.trips.filter((t) => !['DELIVERED', ...ENDED].includes(t.status)).reduce((sum, t) => sum + Number(t.tonnes), 0);
  return {
    settings,
    undo_minutes: UNDO_MINUTES,
    pay_online: d.payOnline,
    // A load owner sees offers waiting for an answer. A transporter also sees how its own ended.
    offers: settings.allow_offers ? d.offers.filter((o) => isCarrier || o.status === 'PENDING').map(numbers).map(withRating('carrier_id')) : [],
    routes: d.routes,
    capacity: { max: d.capacity, in_use: paise(inUse) },
    open: d.open.map(numbers).map(areaOnly).map(withCancelDate).map(withRating('shipper_id')),
    my_loads: d.loads.map((l) => ({ ...numbers(l), expired: l.is_open && l.ready_date < today, bookings: bookings.filter((b) => b.load_id === l.id) })),
    my_trips: d.trips.map(numbers).map((t) => (ENDED.includes(t.status) ? areaOnly(t) : t)).map(withDetails).map(withRating('shipper_id')).map(withCancelDate).map(withUndoTime),
  };
}
