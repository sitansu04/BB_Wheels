import { HttpError } from '../../middleware/errors.ts';
import { errorCode, type Db } from '../../models/query.ts';
import { indianMobile, type Notify } from '../../services/alert.service.ts';
import { bookingModel } from '../../wheels/models/booking.model.ts';
import { feeOrderModel } from '../models/fee-order.model.ts';
import { feeOf } from './amounts.ts';
import type { PaymentGateway } from './gateway.service.ts';

const orderId = (bookingId: string, attempt: number) => `bbw-${bookingId}-${attempt}`;

/** Collects the BB Wheels fee from the load owner. Freight is never paid here. */
export function feeService(db: Db, gateway: PaymentGateway | null, notify: Notify, website: string) {
  const orders = feeOrderModel(db), bookings = bookingModel(db);

  /** Checks an order with the gateway and records it if it is paid. The website and webhooks are never trusted on their own. */
  async function settle(id: string, gateway: PaymentGateway) {
    const saved = await orders.find(id);
    if (!saved) return null;
    const order = await gateway.find(id);
    if (order?.status !== 'PAID') return order;
    if (order.amount !== Number(saved.total)) throw new Error(`Fee order ${id} was paid with a different amount.`);
    const paid = await orders.markPaid(id);
    if (paid) await notify([paid.shipper_id], 'Your BB Wheels fee of ₹{amount} is paid. Payment number: {order}.', { amount: Number(paid.total), order: id });
    return order;
  }
  async function confirmed(bookingId: string, shipper: string) {
    const booking = await bookings.findMine(bookingId, 'shipper_id', shipper);
    if (!booking) throw new HttpError(404, 'Booking not found.', 'not_found');
    const fee = booking.confirmed_at ? feeOf(booking) : null;
    if (!fee) throw new HttpError(409, 'There is no fee to pay on this booking yet.', 'no_fee');
    if (!gateway) throw new HttpError(503, 'Online payment is not set up yet.', 'payments_off');
    return { booking, fee, gateway };
  }

  return {
    /**
     * Opens the payment. A booking has one open order at a time, and the gateway takes only one payment per order,
     * so paying from two tabs cannot charge twice. A new order is made only after the last one ended unpaid.
     */
    async open(bookingId: string, shipper: string, company: string, typedPhone?: string) {
      const { booking, fee, gateway } = await confirmed(bookingId, shipper);
      const phone = indianMobile(typedPhone ?? booking.shipper_phone) ?? (gateway.mode === 'demo' ? '' : null);
      if (phone === null) throw new HttpError(409, 'Enter a 10-digit Indian mobile number for the payment page.', 'phone_missing');
      const last = await orders.last(booking.id);
      let attempt = last?.attempt ?? 1;
      let order = last ? await settle(last.id, gateway) : null;
      if (last?.status === 'PAID' || order?.status === 'PAID') return { paid: true };
      if (order?.status === 'ENDED') { attempt++; order = null; }
      const id = orderId(booking.id, attempt);
      if (!order) {
        // Saved first, so a payment can always be matched to its booking.
        await orders.create({ id, booking_id: booking.id, shipper_id: shipper, attempt, amount: fee.amount, gst: fee.gst, total: fee.total })
          .catch((e) => { if (errorCode(e) !== '23505') throw e; });
        order = await gateway.create({
          id, amount: fee.total, customer: { id: shipper.replaceAll('-', ''), name: company, phone },
          returnUrl: `${website}/?fee=${booking.id}`,
        }).catch(async (e) => {
          // Two taps at the same moment: the other one made the order.
          const made = await gateway.find(id).catch(() => null);
          if (made) return made;
          console.error('Could not open fee order', id, e);
          throw new HttpError(502, 'The payment page could not be opened. Nothing was charged. Please try again.', 'gateway_down');
        });
      }
      return { paid: false, order_id: id, session_id: order.sessionId, mode: gateway.mode };
    },
    /** Asks the gateway, for example when the load owner comes back from the payment page. */
    async check(bookingId: string, shipper: string) {
      const { booking, gateway } = await confirmed(bookingId, shipper);
      const last = await orders.last(booking.id);
      return last?.status === 'PAID' || (last ? (await settle(last.id, gateway))?.status === 'PAID' : false);
    },
    /** A message from the gateway, which arrives even if the load owner closed the page. */
    async webhook(body: unknown, header: (name: string) => string | undefined) {
      const event = gateway && Buffer.isBuffer(body) ? gateway.readWebhook(body, header) : null;
      if (!gateway || !event) throw new HttpError(401, 'Not a valid message.', 'bad_signature');
      if (event.orderId) await settle(event.orderId, gateway);
    },
  };
}
