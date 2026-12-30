import type { Request, Response } from 'express';
import { z } from 'zod';
import { currentUser } from '../../middleware/auth.ts';
import { HttpError } from '../../middleware/errors.ts';
import { profileModel } from '../../models/profile.model.ts';
import { errorCode, type Db, type Row } from '../../models/query.ts';
import type { Notify } from '../../services/alert.service.ts';
import { amount, text, todayInIndia, uuid } from '../../utils/input.ts';
import { loadModel } from '../models/load.model.ts';
import { offerModel } from '../models/offer.model.ts';
import { settingsModel } from '../models/settings.model.ts';
import { savedRouteModel } from '../models/trip-record.model.ts';
import type { roadService } from '../services/road.service.ts';
import { about, numbers } from '../views/freight.view.ts';
import { freightError } from './freight-error.ts';

const position = (label: string, limit: number) =>
  z.number({ error: `Mark the ${label} spot on the map.` }).min(-limit, 'Invalid map position.').max(limit, 'Invalid map position.');
/** Empty means there is no smallest booking. */
const optionalAmount = (label: string) =>
  z.preprocess((v) => (v === '' || v === undefined ? null : v), amount(label).nullable());
const readyDate = z.iso.date('Choose the date the load is ready.')
  .refine((d) => d >= todayInIndia(), 'The ready date cannot be in the past.');
const between = (label: string, min: number, max: number) =>
  z.union([z.number(), z.string().trim().min(1)], { error: `${label} is required.` }).pipe(z.coerce.number<string | number>({ error: `${label} must be a number.` }).min(min, `${label} must be at least ${min}.`).max(max, `${label} can be up to ${max}.`));
/** What a trip with truck passes must meet, and what is deducted from its payment. */
const TripRules = z.object({
  expiry_hours: between('Pass validity in hours', 1, 240).pipe(z.number().int('Pass validity must be whole hours.')),
  material_value: between('Material value per tonne', 0, 1e7),
  shortage_percent: between('Allowed shortage', 0, 10),
  late_penalty: between('Late penalty', 0, 1e6),
  tds_percent: between('TDS', 0, 30),
  check_sample: z.boolean({ error: 'Choose if samples are checked.' }),
});
const NewLoad = z.object({
  material: text('Material', 100),
  pickup: text('Pickup place', 150),
  dropoff: text('Drop place', 150),
  pickup_address: text('Full pickup address', 300),
  pickup_lat: position('pickup', 90),
  pickup_lng: position('pickup', 180),
  dropoff_address: text('Full delivery address', 300),
  dropoff_lat: position('delivery', 90),
  dropoff_lng: position('delivery', 180),
  total_tonnes: amount('Total tonnes'),
  rate_per_tonne: amount('Price per tonne'),
  min_tonnes: optionalAmount('Smallest booking'),
  ready_date: readyDate,
  /** The BB Wheels fee shown on the form. */
  fee_per_tonne: z.number().optional(),
  /** Null means trips are recorded by hand, without truck passes. */
  trip_rules: TripRules.nullable().default(null),
}).refine((l) => l.min_tonnes === null || l.min_tonnes <= l.total_tonnes, 'The smallest booking cannot be more than the total tonnes.');
const NewDate = z.object({ ready_date: readyDate });
const NewOffer = z.object({
  tonnes: amount('Tonnes'), version: z.number({ error: 'Refresh the page and try again.' }).int(), rate_per_tonne: amount('Your price per tonne'),
});
const offerGone = () => new HttpError(409, 'This offer is no longer open.', 'offer_closed');

