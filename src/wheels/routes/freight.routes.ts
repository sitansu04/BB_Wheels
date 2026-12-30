import express, { Router, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { currentUser, requireApproved, requireRole } from '../../middleware/auth.ts';
import type { Db } from '../../models/query.ts';
import type { Notify } from '../../services/alert.service.ts';
import { boardController } from '../controllers/board.controller.ts';
import { bookingController } from '../controllers/booking.controller.ts';
import { driverController } from '../controllers/driver.controller.ts';
import { loadController } from '../controllers/load.controller.ts';
import { passController } from '../controllers/pass.controller.ts';
import { payAccountController } from '../controllers/pay-account.controller.ts';
import { setupController } from '../controllers/setup.controller.ts';
import type { PaymentClient } from '../services/payment-client.service.ts';
import type { PlaceSearch } from '../services/place-search.service.ts';
import { roadService } from '../services/road.service.ts';
import type { TruckRouter } from '../services/truck-route.service.ts';

const perUser = (limit: number, error: string, minutes = 1) => rateLimit({
  windowMs: minutes * 60_000, limit, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (_req, res) => currentUser(res as Response).id, message: { error, code: 'rate_limited' },
});

/** For load owners (industry) and transporters (vendor). */
export function freightRoutes(db: Db, truckRouter: TruckRouter | null, placeSearch: PlaceSearch | null, notify: Notify, payments: PaymentClient | null) {
  const router = Router(), owner = requireRole('industry'), transporter = requireRole('vendor');
  const road = roadService(db, truckRouter);
  const board = boardController(db, road, truckRouter, placeSearch, payments), loads = loadController(db, road, notify);
  const bookings = bookingController(db, notify, payments), passes = passController(db, notify, payments), setup = setupController(db), accounts = payAccountController(db, payments), drivers = driverController(db);
  router.use(requireRole('industry', 'vendor'));

  router.get('/', board.show);
  router.get('/places', perUser(60, 'Too many place searches. Please wait a minute.'), board.places);
  router.post('/road-distances', transporter, perUser(20, 'Too many distance checks. Please wait a minute.'), board.roadDistances);
  router.put('/capacity', transporter, board.setCapacity);
  router.post('/routes', transporter, board.saveRoute);
  router.delete('/routes/:id', transporter, board.removeRoute);

  router.get('/control', passes.show);
  router.post('/trucks', transporter, requireApproved, setup.addTruck);
  router.delete('/trucks/:id', transporter, setup.removeTruck);
  router.post('/devices', owner, requireApproved, setup.addDevice);
  router.delete('/devices/:id', owner, setup.removeDevice);
  router.post('/crews', owner, requireApproved, setup.addCrew);
  router.delete('/crews/:id', owner, setup.removeCrew);
  router.post('/crews/:id/workers', owner, requireApproved, setup.addWorker);
  router.delete('/workers/:id', owner, setup.removeWorker);

  router.get('/accounts', accounts.show);
  // Each new account can cost a paid check.
  router.post('/accounts', requireApproved, perUser(20, 'Too many accounts added. Please try again in an hour.', 60), accounts.add);
  router.put('/accounts/:id/proof', requireApproved, express.raw({ type: () => true, limit: '4mb' }), accounts.uploadProof);
  router.post('/accounts/:id/use', requireApproved, accounts.use);
  router.delete('/accounts/:id', accounts.remove);

  router.post('/bookings/:id/drivers', transporter, requireApproved, drivers.add);
  router.delete('/drivers/:id', transporter, drivers.remove);

  router.post('/bookings/:id/passes', transporter, requireApproved, passes.issue);
  router.post('/bookings/:id/finish', transporter, passes.finish);
  router.post('/passes/:id/cancel', transporter, passes.cancel);
  router.get('/passes/:id/log', passes.history);
  router.get('/passes/:id/photos/:kind', passes.photo);
  router.post('/passes/:id/corrections', passes.askCorrection);
  router.post('/corrections/:id/approve', passes.approveCorrection);
  router.post('/corrections/:id/decline', passes.declineCorrection);
  router.post('/trip-payments/:id/paid', owner, passes.markPaid);

  router.post('/offers/:id/accept', owner, requireApproved, loads.acceptOffer);
  router.post('/offers/:id/decline', owner, loads.declineOffer);
  router.post('/offers/:id/withdraw', transporter, loads.withdrawOffer);

  router.post('/bookings/:id/cancel', transporter, bookings.cancel);
  router.post('/bookings/:id/status', transporter, bookings.setStatus);
  router.post('/bookings/:id/release', owner, bookings.release);
  router.put('/bookings/:id/documents/:kind', express.raw({ type: () => true, limit: '4mb' }), bookings.uploadDocument);
  router.get('/bookings/:id/documents/:kind', bookings.openDocument);
  router.post('/bookings/:id/deliver', transporter, bookings.deliver);
  router.post('/bookings/:id/confirm', owner, bookings.confirm);
  router.post('/bookings/:id/problem', owner, bookings.reportProblem);
  router.post('/bookings/:id/payments', owner, bookings.recordPayment);
  router.post('/bookings/:id/rating', bookings.rate);
  router.post('/bookings/:id/fee/pay', owner, bookings.payFee);
  router.post('/bookings/:id/fee/check', owner, bookings.checkFee);
  router.post('/payments/:id/received', transporter, bookings.receivedPayment);
  router.delete('/payments/:id', owner, bookings.removePayment);

  router.post('/', owner, requireApproved, loads.create);
  router.put('/:id', owner, requireApproved, loads.edit);
  router.delete('/:id', owner, loads.remove);
  router.put('/:id/ready-date', owner, requireApproved, loads.setReadyDate);
  router.get('/:id/route', board.roadOfLoad);
  router.post('/:id/book', transporter, requireApproved, bookings.book);
  router.post('/:id/offers', transporter, requireApproved, loads.offer);
  return router;
}
