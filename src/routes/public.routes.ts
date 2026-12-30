import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { fileController } from '../controllers/file.controller.ts';
import { kycController } from '../controllers/kyc.controller.ts';
import { signInController } from '../controllers/sign-in.controller.ts';
import type { Db } from '../models/query.ts';
import type { OtpOptions } from '../services/sign-in.service.ts';

const few = (minutes: number, limit: number) => rateLimit({
  windowMs: minutes * 60_000, limit, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many attempts. Please try again later.', code: 'rate_limited' },
});

/** Open to everyone, without signing in. */
export function publicRoutes(db: Db, otp: OtpOptions) {
  const router = Router(), signIn = signInController(db, otp);
  router.post('/register', few(60, 30), signIn.register);
  router.post('/login', few(15, 60), signIn.login);
  router.post('/login/code', few(60, 30), signIn.sendCode);
  router.post('/login/phone', few(15, 60), signIn.loginWithCode);
  router.post('/logout', signIn.logout);
  router.post('/tax-id/check', kycController(db, null).checkGstin);
  router.get('/files/:secret', fileController(db).open);
  return router;
}
