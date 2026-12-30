import { Router } from 'express';
import { adminController } from '../controllers/admin.controller.ts';
import type { Db } from '../models/query.ts';

/** The caller must already be checked as an admin. */
export function adminRoutes(db: Db) {
  const router = Router(), admin = adminController(db);
  router.get('/profiles', admin.profiles);
  router.get('/kyc/:id', admin.kycReview);
  router.post('/kyc/:id/approve', admin.approveKyc);
  router.post('/kyc/:id/reject', admin.rejectKyc);
  return router;
}
