import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { currentUser } from '../../middleware/auth.ts';
import { HttpError } from '../../middleware/errors.ts';
import type { Db, Row } from '../../models/query.ts';
import { text, uuid } from '../../utils/input.ts';
import { bookingModel } from '../models/booking.model.ts';
import { driverModel } from '../models/driver.model.ts';
import { passModel } from '../models/pass.model.ts';
import { hashKey, newKey } from '../services/machine.service.ts';
import { driverTripView, driverView, type DriverStatus } from '../views/driver.view.ts';

const MOST = 20;
const NewDriver = z.object({ name: text('Driver name', 100).optional(), pass_id: uuid.nullish() });
const Position = z.object({
  lat: z.number().min(6).max(37.5), lng: z.number().min(68).max(97.5), // India only, like the rest of the map
  accuracy_m: z.number().min(0).max(1e6).transform(Math.round).nullable().default(null),
});

/**
 * Follows a driver's phone while a trip is on the way. The driver opens a private link and agrees first, and needs no account.
 * A phone can report any position, so this is only for people to look at. It is never used to approve or pay a trip.
 */
export function driverController(db: Db) {
  const drivers = driverModel(db), bookings = bookingModel(db), passes = passModel(db);
  const ended = () => new HttpError(409, 'This trip has ended.', 'trip_ended');

  async function tripOf(driver: Row): Promise<{ booking: Row; status: DriverStatus }> {
    const [booking, pass] = await Promise.all([bookings.find(driver.booking_id), driver.pass_id ? passes.find(driver.pass_id) : null]);
    return { booking: booking!, status: driver.ended_at ? 'ENDED' : (pass ?? booking!).status === 'ON_THE_WAY' ? 'ON_THE_WAY' : 'WAITING' };
  }

  return {
    // For the transporter
    async add(req: Request, res: Response) {
      const input = NewDriver.parse(req.body), booking = await bookings.findMine(uuid.parse(req.params.id), 'carrier_id', currentUser(res).id);
      if (!booking) throw new HttpError(404, 'Booking not found.', 'not_found');
      if (['DELIVERED', 'CANCELLED', 'RELEASED'].includes(booking.status)) throw ended();
      let truck = null;
      if (booking.uses_passes) {
        const pass = input.pass_id ? await passes.find(input.pass_id) : null;
        if (!pass || pass.booking_id !== booking.id) throw new HttpError(404, 'Trip not found.', 'not_found');
        if (['DELIVERED', 'CANCELLED'].includes(pass.status)) throw ended();
        // One phone per truck trip. A new link replaces the old one.
        await drivers.removeOfPass(pass.id);
        truck = { pass_id: pass.id, driver_name: pass.driver_name, truck_number: pass.truck_number };
      } else if ((await drivers.ofBooking(booking.id)).length >= MOST) throw new HttpError(409, 'You can follow up to 20 drivers on one booking. Remove one first.', 'too_many');
      const key = newKey();
      const driver = await drivers.create({
        booking_id: booking.id, shipper_id: booking.shipper_id, carrier_id: booking.carrier_id, key_hash: hashKey(key),
        ...(truck ?? { driver_name: text('Driver name', 100).parse(input.name) }),
      });
      res.status(201).json({ ...driverView(driver), key });
    },
    async remove(req: Request, res: Response) {
      if (!await drivers.remove(uuid.parse(req.params.id), currentUser(res).id)) throw new HttpError(404, 'Not found. Refresh and try again.', 'not_found');
      res.status(204).end();
    },

    // For the driver's phone
    async authenticate(req: Request, res: Response, next: NextFunction) {
      const key = req.headers.authorization?.match(/^Driver (\S+)$/i)?.[1];
      res.locals.driver = key ? await drivers.byKey(hashKey(key)) : null;
      if (!res.locals.driver) throw new HttpError(401, 'This link no longer works. Ask your transporter for a new one.', 'unauthenticated');
      next();
    },
    async trip(_req: Request, res: Response) {
      const driver = res.locals.driver as Row, { booking, status } = await tripOf(driver);
      res.json(driverTripView(driver, booking, status));
    },
    /** Keeps only the last position, and only while the trip is on the way. Positions are never logged. */
    async position(req: Request, res: Response) {
      const at = Position.parse(req.body), driver = res.locals.driver as Row, { status } = await tripOf(driver);
      if (status !== 'ON_THE_WAY') { res.json({ status }); return; }
      res.json({ status: await drivers.place(driver.id, at) ? status : 'ENDED' });
    },
    async stop(_req: Request, res: Response) {
      await drivers.erase((res.locals.driver as Row).id);
      res.status(204).end();
    },
  };
}
