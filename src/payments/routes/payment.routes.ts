import { createHash, timingSafeEqual } from 'node:crypto';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import type { payAccountController } from '../controllers/pay-account.controller.ts';
import type { paymentController } from '../controllers/payment.controller.ts';
import { HttpError } from '../../middleware/errors.ts';

const digest = (value: string) => createHash('sha256').update(value).digest();
/** Only the backend knows this key. */
function requireService(key: string) {
  const expected = digest(`Bearer ${key}`);
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) throw new HttpError(401, 'Not allowed.', 'unauthenticated');
    next();
  };
}

export function paymentRoutes(payments: ReturnType<typeof paymentController>, accounts: ReturnType<typeof payAccountController>, serviceKey: string) {
  const router = Router();
  // Public, because Cashfree calls it. The signature is checked on the raw bytes.
  router.post('/webhooks/cashfree', express.raw({ type: () => true, limit: '1mb' }), payments.webhook);

  router.use(requireService(serviceKey), express.json({ limit: '20kb' }));
  router.get('/status', payments.status);
  router.post('/settle', payments.settle);
  router.post('/fees/pay', payments.payFee);
  router.post('/fees/check', payments.checkFee);
  router.post('/trip-payments/:id/paid', payments.markPaid);
  router.get('/accounts/review', accounts.inReview);
  router.post('/accounts', accounts.add);
  router.put('/accounts/:id/proof', accounts.setProof);
  router.post('/accounts/:id/use', accounts.use);
  router.post('/accounts/:id/decide', accounts.decide);
  router.delete('/accounts/:id', accounts.remove);
  return router;
}
