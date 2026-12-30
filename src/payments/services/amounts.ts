import type { Row } from '../../models/query.ts';

/** Rounds rupees to whole paise. */
export const paise = (rupees: number) => Math.round((rupees + Number.EPSILON) * 100) / 100;

/** GST on the BB Wheels fee. To be confirmed by an accountant before launch. */
export const FEE_GST_PERCENT = 18;
/** The fee for a delivered booking, or null if there is none. It can be paid once the delivery is confirmed. */
export function feeOf(booking: Row) {
  const rate = Number(booking.fee_per_tonne ?? 0), tonnes = Number(booking.delivered_tonnes ?? 0);
  if (booking.status !== 'DELIVERED') return null;
  const amount = paise(rate * tonnes), gst = paise((amount * FEE_GST_PERCENT) / 100), total = paise(amount + gst);
  // The gateway takes no payment under ₹1.
  return total < 1 ? null : { rate, tonnes, amount, gst, gst_percent: FEE_GST_PERCENT, total };
}

/** The transporter's payment for one trip, before advances. */
export function transporterPayment(trip: { loaded: number; delivered: number; rate: number; late: boolean }, rules: Row) {
  const gross = paise(trip.delivered * trip.rate);
  const lost = trip.loaded - trip.delivered - (trip.loaded * Number(rules.shortage_percent)) / 100;
  const shortage = lost > 0 ? paise(lost * Number(rules.material_value)) : 0;
  const penalty = trip.late ? paise(Number(rules.late_penalty)) : 0;
  const tds = paise((gross * Number(rules.tds_percent)) / 100);
  return { gross, shortage, penalty, tds, net: Math.max(0, paise(gross - shortage - penalty - tds)) };
}

/** Shares an amount equally. The first person gets the paise that are left over. */
export function shareEqually(total: number, people: number): number[] {
  const all = Math.round(total * 100), each = Math.floor(all / people);
  return Array.from({ length: people }, (_, i) => (each + (i === 0 ? all - each * people : 0)) / 100);
}
