import type { Request, Response } from 'express';
import { z } from 'zod';
import { currentUser } from '../../middleware/auth.ts';
import { HttpError } from '../../middleware/errors.ts';
import { errorCode, type Db, type Row } from '../../models/query.ts';
import type { Notify } from '../../services/alert.service.ts';
import { addDays, amount, detectType, text, todayInIndia, uuid } from '../../utils/input.ts';
import { bookingModel } from '../models/booking.model.ts';
import { documentModel, paymentModel, ratingModel } from '../models/trip-record.model.ts';
import type { PaymentClient } from '../services/payment-client.service.ts';
import { about, CANCEL_DAYS, ENDED, numbers, UNDO_MINUTES } from '../views/freight.view.ts';
import { freightError } from './freight-error.ts';

const NewBooking = z.object({ tonnes: amount('Tonnes'), version: z.number({ error: 'Refresh the page and try again.' }).int() });
/** A trip moves through these in order, one step at a time. */
const STEPS = ['BOOKED', 'READY', 'PICKED_UP', 'ON_THE_WAY', 'DELIVERED'] as const;
const NextStatus = z.object({ status: z.enum(STEPS).exclude(['BOOKED', 'DELIVERED']) });
const STEP_ALERTS = {
  READY: '{company} is ready for pickup: {tonnes} tonnes of {material}, {pickup} to {dropoff}.',
  PICKED_UP: '{company} picked up {tonnes} tonnes of {material}, {pickup} to {dropoff}.',
  ON_THE_WAY: '{company} is on the way with {tonnes} tonnes of {material}, {pickup} to {dropoff}.',
};
const Kind = z.enum(['receipt', 'lorry_receipt', 'eway_bill', 'invoice'], { error: 'Unknown document type.' });
const Delivery = z.object({ delivered_tonnes: amount('Delivered weight') });
const Problem = z.object({ problem: text('Problem', 500) });
const Payment = z.object({
  amount: amount('Amount'),
  paid_on: z.iso.date('Choose the payment date.').refine((d) => d <= todayInIndia(), 'The payment date cannot be in the future.'),
  reference: z.string().trim().max(100, 'Reference is too long.').default(''),
});
const Rating = z.object({ stars: z.number({ error: 'Choose 1 to 5 stars.' }).int().min(1).max(5) });

const wrongStatus = () => new HttpError(409, 'This trip cannot be updated. Refresh and try again.', 'wrong_status');
const staleDelivery = () => new HttpError(409, 'The delivery details have changed. Check them again.', 'stale_delivery');
const stalePayment = () => new HttpError(409, 'This payment was changed. Refresh and try again.', 'stale_payment');
const onCode = (code: string, error: () => HttpError) => (e: unknown): never => { throw errorCode(e) === code ? error() : e; };

