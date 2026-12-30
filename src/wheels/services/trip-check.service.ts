import type { Row } from '../../models/query.ts';

/** `text` is shown to people, with {values} filled in. The website translates it. */
export interface Problem { code: string; text: string; params: Record<string, string | number> }
export interface TripFacts {
  pass: Row; rules: Row; truck: Row;
  /** Normal truck driving time, or null if it is not known. */
  roadMinutes: number | null;
  bookedTonnes: number;
  /** Loaded tonnes of every trip on the booking, this one included. */
  loadedOnBooking: number;
  /** Workers present that day, or null if a contractor's machine loaded the truck. */
  workers: number | null;
}
const HOLD_SHORTAGE = 1, GAIN = 0.5, REWEIGH = 0.5, EMPTY = 3, SAMPLE = 2;
const round = (n: number) => Math.round(n * 1000) / 1000;

/** Compares all records of a finished trip. An empty list means it is clean and can be paid. */
export function checkTrip({ pass: p, rules, truck, roadMinutes, bookedTonnes, loadedOnBooking, workers }: TripFacts): Problem[] {
  const found: Problem[] = [];
  const add = (code: string, text: string, params: Problem['params'] = {}) => { found.push({ code, text, params }); };
  const loaded = Number(p.loaded_tonnes), delivered = Number(p.delivered_tonnes), empty = Number(p.empty_tonnes);
  const minutes = Math.round((Date.parse(p.times.DELIVERED) - Date.parse(p.times.ON_THE_WAY)) / 60_000);
  if (roadMinutes !== null && minutes < roadMinutes / 2) add('too_fast', 'The trip took {minutes} minutes. A truck normally needs about {normal}.', { minutes, normal: roadMinutes });
  const short = ((loaded - delivered) / loaded) * 100;
  if (short > Number(rules.shortage_percent) + HOLD_SHORTAGE) add('short', '{tonnes} tonnes are missing ({percent}%).', { tonnes: round(loaded - delivered), percent: Math.round(short * 100) / 100 });
  if (short < -GAIN) add('gained', 'The truck arrived with {tonnes} tonnes more than it loaded.', { tonnes: round(delivered - loaded) });
  if (loaded > Number(truck.max_load_tonnes)) add('overloaded', 'Loaded {tonnes} tonnes. The truck is registered for {max}.', { tonnes: loaded, max: Number(truck.max_load_tonnes) });
  if (Math.abs(empty - Number(truck.empty_tonnes)) / Number(truck.empty_tonnes) > EMPTY / 100) add('empty_weight', 'The empty truck weighed {tonnes} tonnes. It is registered at {normal}.', { tonnes: empty, normal: Number(truck.empty_tonnes) });
  if (loadedOnBooking > bookedTonnes) add('over_booking', 'The trips have loaded more than the {tonnes} booked tonnes.', { tonnes: bookedTonnes });
  if (p.reweigh_needed && p.reweighed_tonnes === null) add('reweigh_missing', 'The truck was picked for a second weighing but skipped it.');
  if (p.reweighed_tonnes !== null && Math.abs(Number(p.reweighed_tonnes) - loaded) / loaded > REWEIGH / 100) add('reweigh', 'The second weighing showed {tonnes} tonnes, not {loaded}.', { tonnes: Number(p.reweighed_tonnes), loaded });
  if (p.seal_broken) add('seal', 'A weighbridge reported a broken seal.');
  if (p.gps.lock_opened) add('lock', 'The electronic lock was opened on the way.');
  if (!p.gps.at) add('no_gps', 'No GPS position was received during the trip.');
  if (!p.photos.loaded || !p.photos.delivered) add('no_photo', 'A photo of the load is missing.');
  if (rules.check_sample) {
    const { PICKUP: a, DROPOFF: b } = p.samples;
    if (Math.abs(a.moisture - b.moisture) > SAMPLE) add('moisture', 'Moisture was {before}% at loading and {after}% at delivery.', { before: a.moisture, after: b.moisture });
    if (Math.abs(a.ash - b.ash) > SAMPLE) add('ash', 'Ash was {before}% at loading and {after}% at delivery.', { before: a.ash, after: b.ash });
  }
  if (workers === 0) add('no_attendance', 'No worker of the loading gang was marked present that day.');
  return found;
}
