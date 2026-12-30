import { randomInt } from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { currentUser } from '../../middleware/auth.ts';
import { HttpError } from '../../middleware/errors.ts';
import { errorCode, type Db, type Row } from '../../models/query.ts';
import { payAccountModel } from '../../payments/models/pay-account.model.ts';
import { tripPaymentModel } from '../../payments/models/trip-payment.model.ts';
import type { Notify } from '../../services/alert.service.ts';
import { amount, text, uuid } from '../../utils/input.ts';
import { bookingModel } from '../models/booking.model.ts';
import { crewModel } from '../models/crew.model.ts';
import { correctionModel, logModel, passModel } from '../models/pass.model.ts';
import { documentModel } from '../models/trip-record.model.ts';
import { deviceModel, truckModel } from '../models/truck.model.ts';
import type { PaymentClient } from '../services/payment-client.service.ts';
import { correctionView, crewView, deviceView, passView, truckView } from '../views/control.view.ts';
import { about, numbers } from '../views/freight.view.ts';

const NewPass = z.object({ truck_id: uuid, tonnes: amount('Tonnes') });
const NewCorrection = z.object({
  action: z.enum(['RELEASE', 'REJECT'], { error: 'Choose to pay or not to pay this trip.' }),
  delivered_tonnes: z.preprocess((v) => (v === '' ? null : v), amount('Delivered weight').nullable().default(null)),
  reason: text('Reason', 500).refine((r) => r.length >= 10, 'Explain the reason in a few words more.'),
});
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => `BBP-${Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join('')}`;

