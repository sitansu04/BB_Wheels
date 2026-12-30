import { Router } from 'express';
import type { Db } from '../../models/query.ts';
import type { Notify } from '../../services/alert.service.ts';
import { freightAdminController } from '../controllers/freight-admin.controller.ts';
import { payAccountController } from '../controllers/pay-account.controller.ts';
import { passController } from '../controllers/pass.controller.ts';
import type { PaymentClient } from '../services/payment-client.service.ts';

/** The caller must already be checked as an admin. */
export function freightAdminRoutes(db: Db, notify: Notify, payments: PaymentClient | null) {
  const router = Router(), admin = freightAdminController(db), passes = passController(db, notify, payments), accounts = payAccountController(db, payments);
  router.get('/freight-settings', admin.settings);
  router.put('/freight-settings', admin.saveSettings);
  router.get('/freight-fees', admin.fees);
  router.get('/freight-corrections', passes.pendingCorrections);
  router.post('/freight-corrections/:id/approve', passes.approveCorrection);
  router.post('/freight-corrections/:id/decline', passes.declineCorrection);
  router.get('/freight-accounts', accounts.inReview);
  router.get('/freight-accounts/:id/proof', accounts.openProof);
  router.post('/freight-accounts/:id/approve', accounts.approve);
  router.post('/freight-accounts/:id/reject', accounts.reject);
  return router;
}