/** A booking from the moment it is made: steps, documents, delivery, payments, ratings and the fee. */
export function bookingController(db: Db, notify: Notify, payments: PaymentClient | null) {
  const bookings = bookingModel(db), documents = documentModel(db), paid = paymentModel(db), ratings = ratingModel(db);

  /** A booking the caller is part of. Others get "not found". */
  async function mine(req: Request, res: Response) {
    const booking = await bookings.find(uuid.parse(req.params.id)), { id } = currentUser(res);
    if (!booking || (booking.shipper_id !== id && booking.carrier_id !== id)) throw new HttpError(404, 'Booking not found.', 'not_found');
    return booking;
  }
  /** With truck passes, steps and weights come from the machines. */
  const byHandOnly = (booking: Row) => {
    if (booking.uses_passes) throw new HttpError(409, 'This load uses truck passes, so the machines record each step.', 'uses_passes');
  };
  const fromOwner = (b: Row) => ({ ...about(b), company: b.shipper_name });
  /** The BB Wheels fee is handled by the payment service. */
  const fee = (path: string) => async (req: Request, res: Response) => {
    const user = currentUser(res), booking_id = uuid.parse(req.params.id);
    if (!payments) throw new HttpError(503, 'Online payment is not set up yet.', 'payments_off');
    const { phone } = z.object({ phone: z.string().max(20).optional() }).default({}).parse(req.body);
    res.json(await payments.call('POST', path, { booking_id, user_id: user.id, company: user.company_name, phone }));
  };

  return {
    payFee: fee('/fees/pay'),
    checkFee: fee('/fees/check'),
    async book(req: Request, res: Response) {
      const { tonnes, version } = NewBooking.parse(req.body);
      const trip = await bookings.book(uuid.parse(req.params.id), currentUser(res).id, tonnes, version).catch((e) => { throw freightError(e); });
      await notify([trip.shipper_id], '{company} booked {tonnes} tonnes of {material}, {pickup} to {dropoff}.', about(trip));
      res.status(201).json(numbers(trip));
    },
    async cancel(req: Request, res: Response) {
      const trip = await bookings.cancel(uuid.parse(req.params.id), currentUser(res).id, addDays(todayInIndia(), CANCEL_DAYS), UNDO_MINUTES).catch(onCode('BB409', () =>
        new HttpError(409, `This booking cannot be cancelled. Cancelling is possible in the first ${UNDO_MINUTES} minutes after booking if it is not marked ready for pickup, or until ${CANCEL_DAYS} days before the load is ready, and only before pickup.`, 'cannot_cancel')));
      await notify([trip.shipper_id], '{company} cancelled {tonnes} tonnes of {material}, {pickup} to {dropoff}. The tonnes are open again.', about(trip));
      res.json(numbers(trip));
    },
    /** Takes back a booking that was not picked up in time. */
    async release(req: Request, res: Response) {
      const trip = await bookings.release(uuid.parse(req.params.id), currentUser(res).id).catch(onCode('BB409', () =>
        new HttpError(409, 'This booking cannot be released yet, or it has already been picked up.', 'cannot_release')));
      await notify([trip.carrier_id], '{company} released your booking of {tonnes} tonnes of {material}, {pickup} to {dropoff}, because it was not picked up in time.', fromOwner(trip));
      res.json(numbers(trip));
    },
    async setStatus(req: Request, res: Response) {
      const { status } = NextStatus.parse(req.body);
      const booking = await bookings.findMine(uuid.parse(req.params.id), 'carrier_id', currentUser(res).id);
      if (!booking) throw wrongStatus();
      byHandOnly(booking);
      const moved = await bookings.move(booking, STEPS[STEPS.indexOf(status) - 1]!, status);
      if (!moved) throw wrongStatus();
      await notify([moved.shipper_id], STEP_ALERTS[status], about(moved));
      res.json(numbers(moved));
    },

    async uploadDocument(req: Request, res: Response) {
      const kind = Kind.parse(req.params.kind), file_name = text('File name', 200).parse(req.query.name), userId = currentUser(res).id;
      const trip = await mine(req, res);
      if (ENDED.includes(trip.status)) throw new HttpError(409, 'This booking has ended.', 'wrong_status');
      if (kind === 'receipt') {
        if (trip.carrier_id !== userId) throw new HttpError(403, 'Only the transporter can add the signed receipt.', 'forbidden');
        if (trip.confirmed_at) throw new HttpError(409, 'The load owner has already confirmed this delivery.', 'already_confirmed');
        if (!['ON_THE_WAY', 'DELIVERED'].includes(trip.status)) throw new HttpError(409, 'Add the signed receipt when you deliver.', 'wrong_status');
      }
      const contentType = Buffer.isBuffer(req.body) ? detectType(req.body) : null;
      if (!contentType) throw new HttpError(400, 'Upload a PDF, JPG or PNG file.', 'invalid_file');
      const existing = await documents.find(`${trip.id}/${kind}`);
      if (existing && existing.uploaded_by !== userId) throw new HttpError(409, 'The other company added this document, so only they can replace it.', 'not_yours');
      await documents.save(trip, kind, file_name, userId, req.body, contentType);
      res.status(204).end();
    },
    async openDocument(req: Request, res: Response) {
      const trip = await mine(req, res);
      const doc = await documents.find(`${trip.id}/${Kind.parse(req.params.kind)}`);
      if (!doc) throw new HttpError(404, 'Document not found.', 'not_found');
      res.json({ url: await documents.link(doc.id) });
    },

    /** Marks a trip delivered, or corrects the weight until the load owner confirms it. */
    async deliver(req: Request, res: Response) {
      const { delivered_tonnes } = Delivery.parse(req.body);
      const trip = await mine(req, res);
      byHandOnly(trip);
      if (!['ON_THE_WAY', 'DELIVERED'].includes(trip.status) || trip.confirmed_at) throw wrongStatus();
      if (delivered_tonnes > Number(trip.tonnes)) throw new HttpError(400, 'The delivered weight cannot be more than the booked tonnes.', 'invalid_input');
      if (!(await documents.find(`${trip.id}/receipt`))) throw new HttpError(400, 'Add a photo of the signed receipt first.', 'receipt_missing');
      const done = await bookings.deliver(trip, delivered_tonnes);
      if (!done) throw wrongStatus();
      await notify([done.shipper_id], trip.status === 'ON_THE_WAY'
        ? '{company} delivered {tonnes} tonnes of {material} to {dropoff}. Check the receipt and confirm.'
        : '{company} updated the delivery of {material} to {dropoff}: {tonnes} tonnes. Check the receipt and confirm.', { ...about(done), tonnes: delivered_tonnes });
      res.json(numbers(done));
    },
    /** The load owner agrees with the weight they were shown. */
    async confirm(req: Request, res: Response) {
      const { delivered_tonnes } = Delivery.parse(req.body);
      const trip = await bookings.confirm(uuid.parse(req.params.id), currentUser(res).id, delivered_tonnes);
      if (!trip) throw staleDelivery();
      await notify([trip.carrier_id], '{company} confirmed the delivery of {tonnes} tonnes of {material}.', { ...fromOwner(trip), tonnes: delivered_tonnes });
      res.json(numbers(trip));
    },
    async reportProblem(req: Request, res: Response) {
      const { problem } = Problem.parse(req.body);
      const trip = await bookings.reportProblem(uuid.parse(req.params.id), currentUser(res).id, problem);
      if (!trip) throw staleDelivery();
      await notify([trip.carrier_id], '{company} reported a problem with the delivery of {material}: {problem}', { ...fromOwner(trip), problem });
      res.json(numbers(trip));
    },

    async recordPayment(req: Request, res: Response) {
      const input = Payment.parse(req.body), user = currentUser(res);
      const payment = await paid.record(uuid.parse(req.params.id), user.id, input.amount, input.paid_on, input.reference || null).catch((e) => {
        switch (errorCode(e)) {
          case 'BB404': throw new HttpError(404, 'Booking not found.', 'not_found');
          case 'BB409': throw new HttpError(409, 'This is more than the balance on this booking.', 'over_balance');
          case 'BB416': throw new HttpError(400, 'Enter the bank reference. Advances must be paid by bank.', 'reference_missing');
          case 'BB417': throw new HttpError(409, 'The trips of this booking are already paid one by one.', 'paid_automatically');
          default: throw e;
        }
      });
      await notify([payment.carrier_id], '{company} recorded a payment of ₹{amount} to you. Mark it as received when it arrives.', { company: user.company_name, amount: Number(payment.amount) });
      res.status(201).json(numbers(payment));
    },
    async receivedPayment(req: Request, res: Response) {
      const user = currentUser(res);
      const payment = await paid.markReceived(uuid.parse(req.params.id), user.id);
      if (!payment) throw stalePayment();
      await notify([payment.shipper_id], '{company} received your payment of ₹{amount}.', { company: user.company_name, amount: Number(payment.amount) });
      res.json(numbers(payment));
    },
    /** Removes a payment entered by mistake, unless the transporter has already said it arrived. */
    async removePayment(req: Request, res: Response) {
      if (!(await paid.removeUnreceived(uuid.parse(req.params.id), currentUser(res).id))) throw stalePayment();
      res.status(204).end();
    },

    async rate(req: Request, res: Response) {
      const { stars } = Rating.parse(req.body), userId = currentUser(res).id;
      const trip = await mine(req, res);
      if (trip.status !== 'DELIVERED') throw new HttpError(409, 'You can rate after the delivery.', 'wrong_status');
      await ratings.create({ booking_id: trip.id, rater_id: userId, rated_id: trip.shipper_id === userId ? trip.carrier_id : trip.shipper_id, stars })
        .catch(onCode('23505', () => new HttpError(409, 'You have already rated this booking.', 'already_rated')));
      res.status(204).end();
    },
  };
}
