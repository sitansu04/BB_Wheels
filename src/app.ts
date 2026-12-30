import cors from 'cors';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { authenticate, requireRole } from './middleware/auth.ts';
import { errorHandler, notFound } from './middleware/errors.ts';
import type { Db } from './models/query.ts';
import { adminRoutes } from './routes/admin.routes.ts';
import { kycRoutes } from './routes/kyc.routes.ts';
import { memberRoutes } from './routes/member.routes.ts';
import { publicRoutes } from './routes/public.routes.ts';
import { createNotifier, type SendText } from './services/alert.service.ts';
import type { GstLookup } from './services/gst-lookup.service.ts';
import { deviceRoutes } from './wheels/routes/device.routes.ts';
import { driverRoutes } from './wheels/routes/driver.routes.ts';
import { freightAdminRoutes } from './wheels/routes/freight-admin.routes.ts';
import { freightRoutes } from './wheels/routes/freight.routes.ts';
import type { PaymentClient } from './wheels/services/payment-client.service.ts';
import type { PlaceSearch } from './wheels/services/place-search.service.ts';
import type { TruckRouter } from './wheels/services/truck-route.service.ts';

export interface AppDependencies {
  /** Full access. Every route must do its own permission checks. */
  db: Db;
  /** Demo only: the login code every phone gets. */
  fixedCode?: string;
  /** Live GST lookup, or null to send every application to an administrator. */
  gstLookup: GstLookup | null;
  /** Road distances for trucks, or null to leave them out. */
  truckRouter?: TruckRouter | null;
  /** Suggests places while someone types, or null to leave them out. */
  placeSearch?: PlaceSearch | null;
  /** Sends SMS or WhatsApp alerts, or null to show them only inside the app. */
  sendText?: SendText | null;
  /** The separate payment service, or null if it is not set up. */
  payments?: PaymentClient | null;
  /** The websites that may call this API, or '*' for any. */
  frontendOrigins: string[] | '*';
  trustProxyHops?: number;
}

export function createApp({ db, fixedCode, gstLookup, truckRouter = null, placeSearch = null, sendText = null, payments = null, frontendOrigins, trustProxyHops = 0 }: AppDependencies) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxyHops);
  app.use(cors({ origin: frontendOrigins, maxAge: 86_400 }));
  const json = express.json({ limit: '100kb' });
  // Uploads and machine records are read by their own route.
  app.use((req, res, next) => (/^\/api\/((kyc|freight\/bookings\/[^/]+)\/documents\/|freight\/accounts\/[^/]+\/proof|device\/)/.test(req.path) ? next() : json(req, res, next)));
  app.get('/health', (_req, res) => { res.json({ ok: true }); });

  const notify = createNotifier(db, sendText);
  // Many machines can share one internet address, so they have their own limit per machine.
  app.use('/api/device', rateLimit({ windowMs: 60_000, limit: 3000, standardHeaders: true, legacyHeaders: false }), deviceRoutes(db, notify, payments));
  // The same goes for phones on one mobile network.
  app.use('/api/driver', rateLimit({ windowMs: 60_000, limit: 3000, standardHeaders: true, legacyHeaders: false }), driverRoutes(db));
  app.use('/api', rateLimit({
    windowMs: 60_000, limit: 300, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many requests. Please wait a minute.', code: 'rate_limited' },
  }));
  app.use('/api', publicRoutes(db, { sendText, fixedCode }));

  // Everything below needs a signed-in user
  app.use('/api', authenticate(db), memberRoutes(db));
  app.use('/api/kyc', kycRoutes(db, gstLookup));
  app.use('/api/freight', freightRoutes(db, truckRouter, placeSearch, notify, payments));
  app.use('/api/admin', requireRole('admin'), adminRoutes(db), freightAdminRoutes(db, notify, payments));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