/** Truck passes, manual changes to trips and trip payments. */
export function passController(db: Db, notify: Notify, payments: PaymentClient | null) {
  const passes = passModel(db), corrections = correctionModel(db), log = logModel(db), files = documentModel(db), bookings = bookingModel(db);
  const trucks = truckModel(db), devices = deviceModel(db), crews = crewModel(db), tripPayments = tripPaymentModel(db), accounts = payAccountModel(db);

  /** A trip the caller is part of. Others get "not found". */
  async function mine(req: Request, res: Response) {
    const pass = await passes.find(uuid.parse(req.params.id)), { id } = currentUser(res);
    if (!pass || (pass.shipper_id !== id && pass.carrier_id !== id)) throw new HttpError(404, 'Trip not found.', 'not_found');
    return pass;
  }
  const answer = (approve: boolean) => async (req: Request, res: Response) => {
    const user = currentUser(res);
    const change = await corrections.answer(uuid.parse(req.params.id), user.id, approve).catch((e) => {
      if (errorCode(e) === 'BB404') throw new HttpError(404, 'Request not found.', 'not_found');
      if (errorCode(e) === 'BB409') throw new HttpError(409, 'You cannot answer this request. It was already answered, or you asked for it.', 'cannot_answer');
      throw e;
    });
    await log.add({ pass_id: change.pass_id, actor: user.company_name, action: approve ? 'CHANGE_APPROVED' : 'CHANGE_DECLINED', details: { action: change.action, final: change.status !== 'PENDING' } });
    if (change.status !== 'PENDING') {
      const pass = (await passes.find(change.pass_id))!;
      await notify([change.shipper_id, change.carrier_id], change.status === 'DECLINED' ? 'The change to truck {truck}, pass {code}, was declined.'
        : change.action === 'RELEASE' ? 'Truck {truck}, pass {code}, is approved for payment.' : 'Truck {truck}, pass {code}, will not be paid.', { truck: pass.truck_number, code: pass.code });
      if (pass.result === 'RELEASED') payments?.settle();
    }
    res.json({ status: change.status });
  };

  return {
    /** Everything about trucks, machines, trips and payments that the caller may see. */
    async show(_req: Request, res: Response) {
      const { id, role } = currentUser(res), isCarrier = role === 'vendor', side = isCarrier ? 'carrier_id' : 'shipper_id';
      const [shown, totals, pending, ownTrucks, ownDevices, ownCrews, workers, own, status] = await Promise.all([
        passes.shown(side, id), passes.totals(id), corrections.pendingOf(side, id), isCarrier ? trucks.of(id) : [], isCarrier ? [] : devices.of(id),
        isCarrier ? [] : crews.of(id), isCarrier ? [] : crews.workersOf(id), accounts.ofOwner(id), payments?.status(),
      ]);
      const lines = await tripPayments.ofPasses(shown.filter((p) => p.settled_at).map((p) => p.id));
      const names = new Map<string, string>(ownCrews.map((c) => [c.id, c.name]));
      res.json({
        automatic_payouts: status?.payouts ?? false,
        trucks: ownTrucks.map(truckView), devices: ownDevices.map(deviceView), crews: ownCrews.map((c) => crewView(c, workers)),
        // Payees whose payments have a verified account to go to.
        paid_to_bank: own.filter((a) => a.is_primary).map((a) => a.payee_id),
        totals: totals.map(numbers), passes: shown.map((p) => passView(p, id, lines, pending, names)),
      });
    },
    async issue(req: Request, res: Response) {
      const { truck_id, tonnes } = NewPass.parse(req.body), user = currentUser(res);
      const pass = await passes.issue(uuid.parse(req.params.id), user.id, truck_id, tonnes, newCode()).catch((e) => {
        if (errorCode(e) === 'BB404') throw new HttpError(404, 'This booking or truck was not found.', 'not_found');
        if (errorCode(e) === 'BB409') throw new HttpError(409, 'This is more than the truck can carry, or more than is left on the booking.', 'too_many_tonnes');
        if (errorCode(e) === '23505') throw new HttpError(409, 'This truck already has an open pass. Finish or cancel that trip first.', 'truck_busy');
        throw e;
      });
      await log.add({ pass_id: pass.id, actor: user.company_name, action: 'PASS_ISSUED', details: { truck: pass.truck_number, driver: pass.driver_name, tonnes, expires_at: pass.expires_at } });
      await notify([pass.shipper_id], '{company} issued pass {code} for truck {truck}, {tonnes} tonnes.', { company: user.company_name, code: pass.code, truck: pass.truck_number, tonnes });
      res.status(201).json(passView(pass, user.id, [], [], new Map()));
    },
    async cancel(req: Request, res: Response) {
      const pass = await mine(req, res), user = currentUser(res);
      const ended = pass.carrier_id === user.id && ['ISSUED', 'ENTERED', 'WEIGHED_EMPTY'].includes(pass.status) ? await passes.step(pass, { status: 'CANCELLED' }) : null;
      if (!ended) throw new HttpError(409, 'A pass can be cancelled only before the truck is loaded.', 'cannot_cancel');
      await log.add({ pass_id: pass.id, actor: user.company_name, action: 'PASS_CANCELLED' });
      await notify([pass.shipper_id], '{company} cancelled pass {code} for truck {truck}.', { company: user.company_name, code: pass.code, truck: pass.truck_number });
      res.status(204).end();
    },
    /** No more trips. The booking is delivered with the total of its checked trips, and the BB Wheels fee becomes due. */
    async finish(req: Request, res: Response) {
      const booking = await bookings.finishPasses(uuid.parse(req.params.id), currentUser(res).id).catch((e) => {
        if (errorCode(e) === 'BB409') throw new HttpError(409, 'Finish every trip first. No trip can be open or on hold, and at least one must be delivered.', 'trips_open');
        throw e;
      });
      await notify([booking.shipper_id], '{company} finished all trips: {tonnes} tonnes of {material} delivered to {dropoff}.', { ...about(booking), tonnes: Number(booking.delivered_tonnes) });
      res.json(numbers(booking));
    },
    async history(req: Request, res: Response) {
      const pass = await mine(req, res), isOwner = pass.shipper_id === currentUser(res).id;
      const lines = await log.ofPass(pass.id);
      // What loaders and workers are paid is between them and the load owner.
      const hidden = (l: Row) => !isOwner && ['PAYMENT_WORKED_OUT', 'PAID', 'PAYMENT_FAILED'].includes(l.action);
      res.json(lines.filter((l) => !hidden(l)).map(({ at, actor, action, details }) => ({ at, actor, action, details })));
    },
    async photo(req: Request, res: Response) {
      const kind = z.enum(['loaded', 'delivered'], { error: 'Photo not found.' }).parse(req.params.kind), pass = await mine(req, res);
      if (!pass.photos[kind]) throw new HttpError(404, 'Photo not found.', 'not_found');
      res.json({ url: await files.link(`${pass.id}/${kind}`) });
    },

    /** Asks for a manual change. The two other sides must approve it. */
    async askCorrection(req: Request, res: Response) {
      const input = NewCorrection.parse(req.body), user = currentUser(res), pass = await mine(req, res);
      const stuck = pass.result === null && ['ON_THE_WAY', 'DELIVERED'].includes(pass.status);
      if (pass.result !== 'HOLD' && !stuck) throw new HttpError(409, 'This trip does not need a manual change.', 'wrong_status');
      if (input.action === 'REJECT') input.delivered_tonnes = null;
      if (input.action === 'RELEASE' && input.delivered_tonnes === null && pass.delivered_tonnes === null) throw new HttpError(400, 'Enter the delivered weight.', 'invalid_input');
      if (input.delivered_tonnes !== null && input.delivered_tonnes > Number(pass.loaded_tonnes)) throw new HttpError(400, 'The delivered weight cannot be more than the loaded weight.', 'invalid_input');
      const change = await corrections.create({ ...input, pass_id: pass.id, shipper_id: pass.shipper_id, carrier_id: pass.carrier_id, asked_by: user.id, asked_name: user.company_name }).catch((e) => {
        throw errorCode(e) === '23505' ? new HttpError(409, 'A change to this trip is already waiting for approval.', 'already_asked') : e;
      });
      await log.add({ pass_id: pass.id, actor: user.company_name, action: 'CHANGE_ASKED', details: { ...input } });
      await notify([pass.shipper_id === user.id ? pass.carrier_id : pass.shipper_id], '{company} asks for a change to truck {truck}, pass {code}: {reason}', { company: user.company_name, truck: pass.truck_number, code: pass.code, reason: input.reason });
      res.status(201).json(correctionView(change, user.id));
    },
    approveCorrection: answer(true),
    declineCorrection: answer(false),
    /** For administrators: changes that wait for approval, with the facts of the trip. */
    async pendingCorrections(_req: Request, res: Response) {
      const { id } = currentUser(res);
      res.json(await Promise.all((await corrections.allPending()).map(async (c) => {
        const pass = (await passes.find(c.pass_id))!, booking = (await bookings.find(pass.booking_id))!;
        return {
          ...correctionView(c, id, true), code: pass.code, truck_number: pass.truck_number, loaded_tonnes: numbers(pass).loaded_tonnes, weighed_tonnes: numbers(pass).delivered_tonnes,
          problems: pass.problems, shipper_name: booking.shipper_name, carrier_name: booking.carrier_name, pickup: booking.pickup, dropoff: booking.dropoff,
        };
      })));
    },
    /** The load owner made the bank transfer and enters its reference. */
    async markPaid(req: Request, res: Response) {
      const user = currentUser(res);
      if (!payments) throw new HttpError(503, 'The payment service is not set up yet.', 'payments_off');
      await payments.call('POST', `/trip-payments/${encodeURIComponent(String(req.params.id))}/paid`, { reference: req.body?.reference, user_id: user.id, company: user.company_name });
      res.status(204).end();
    },
  };
}
