import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { errorHandler, notFound } from '../middleware/errors.ts';
import type { Db } from '../models/query.ts';
import { createNotifier, type SendText } from '../services/alert.service.ts';
import { payAccountController } from './controllers/pay-account.controller.ts';
import { paymentController } from './controllers/payment.controller.ts';
import { paymentRoutes } from './routes/payment.routes.ts';
import type { BankLookup } from './services/bank-lookup.service.ts';
import { feeService } from './services/fee.service.ts';
import type { PaymentGateway } from './services/gateway.service.ts';
import { payAccountService } from './services/pay-account.service.ts';
import type { PayoutProvider } from './services/payout.service.ts';
import { tripPaymentService } from './services/trip-payment.service.ts';

export interface PaymentDependencies {
  db: Db;
  /** The secret shared with the backend. */
  serviceKey: string;
  /** Collects the BB Wheels fee, or null to turn online payment off. */
  feeGateway: PaymentGateway | null;
  /** Sends trip payments, or null if load owners pay by bank transfer themselves. */
  payouts: PayoutProvider | null;
  /** Asks the bank about an account, or null to have an administrator check each one. */
  bankLookup?: BankLookup | null;
  sendText?: SendText | null;
  /** Where people return after paying the fee. */
  website: string;
}

/** The payment service: a program of its own, with its own keys. */
export function createPaymentApp({ db, serviceKey, feeGateway, payouts, bankLookup = null, sendText = null, website }: PaymentDependencies) {
  const notify = createNotifier(db, sendText);
  const trips = tripPaymentService(db, payouts, notify);
  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_req, res) => { res.json({ ok: true }); });
  app.use('/webhooks', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: true, legacyHeaders: false }));
  app.use(paymentRoutes(paymentController(feeService(db, feeGateway, notify, website), trips, feeGateway, payouts), payAccountController(payAccountService(db, bankLookup, notify, trips.run)), serviceKey));
  app.use(notFound);
  app.use(errorHandler);
  return { app, run: trips.run };
}
