import { createHash, randomBytes, randomInt } from 'node:crypto';
import { HttpError } from '../../middleware/errors.ts';
import { now, type Db, type Row } from '../../models/query.ts';
import type { Notify } from '../../services/alert.service.ts';
import { detectType, indiaDay } from '../../utils/input.ts';
import { bookingModel } from '../models/booking.model.ts';
import { crewModel } from '../models/crew.model.ts';
import { loadModel } from '../models/load.model.ts';
import { logModel, passModel } from '../models/pass.model.ts';
import { settingsModel } from '../models/settings.model.ts';
import { truckModel } from '../models/truck.model.ts';
import { documentModel } from '../models/trip-record.model.ts';
import type { PaymentClient } from './payment-client.service.ts';
import { decodePath, kmBetween, kmFromRoad, spot } from './road.service.ts';
import { checkTrip } from './trip-check.service.ts';
import type { Spot } from './truck-route.service.ts';

/** A new secret for a machine. Only its hash is stored. */
export const newKey = () => `bbw_${randomBytes(24).toString('base64url')}`;
export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');
/** Number plates as a camera or a person writes them. */
export const plate = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, '');

const STOP_MINUTES = 60, OFF_ROAD_KM = 5, SAME_PLACE_KM = 0.3, NEAR_SITE_KM = 2, REWEIGH_AFTER_MS = 2 * 60_000;
const round = (n: number) => Math.round(n * 1000) / 1000;

export interface TagRead { rfid: string; plate: string }
export interface Weighing extends TagRead { tonnes: number; sealed: boolean; crew_code?: string; photo?: string }

