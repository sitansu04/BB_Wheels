import { HttpError } from '../../middleware/errors.ts';
import type { Db, Row } from '../../models/query.ts';
import type { Notify } from '../../services/alert.service.ts';
import { addDays, indiaDay, todayInIndia } from '../../utils/input.ts';
import { bookingModel } from '../../wheels/models/booking.model.ts';
import { crewModel } from '../../wheels/models/crew.model.ts';
import { loadModel } from '../../wheels/models/load.model.ts';
import { logModel, passModel } from '../../wheels/models/pass.model.ts';
import { settingsModel } from '../../wheels/models/settings.model.ts';
import { payAccountModel } from '../models/pay-account.model.ts';
import { tripPaymentModel } from '../models/trip-payment.model.ts';
import { paise, shareEqually, transporterPayment } from './amounts.ts';
import type { PayoutProvider, PayoutResult } from './payout.service.ts';

const BATCH = 200;
const ACTOR = 'Payment service';

/** Works out and sends the payments of checked trips. Nothing here can approve a trip. */
export function tripPaymentService(db: Db, payouts: PayoutProvider | null, notify: Notify) {
  const passes = passModel(db), bookings = bookingModel(db), loads = loadModel(db), crews = crewModel(db);
  const payments = tripPaymentModel(db), accounts = payAccountModel(db), settings = settingsModel(db), log = logModel(db);

  async function linesFor(pass: Row): Promise<Row[]> {
    const [booking, load, crew] = await Promise.all([bookings.find(pass.booking_id), loads.find(pass.load_id), pass.crew_id ? crews.find(pass.crew_id) : null]);
    const loaded = Number(pass.loaded_tonnes), delivered = Number(pass.delivered_tonnes), rate = Number(booking!.rate_per_tonne);
    const late = Date.parse(pass.times.DELIVERED) > Date.parse(pass.expires_at);
    const none = { shortage: 0, penalty: 0, tds: 0 };
    const lines: Row[] = [{
      payee_kind: 'TRANSPORTER', payee_id: pass.carrier_id, payee_name: booking!.carrier_name, tonnes: delivered, rate,
      ...transporterPayment({ loaded, delivered, rate, late }, load!.trip_rules),
    }];
    if (!crew) return lines;
    const crewRate = Number(crew.rate_per_tonne), total = paise(loaded * crewRate);
    if (crew.kind === 'MACHINE') {
      lines.push({ payee_kind: 'LOADER', payee_id: crew.id, payee_name: crew.name, tonnes: loaded, rate: crewRate, gross: total, ...none, net: total });
      return lines;
    }
    const loadedAt = pass.times.ON_THE_WAY;
    const workers = await crews.present(crew.id, indiaDay(loadedAt), loadedAt);
    const shares = workers.length ? shareEqually(total, workers.length) : [];
    workers.forEach((w, i) => lines.push({ payee_kind: 'WORKER', payee_id: w.id, payee_name: w.name, tonnes: loaded, rate: crewRate, gross: shares[i]!, ...none, net: shares[i]! }));
    return lines;
  }

  async function settleOne(pass: Row, payDays: number) {
    const saved = await payments.settle(pass.id, await linesFor(pass), addDays(indiaDay(pass.times.DELIVERED), payDays));
    if (!saved.length) return; // Another run was first.
    await log.add({ pass_id: pass.id, actor: ACTOR, action: 'PAYMENT_WORKED_OUT', details: { payments: saved.map((p) => ({ to: p.payee_name, net: Number(p.net), due_on: p.due_on })) } });
  }

  async function record(payment: Row, result: PayoutResult) {
    if (result.status === 'SENT') return;
    const done = result.status === 'PAID' ? await payments.markPaid(payment, result.reference ?? '') : await payments.move(payment, { status: 'FAILED' });
    if (!done) return;
    await log.add({ pass_id: done.pass_id, actor: ACTOR, action: done.status === 'PAID' ? 'PAID' : 'PAYMENT_FAILED', details: { to: done.payee_name, amount: Number(done.net), reference: done.reference } });
    await tell(done);
  }
  async function tell(payment: Row) {
    const about = { name: payment.payee_name, amount: Number(payment.net), reference: payment.reference ?? '' };
    if (payment.status === 'FAILED') await notify([payment.shipper_id], 'The payment of ₹{amount} to {name} failed. Check the bank account.', about);
    else if (payment.payee_kind === 'TRANSPORTER') await notify([payment.payee_id], 'Your trip payment of ₹{amount} is paid. Bank reference: {reference}.', about);
  }

  async function sendDue(provider: PayoutProvider) {
    // A transfer without a clear answer last time is asked about first, never simply sent again.
    for (const payment of await payments.sent(BATCH)) {
      const result = await provider.find(`${payment.id}-${payment.attempt}`);
      if (result) await record(payment, result); else await payments.move(payment, { status: 'WAITING' });
    }
    for (const waiting of await payments.due(todayInIndia(), BATCH)) {
      const account = await accounts.payable(waiting.payee_id);
      if (!account) continue; // Shown on screen until there is a verified bank account.
      const payment = await payments.move(waiting, { status: 'SENT' });
      if (!payment) continue;
      try {
        await record(payment, await provider.send({
          id: `${payment.id}-${payment.attempt}`, amount: Number(payment.net), holder: account.name_at_bank ?? account.holder, accountNumber: account.account_number, ifsc: account.ifsc,
        }));
      } catch (e) {
        console.error('No clear answer for payment', payment.id, e);
      }
    }
  }

  let running: Promise<void> | null = null;
  let again = false;
  async function work() {
    do {
      again = false;
      const { pay_days } = await settings.get();
      for (const result of ['CLEAN', 'RELEASED'] as const) {
        for (const pass of await passes.unsettled(result, BATCH)) {
          // One bad trip must not stop the others.
          await settleOne(pass, pay_days).catch((e) => console.error('Could not settle trip', pass.id, e));
        }
      }
      if (payouts) await sendDue(payouts);
    } while (again);
  }

  return {
    /** Settles checked trips and sends what is due. Calls during a run are joined to it. */
    run(): Promise<void> {
      if (running) again = true;
      running ??= work().finally(() => { running = null; });
      return running;
    },
    /** The load owner paid by bank transfer. Only while no payout provider does it. */
    async markPaid(id: string, shipper: string, company: string, reference: string) {
      if (payouts) throw new HttpError(409, 'Payments are sent automatically.', 'paid_automatically');
      const payment = await payments.find(id);
      if (!payment || payment.shipper_id !== shipper) throw new HttpError(404, 'Payment not found.', 'not_found');
      const paid = payment.status === 'PAID' ? null : await payments.markPaid(payment, reference);
      if (!paid) throw new HttpError(409, 'This payment is already marked as paid.', 'already_paid');
      await log.add({ pass_id: paid.pass_id, actor: company, action: 'PAID', details: { to: paid.payee_name, amount: Number(paid.net), reference } });
      await tell(paid);
    },
  };
}
