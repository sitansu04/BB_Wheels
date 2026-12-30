import type { Request, Response } from 'express';
import { z } from 'zod';
import { currentUser } from '../../middleware/auth.ts';
import { HttpError } from '../../middleware/errors.ts';
import { profileModel } from '../../models/profile.model.ts';
import type { Db } from '../../models/query.ts';
import { feeOrderModel } from '../../payments/models/fee-order.model.ts';
import { amount, todayInIndia, uuid } from '../../utils/input.ts';
import { bookingModel } from '../models/booking.model.ts';
import { driverModel } from '../models/driver.model.ts';
import { loadModel } from '../models/load.model.ts';
import { offerModel } from '../models/offer.model.ts';
import { passModel } from '../models/pass.model.ts';
import { settingsModel } from '../models/settings.model.ts';
import { documentModel, paymentModel, ratingModel, savedRouteModel } from '../models/trip-record.model.ts';
import type { PaymentClient } from '../services/payment-client.service.ts';
import type { PlaceSearch } from '../services/place-search.service.ts';
import { NO_ROAD, spot, type roadService } from '../services/road.service.ts';
import type { TruckRouter } from '../services/truck-route.service.ts';
import { boardView, ENDED, roughKm } from '../views/freight.view.ts';

const NewRoute = z.object({ pickup: z.string().trim().max(150).default(''), dropoff: z.string().trim().max(150).default('') })
  .refine((r) => r.pickup || r.dropoff, 'Enter a pickup or a delivery place.');
const MAX_ROUTES = 10;
const NewCapacity = z.object({ tonnes: amount('Maximum capacity') });
const DistanceRequest = z.object({
  lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), load_ids: z.array(z.uuid()).min(1).max(10),
});
const PlaceQuery = z.object({
  q: z.string().trim().min(3).max(150), kind: z.enum(['town', 'address']),
  // India only, like the search itself.
  lat: z.coerce.number().min(6).max(37.5).optional(), lng: z.coerce.number().min(68).max(97.5).optional(),
});

/** The main screen, road distances, place search and a transporter's own settings. */
export function boardController(db: Db, road: ReturnType<typeof roadService>, truckRouter: TruckRouter | null, placeSearch: PlaceSearch | null, payments: PaymentClient | null) {
  const loads = loadModel(db), bookings = bookingModel(db), offers = offerModel(db), documents = documentModel(db), paid = paymentModel(db);
  const ratings = ratingModel(db), routes = savedRouteModel(db), profiles = profileModel(db), settings = settingsModel(db), feeOrders = feeOrderModel(db), passes = passModel(db), drivers = driverModel(db);
  return {
    async show(_req: Request, res: Response) {
      const user = currentUser(res), { id } = user, isCarrier = user.role === 'vendor', side = isCarrier ? 'carrier_id' : 'shipper_id';
      const today = todayInIndia();
      const [rules, open, own, received, trips, capacity, offered, docs, byHand, rated, saved, fees, status, passTotals, followed] = await Promise.all([
        settings.get(), isCarrier ? loads.open(today) : [], loads.ofShipper(id), bookings.of('shipper_id', id), bookings.of('carrier_id', id), profiles.capacity(id),
        offers.of(side, id), documents.of(side, id), paid.of(side, id), ratings.by(id), routes.of(id), feeOrders.paidBy(id), payments?.status(), passes.totals(id), drivers.active(side, id),
      ]);
      const openLoads = open.filter((l) => l.shipper_id !== id);
      const others = isCarrier ? [...openLoads, ...trips].map((r) => r.shipper_id) : [...received, ...offered].map((r) => r.carrier_id);
      res.json(boardView({
        user, today, settings: rules, payOnline: status?.fees ?? false, capacity, open: openLoads, loads: own, received, trips, offers: offered,
        documents: docs, payments: byHand, rated, routes: saved, feeOrders: fees, ratingTotals: await ratings.totals(others), passTotals, drivers: followed,
      }));
    },
    async roadOfLoad(req: Request, res: Response) {
      const user = currentUser(res);
      const load = await loads.find(uuid.parse(req.params.id));
      if (!load || (user.role !== 'vendor' && load.shipper_id !== user.id)) throw new HttpError(404, 'Load not found.', 'not_found');
      const found = await road.ofLoad(load).catch((e) => {
        console.error('Truck route failed for load', load.id, e);
        return NO_ROAD;
      });
      // The road line ends at the exact gate, so it is only for transporters with a booking.
      if (user.role === 'vendor' && !(await bookings.onLoad(load.id, user.id)).some((b) => !ENDED.includes(b.status))) {
        res.json({ km: found.km === null ? null : Math.round(found.km), minutes: found.minutes, path: null });
        return;
      }
      res.json(found);
    },
    /** Suggestions while typing. The text can be an exact address, so it is never logged. */
    async places(req: Request, res: Response) {
      const { q, kind, lat, lng } = PlaceQuery.parse(req.query);
      if (!placeSearch) { res.json([]); return; }
      try {
        res.json(await placeSearch(q, kind, spot(lat, lng)));
      } catch (e) {
        console.error('Place search failed:', e instanceof Error ? e.name : 'unknown error');
        throw new HttpError(502, 'Place suggestions are not available right now.', 'search_down');
      }
    },
    /** Truck road distance from the transporter to each pickup. The position is used here and never stored or logged. */
    async roadDistances(req: Request, res: Response) {
      const { lat, lng, load_ids } = DistanceRequest.parse(req.body);
      const open = await loads.allOpen();
      const result: Record<string, number | null> = {};
      const queue = [...new Set(load_ids)];
      const worker = async () => {
        for (let id = queue.shift(); id; id = queue.shift()) {
          const load = open.find((l) => l.id === id);
          const to = load && spot(load.pickup_lat, load.pickup_lng);
          const found = truckRouter && to
            ? await truckRouter({ lat, lng }, to).catch((e) => { console.error('Road distance failed for load', id, e); return null; })
            : null;
          result[id] = found ? roughKm(found.km) : null;
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      res.json(result);
    },
    async setCapacity(req: Request, res: Response) {
      await profiles.setCapacity(currentUser(res).id, NewCapacity.parse(req.body).tonnes);
      res.status(204).end();
    },
    async saveRoute(req: Request, res: Response) {
      const route = NewRoute.parse(req.body), carrier_id = currentUser(res).id;
      if ((await routes.of(carrier_id)).length >= MAX_ROUTES) throw new HttpError(409, `You can save up to ${MAX_ROUTES} routes. Remove one first.`, 'too_many_routes');
      res.status(201).json(await routes.create({ ...route, carrier_id }));
    },
    async removeRoute(req: Request, res: Response) {
      await routes.remove(uuid.parse(req.params.id), currentUser(res).id);
      res.status(204).end();
    },
  };
}
