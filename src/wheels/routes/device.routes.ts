import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Db, Row } from '../../models/query.ts';
import type { Notify } from '../../services/alert.service.ts';
import { deviceController } from '../controllers/device.controller.ts';
import { machineService } from '../services/machine.service.ts';
import type { PaymentClient } from '../services/payment-client.service.ts';

/** For gates, weighbridges, labs and truck GPS units. */
export function deviceRoutes(db: Db, notify: Notify, payments: PaymentClient | null) {
  const router = Router(), devices = deviceController(db, machineService(db, notify, payments));
  router.use(devices.authenticate, rateLimit({
    windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (_req, res) => ((res as express.Response).locals.device ?? (res as express.Response).locals.truck as Row).id,
    message: { error: 'Too many records. Please wait a minute.', code: 'rate_limited' },
  }));
  // Weighings carry a photo.
  router.post('/events', express.json({ limit: '7mb' }), devices.event);
  return router;
}