/** Posting and changing loads, and price offers on them. */
export function loadController(db: Db, road: ReturnType<typeof roadService>, notify: Notify) {
  const loads = loadModel(db), offers = offerModel(db), settings = settingsModel(db), routes = savedRouteModel(db), profiles = profileModel(db);

  /** Tells transporters whose saved routes match. */
  async function announce(load: Row) {
    const carriers = await routes.matches(load.pickup, load.dropoff).catch((e) => { console.error('Could not match saved routes for load', load.id, e); return []; });
    await notify(carriers, 'New load on your route: {tonnes} tonnes of {material}, {pickup} to {dropoff}, ₹{rate} per tonne.', {
      tonnes: Number(load.total_tonnes) - Number(load.booked_tonnes), material: load.material, pickup: load.pickup, dropoff: load.dropoff, rate: Number(load.rate_per_tonne),
    });
  }
  const change = (id: unknown, shipper: string, fields: object | null) => loads.change(uuid.parse(id), shipper, fields).catch((e) => {
    if (errorCode(e) === 'BB409') throw new HttpError(409, 'This load has a booking, so it can no longer be changed or removed.', 'already_booked');
    if (errorCode(e) === 'BB423') throw new HttpError(403, 'Loads cannot be changed after posting.', 'edit_off');
    throw freightError(e);
  });
  /** The load owner declines, or the transporter withdraws. */
  const end = (side: 'shipper_id' | 'carrier_id', status: 'DECLINED' | 'WITHDRAWN') => async (req: Request, res: Response) => {
    const offer = await offers.end(uuid.parse(req.params.id), side, currentUser(res).id, status);
    if (!offer) throw offerGone();
    if (status === 'DECLINED') await notify([offer.carrier_id], '{company} declined your price offer for {material}, {pickup} to {dropoff}.', { ...about(offer), company: offer.shipper_name });
    res.json(numbers(offer));
  };

  return {
    async create(req: Request, res: Response) {
      const input = NewLoad.parse(req.body), user = currentUser(res);
      // The fee is fixed when the load is posted, so a later change never affects it.
      const { fee_per_tonne } = await settings.get();
      if (input.fee_per_tonne !== undefined && input.fee_per_tonne !== fee_per_tonne) {
        throw new HttpError(409, 'The BB Wheels fee has just changed. Check it and post again.', 'fee_changed');
      }
      const load = await loads.create({ ...input, fee_per_tonne, shipper_id: user.id, shipper_name: user.company_name });
      road.workOut(load);
      await announce(load);
      res.status(201).json(numbers(load));
    },
    async edit(req: Request, res: Response) {
      const load = await change(req.params.id, currentUser(res).id, NewLoad.parse(req.body));
      road.workOut(load);
      res.json(numbers(load));
    },
    async remove(req: Request, res: Response) {
      await change(req.params.id, currentUser(res).id, null);
      res.status(204).end();
    },
    /** Opens a load again after its ready date passed with tonnes left. Existing bookings keep their own date. */
    async setReadyDate(req: Request, res: Response) {
      const { ready_date } = NewDate.parse(req.body);
      const load = await loads.find(uuid.parse(req.params.id));
      if (!load || load.shipper_id !== currentUser(res).id) throw freightError({ code: 'BB404' });
      if (load.ready_date >= todayInIndia()) throw new HttpError(409, 'The ready date of this load has not passed yet.', 'not_expired');
      const updated = await loads.setReadyDate(load.id, load.version, ready_date);
      if (!updated) throw freightError({ code: 'BB412' });
      await offers.closeOnLoad(load.id);
      if (updated.is_open) await announce(updated);
      res.json(numbers(updated));
    },

    /** Offers a different price. Nothing is booked until the load owner accepts. */
    async offer(req: Request, res: Response) {
      const { tonnes, version, rate_per_tonne } = NewOffer.parse(req.body), user = currentUser(res);
      if (!(await settings.get()).allow_offers) throw new HttpError(403, 'This load has a fixed price.', 'offers_off');
      const [l, capacity] = await Promise.all([loads.find(uuid.parse(req.params.id)), profiles.capacity(user.id)]);
      // Early checks for a clear message. Accepting the offer checks all of this again, safely.
      if (!l) throw freightError({ code: 'BB404' });
      if (l.version !== version) throw freightError({ code: 'BB412' });
      if (l.ready_date < todayInIndia()) throw freightError({ code: 'BB414' });
      const left = Number(l.total_tonnes) - Number(l.booked_tonnes);
      if (tonnes > left) throw freightError({ code: 'BB409' });
      if (l.min_tonnes !== null && tonnes < Math.min(Number(l.min_tonnes), left)) throw freightError({ code: 'BB415' });
      if (capacity === null) throw freightError({ code: 'BB410' });
      if (tonnes > capacity) throw freightError({ code: 'BB411' });
      const offer = await offers.create({
        load_id: l.id, load_version: version, shipper_id: l.shipper_id, shipper_name: l.shipper_name, carrier_id: user.id, carrier_name: user.company_name,
        material: l.material, pickup: l.pickup, dropoff: l.dropoff, tonnes, rate_per_tonne,
      }).catch((e) => {
        if (errorCode(e) === '23505') throw new HttpError(409, 'You already have an offer waiting on this load. Withdraw it to send a new one.', 'offer_exists');
        throw errorCode(e) === '23503' ? freightError({ code: 'BB404' }) : e;
      });
      await notify([l.shipper_id], '{company} offers ₹{rate} per tonne for {tonnes} tonnes of {material}, {pickup} to {dropoff}.', { ...about(offer), rate: rate_per_tonne });
      res.status(201).json(numbers(offer));
    },
    async acceptOffer(req: Request, res: Response) {
      const trip = await offers.accept(uuid.parse(req.params.id), currentUser(res).id).catch((e) => {
        switch (errorCode(e)) {
          case 'BB413': case 'BB412': throw offerGone();
          case 'BB423': throw new HttpError(403, 'Price offers are switched off.', 'offers_off');
          case 'BB409': throw new HttpError(409, 'This offer is for more tonnes than are left on the load.', 'not_enough_left');
          case 'BB410': case 'BB411': throw new HttpError(409, 'This transporter no longer has enough free capacity for this offer.', 'over_capacity');
          default: throw freightError(e);
        }
      });
      await notify([trip.carrier_id], '{company} accepted your offer. You booked {tonnes} tonnes of {material}, {pickup} to {dropoff}.', { ...about(trip), company: trip.shipper_name });
      res.status(201).json(numbers(trip));
    },
    declineOffer: end('shipper_id', 'DECLINED'),
    withdrawOffer: end('carrier_id', 'WITHDRAWN'),
  };
}