/** Records sent by gates, weighbridges, labs and GPS units. This is the only way a trip gets a weight, apart from an approved correction. */
export function machineService(db: Db, notify: Notify, payments: PaymentClient | null) {
  const passes = passModel(db), trucks = truckModel(db), crews = crewModel(db), loads = loadModel(db), bookings = bookingModel(db);
  const settings = settingsModel(db), files = documentModel(db), log = logModel(db);
  const about = (pass: Row) => ({ truck: pass.truck_number, code: pass.code });

  /** Refuses a reading, keeps a record of it and tells the load owner. */
  async function refuse(device: Row, pass: Row | null, message: string, seen: Row): Promise<never> {
    await log.add({ pass_id: pass?.id, company_id: device.shipper_id, actor: device.name, action: 'REFUSED', details: { reason: message, ...seen } });
    await notify([device.shipper_id], '{machine} refused truck {truck}: {reason}', { machine: device.name, truck: String(seen.plate ?? pass?.truck_number ?? ''), reason: message });
    throw new HttpError(409, message, 'refused');
  }
  const outOfOrder = () => new HttpError(409, 'This step is already recorded or out of order.', 'wrong_step');

  /** The open trip of the truck in front of the machine. Tag and plate must belong to the same registered truck. */
  async function tripAt(device: Row, read: TagRead) {
    const seen = { rfid: read.rfid, plate: plate(read.plate) };
    const truck = await trucks.byTag(read.rfid);
    if (!truck || truck.number !== seen.plate) return refuse(device, null, 'The tag and number plate do not match a registered truck.', seen);
    const pass = await passes.openOfTruck(truck.id);
    if (!pass || pass.shipper_id !== device.shipper_id) return refuse(device, null, 'This truck has no open pass for this site.', seen);
    return { truck, pass, seen };
  }
  const step = async (pass: Row, status: string, changes: Row) => {
    const saved = await passes.step(pass, { status, times: { ...pass.times, [status]: now() }, ...changes });
    if (!saved) throw outOfOrder();
    return saved;
  };
  async function savePhoto(pass: Row, kind: 'loaded' | 'delivered', photo: string | undefined): Promise<Row> {
    if (!photo) return {};
    const image = Buffer.from(photo, 'base64'), type = detectType(image);
    if (!type?.startsWith('image/')) throw new HttpError(400, 'The photo must be a JPG or PNG.', 'invalid_file');
    await files.saveFile(`${pass.id}/${kind}`, image, type);
    return { photos: { ...pass.photos, [kind]: true } };
  }

  /** Once every record is in, compares them. A clean trip goes to payment, anything else goes on hold. */
  async function conclude(passId: string) {
    const pass = (await passes.find(passId))!;
    if (pass.status !== 'DELIVERED' || pass.result) return;
    const [load, truck, booking, crew] = await Promise.all([loads.find(pass.load_id), trucks.find(pass.truck_id), bookings.find(pass.booking_id), crews.find(pass.crew_id)]);
    if (load!.trip_rules.check_sample && !(pass.samples.PICKUP && pass.samples.DROPOFF)) return;
    const totals = (await passes.totals(pass.shipper_id)).find((t) => t.booking_id === pass.booking_id)!;
    const workers = crew!.kind === 'GANG' ? (await crews.present(crew!.id, indiaDay(pass.times.ON_THE_WAY), pass.times.ON_THE_WAY)).length : null;
    const problems = checkTrip({
      pass, rules: load!.trip_rules, truck: truck!, roadMinutes: load!.road_minutes, workers,
      bookedTonnes: Number(booking!.tonnes), loadedOnBooking: Number(totals.used_tonnes),
    });
    const done = await passes.conclude(pass.id, problems.length ? 'HOLD' : 'CLEAN', problems as unknown as Row[]);
    if (!done) return;
    await log.add({ pass_id: pass.id, actor: 'BB Wheels', action: problems.length ? 'ON_HOLD' : 'CLEAN', details: { problems } });
    if (problems.length) await notify([pass.shipper_id, pass.carrier_id], 'Payment on hold for truck {truck}, pass {code}. Open the trip to see why.', about(pass));
    else payments?.settle();
  }

  async function weighAtPickup(device: Row, read: Weighing) {
    const { pass, seen } = await tripAt(device, read);
    const record = (action: string, details: Row) => log.add({ pass_id: pass.id, actor: device.name, action, details: { ...details, sealed: read.sealed } });
    const seal = read.sealed ? {} : { seal_broken: true };
    if (pass.status === 'ENTERED') {
      const saved = await step(pass, 'WEIGHED_EMPTY', { empty_tonnes: read.tonnes, ...seal });
      await record('WEIGHED_EMPTY', { tonnes: read.tonnes });
      return saved;
    }
    const net = round(read.tonnes - Number(pass.empty_tonnes));
    if (pass.status === 'WEIGHED_EMPTY') {
      if (net < 0.5) throw new HttpError(409, 'The truck is not loaded yet.', 'not_loaded');
      const crew = read.crew_code ? await crews.byCode(device.shipper_id, read.crew_code) : null;
      if (!crew) return refuse(device, pass, 'The loading crew is missing or not registered.', { ...seen, crew_code: read.crew_code ?? null });
      const { reweigh_percent } = await settings.get();
      const reweigh_needed = randomInt(100) < reweigh_percent;
      const saved = await step(pass, 'ON_THE_WAY', { loaded_tonnes: net, crew_id: crew.id, reweigh_needed, ...seal, ...await savePhoto(pass, 'loaded', read.photo) });
      await record('LOADED', { tonnes: net, crew: crew.name, reweigh: reweigh_needed });
      const booking = (await bookings.find(pass.booking_id))!;
      if (booking.status === 'READY') {
        const picked = await bookings.move(booking, 'READY', 'PICKED_UP');
        if (picked) await bookings.move(picked, 'PICKED_UP', 'ON_THE_WAY');
      }
      await notify([pass.shipper_id, pass.carrier_id], reweigh_needed
        ? 'Truck {truck} loaded {tonnes} tonnes and was picked for a second weighing before it leaves.'
        : 'Truck {truck} loaded {tonnes} tonnes and is on the way.', { ...about(pass), tonnes: net });
      return saved;
    }
    if (pass.status === 'ON_THE_WAY' && pass.reweigh_needed && pass.reweighed_tonnes === null) {
      // The same weighing sent twice must not count as the second one.
      if (Date.now() - Date.parse(pass.times.ON_THE_WAY) < REWEIGH_AFTER_MS) throw outOfOrder();
      const saved = await passes.setReweigh(pass, net);
      if (!saved) throw outOfOrder();
      await record('REWEIGHED', { tonnes: net });
      return saved;
    }
    throw outOfOrder();
  }

  async function weighAtDelivery(device: Row, read: Weighing) {
    const { pass } = await tripAt(device, read);
    if (pass.status !== 'ON_THE_WAY') throw outOfOrder();
    const net = round(read.tonnes - Number(pass.empty_tonnes));
    if (net <= 0) throw new HttpError(409, 'The truck is empty.', 'not_loaded');
    const saved = await step(pass, 'DELIVERED', { delivered_tonnes: net, ...(!read.sealed && { seal_broken: true }), ...await savePhoto(pass, 'delivered', read.photo) });
    await log.add({ pass_id: pass.id, actor: device.name, action: 'DELIVERED', details: { tonnes: net, sealed: read.sealed } });
    await conclude(pass.id);
    return saved;
  }

  /** The road line is long and the same for every truck on a load. */
  const roads = new Map<string, Spot[]>();
  async function roadOf(loadId: string) {
    let road = roads.get(loadId);
    if (!road) {
      const path = await loads.path(loadId);
      if (!path) return null;
      road = decodePath(path);
      if (roads.size >= 50) roads.delete(roads.keys().next().value!);
      roads.set(loadId, road);
    }
    return road;
  }

  return {
    async entry(device: Row, read: TagRead & { driver_licence: string }) {
      const { truck, pass, seen } = await tripAt(device, read);
      if (truck.driver_licence !== plate(read.driver_licence)) return refuse(device, pass, 'The driver is not the one registered for this truck.', seen);
      if (pass.status !== 'ISSUED') throw outOfOrder();
      if (Date.parse(pass.expires_at) < Date.now()) return refuse(device, pass, 'The pass has expired.', seen);
      const saved = await step(pass, 'ENTERED', {});
      await log.add({ pass_id: pass.id, actor: device.name, action: 'ENTERED', details: seen });
      return saved;
    },
    async attendance(device: Row, card: string) {
      const worker = await crews.workerByCard(device.shipper_id, card);
      if (!worker) return refuse(device, null, 'This worker card is not registered.', { card });
      if (await crews.markPresent(worker, indiaDay(new Date()))) {
        await log.add({ company_id: device.shipper_id, actor: device.name, action: 'PRESENT', details: { worker: worker.name } });
      }
    },
    weigh: (device: Row, read: Weighing) => (device.side === 'PICKUP' ? weighAtPickup(device, read) : weighAtDelivery(device, read)),
    async sample(device: Row, code: string, sample: { moisture: number; ash: number }) {
      const pass = await passes.byCode(code);
      if (!pass || pass.shipper_id !== device.shipper_id) throw new HttpError(404, 'Pass not found.', 'not_found');
      const ready = device.side === 'PICKUP' ? ['ON_THE_WAY', 'DELIVERED'] : ['DELIVERED'];
      if (!ready.includes(pass.status) || pass.samples[device.side]) throw outOfOrder();
      const saved = await passes.setSamples(pass, { ...pass.samples, [device.side]: sample });
      if (!saved) throw outOfOrder();
      await log.add({ pass_id: pass.id, actor: device.name, action: 'SAMPLE', details: { side: device.side, ...sample } });
      await conclude(pass.id);
      return saved;
    },
    /** Keeps the last position and counts, not the whole track. */
    async gps(truck: Row, read: Spot & { lock_open: boolean }) {
      const pass = await passes.openOfTruck(truck.id);
      if (pass?.status !== 'ON_THE_WAY') return;
      const load = (await loads.find(pass.load_id))!, old = pass.gps, at = { lat: read.lat, lng: read.lng };
      const alert = async (action: string, text: string, params: Row = {}) => {
        await log.add({ pass_id: pass.id, actor: `GPS ${truck.number}`, action, details: { ...at, ...params } });
        await notify([pass.shipper_id, pass.carrier_id], text, { ...about(pass), ...params });
      };
      const gps: Row = { ...old, ...at, at: now() };
      if (!old.at || kmBetween(at, { lat: old.stop_lat, lng: old.stop_lng }) > SAME_PLACE_KM) {
        Object.assign(gps, { stop_lat: at.lat, stop_lng: at.lng, stopped_since: gps.at, stop_told: false });
      }
      const nearSite = [spot(load.pickup_lat, load.pickup_lng), spot(load.dropoff_lat, load.dropoff_lng)].some((s) => s && kmBetween(at, s) < NEAR_SITE_KM);
      const stopped = Math.round((Date.now() - Date.parse(gps.stopped_since)) / 60_000);
      const road = await roadOf(load.id);
      const off = road ? kmFromRoad(at, road) : 0;
      const tell: Promise<void>[] = [];
      if (!nearSite && !gps.stop_told && stopped >= STOP_MINUTES) {
        Object.assign(gps, { stop_told: true, long_stops: (old.long_stops ?? 0) + 1 });
        tell.push(alert('LONG_STOP', 'Truck {truck} has been standing for {minutes} minutes.', { minutes: stopped }));
      }
      if (off > OFF_ROAD_KM && !old.off_road) tell.push(alert('OFF_ROAD', 'Truck {truck} is {km} km off its planned road.', { km: Math.round(off) }));
      if (off > OFF_ROAD_KM && !old.off_road) gps.diversions = (old.diversions ?? 0) + 1;
      gps.off_road = off > OFF_ROAD_KM;
      if (read.lock_open && !old.lock_opened) { gps.lock_opened = true; tell.push(alert('LOCK_OPENED', 'The lock of truck {truck} was opened on the way.')); }
      await passes.setGps(pass.id, gps);
      await Promise.all(tell);
    },
  };
}
