import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Db, Row } from '../../models/query.ts';
import { driverController } from '../controllers/driver.controller.ts';

/** For a driver's phone, which signs in with the private key of its trip. The website and the mobile apps use the same calls. */
export function driverRoutes(db: Db) {
  const router = Router(), driver = driverController(db);
  router.use(driver.authenticate, rateLimit({
    windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (_req, res) => ((res as express.Response).locals.driver as Row).id,
    message: { error: 'Too many requests. Please wait a minute.', code: 'rate_limited' },
  }));
  router.get('/trip', driver.trip);
  router.post('/position', driver.position);
  router.delete('/position', driver.stop);
  return router;
}
