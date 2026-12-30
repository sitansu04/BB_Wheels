import type { Request, Response } from 'express';
import { z } from 'zod';
import type { feeService } from '../services/fee.service.ts';
import type { PaymentGateway } from '../services/gateway.service.ts';
import type { PayoutProvider } from '../services/payout.service.ts';
import type { tripPaymentService } from '../services/trip-payment.service.ts';

const Caller = z.object({ user_id: z.uuid(), company: z.string() });
const FeeRequest = Caller.extend({ booking_id: z.uuid('Not found.'), phone: z.string().max(20).optional() });
const Paid = Caller.extend({ reference: z.string({ error: 'Enter the bank reference number.' }).trim().regex(/^[A-Za-z0-9/-]{6,40}$/, 'Enter the bank reference number, for example the UTR.') });

export function paymentController(fees: ReturnType<typeof feeService>, trips: ReturnType<typeof tripPaymentService>, gateway: PaymentGateway | null, payouts: PayoutProvider | null) {
  return {
    status(_req: Request, res: Response) { res.json({ fees: gateway !== null, payouts: payouts !== null }); },
    async settle(_req: Request, res: Response) { await trips.run(); res.status(204).end(); },
    async payFee(req: Request, res: Response) {
      const { booking_id, user_id, company, phone } = FeeRequest.parse(req.body);
      res.json(await fees.open(booking_id, user_id, company, phone));
    },
    async checkFee(req: Request, res: Response) {
      const { booking_id, user_id } = FeeRequest.parse(req.body);
      res.json({ paid: await fees.check(booking_id, user_id) });
    },
    async markPaid(req: Request, res: Response) {
      const { user_id, company, reference } = Paid.parse(req.body);
      await trips.markPaid(String(req.params.id), user_id, company, reference);
      res.status(204).end();
    },
    async webhook(req: Request, res: Response) {
      await fees.webhook(req.body, (name) => req.get(name));
      res.json({ ok: true });
    },
  };
}
