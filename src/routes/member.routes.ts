import { Router } from 'express';
import { accountController } from '../controllers/account.controller.ts';
import type { Db } from '../models/query.ts';

/** For every signed-in user. */
export function memberRoutes(db: Db) {
  const router = Router(), account = accountController(db);
  router.get('/me', account.me);
  router.get('/notifications', account.notifications);
  router.post('/notifications/read', account.readNotifications);
  return router;
}
