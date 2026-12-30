import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { kycController } from '../controllers/kyc.controller.ts';
import { currentUser, requireRole } from '../middleware/auth.ts';
import { HttpError } from '../middleware/errors.ts';
import type { Db } from '../models/query.ts';
import type { GstLookup } from '../services/gst-lookup.service.ts';

function requireEditable(_req: Request, res: Response, next: NextFunction) {
  if (currentUser(res).verified) {
    throw new HttpError(409, 'Your business is already approved. Contact BB Wheels to change these details.', 'already_approved');
  }
  next();
}

export function kycRoutes(db: Db, gstLookup: GstLookup | null) {
  const router = Router(), kyc = kycController(db, gstLookup);
  // Each submission can cost a paid lookup.
  const submitLimit = rateLimit({
    windowMs: 60 * 60_000, limit: 10, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (_req, res) => currentUser(res as Response).id,
    message: { error: 'Too many attempts. Please try again in an hour.', code: 'rate_limited' },
  });
  router.use(requireRole('industry', 'vendor'));
  router.get('/', kyc.show);
  router.put('/details', requireEditable, kyc.saveDetails);
  router.put('/first-details', requireRole('vendor'), kyc.saveFirstDetails);
  router.put('/documents/:kind', requireEditable, express.raw({ type: () => true, limit: '4mb' }), kyc.uploadDocument);
  router.post('/submit', requireEditable, submitLimit, kyc.submit);
  return router;
}
