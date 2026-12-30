// Pretend gates, weighbridges, labs and GPS units for the demo. They send real records to the real machine API.
import { deflateSync, crc32 } from 'node:zlib';
import type { Sql } from '../src/db/sql.ts';
import type { Request, Response } from 'express';
import { todayInIndia } from '../src/utils/input.ts';
import { decodePath } from '../src/wheels/services/road.service.ts';
import { hashKey } from '../src/wheels/services/machine.service.ts';

export interface Company { id: string; name: string }
const key = (...parts: string[]) => `demo-${parts.join('-')}`;

/** A plain picture that stands for a photo of the load. */
function picture() {
  const width = 320, height = 200;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 0, 0, 0, 0], 8);
  const rows = Buffer.alloc((width + 1) * height);
  // A dark heap of coal on a light background.
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const heap = 150 - 90 * Math.exp(-(((x - 160) / 90) ** 2));
    rows[y * (width + 1) + x + 1] = y > heap ? 35 + ((x * 7 + y * 13) % 30) : 215;
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
const PHOTO = picture();

export const sampleTruck = (pg: Sql, carrier: string, number: string, tag: string, driver: string, licence: string) => pg.query(
  'INSERT INTO freight_trucks (carrier_id, number, rfid, driver_name, driver_licence, max_load_tonnes, empty_tonnes, gps_key_hash) VALUES ($1, $2, $3, $4, $5, 30, 12, $6)',
  [carrier, number, tag, driver, licence, hashKey(key('gps', number))]);
export const sampleAccount = (pg: Sql, payee: string, owner: string, holder: string) =>
  pg.query(`INSERT INTO pay_accounts (payee_id, owner_id, holder, account_number, ifsc, bank_name, name_at_bank, status, is_primary, checked_by, checked_at)
    VALUES ($1, $2, $3, '000000001234', 'DEMO0000001', 'Demo Bank', $3, 'VERIFIED', true, 'Demo', now())`, [payee, owner, holder]);

/** Trucks numbered <plate>DM0001 and up, of the usual sizes. */
export async function sampleFleet(pg: Sql, carrier: string, plate: string, count: number) {
  const sizes = [[10, 6], [16, 8.5], [21, 10], [25, 11], [30, 12], [35, 14], [40, 15.5]] as const;
  const trucks = Array.from({ length: count }, (_, i) => {
    const serial = String(i + 1).padStart(4, '0'), number = `${plate}DM${serial}`, [max_load_tonnes, empty_tonnes] = sizes[(i * 5 + 4) % sizes.length]!;
    return { place: i, number, rfid: `TAG-${plate}-${serial}`, driver_name: `Demo Driver ${plate}-${serial}`, driver_licence: `${plate}2020000${serial}`, max_load_tonnes, empty_tonnes, gps_key_hash: hashKey(key('gps', number)) };
  });
  await pg.query(`INSERT INTO freight_trucks (carrier_id, number, rfid, driver_name, driver_licence, max_load_tonnes, empty_tonnes, gps_key_hash, created_at)
    SELECT $1, number, rfid, driver_name, driver_licence, max_load_tonnes, empty_tonnes, gps_key_hash, now() + place * interval '1 millisecond'
    FROM jsonb_to_recordset($2::jsonb) AS t(place INT, number TEXT, rfid TEXT, driver_name TEXT, driver_licence TEXT, max_load_tonnes NUMERIC, empty_tonnes NUMERIC, gps_key_hash TEXT)`,
  [carrier, JSON.stringify(trucks)]);
}

/** One load that uses truck passes, part booked, with trucks, loaders and bank accounts ready. */
export async function samplePasses(pg: Sql, shipper: Company, carrier: Company) {
  const one = async (sql: string, params: unknown[]) => (await pg.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]!.id;
  const load = await one(`INSERT INTO freight_loads (shipper_id, shipper_name, material, total_tonnes, rate_per_tonne, ready_date, trip_rules,
      pickup, pickup_address, pickup_lat, pickup_lng, dropoff, dropoff_address, dropoff_lat, dropoff_lng)
    VALUES ($1, $2, 'Washed coal', 5000, 480, $3, $4, 'Talcher, Odisha', 'Sample coal mine, Gate 1, Talcher', 20.9500, 85.2300, 'Cuttack, Odisha', 'Sample power plant, Gate 3, Cuttack', 20.4700, 85.8800)`,
  [shipper.id, shipper.name, todayInIndia(), { expiry_hours: 48, material_value: 3200, shortage_percent: 0.5, late_penalty: 1000, tds_percent: 2, check_sample: true }]);
  await pg.query('SELECT * FROM book_freight($1, $2, 200, 1)', [load, carrier.id]);
  for (const [number, tag, driver, licence] of [['OD05AB1234', 'TAG-1001', 'Demo Driver One', 'OD0520200000001'], ['OD05CD5678', 'TAG-1002', 'Demo Driver Two', 'OD0520200000002']] as const) {
    await sampleTruck(pg, carrier.id, number, tag, driver, licence);
  }
  const machine = await one(`INSERT INTO freight_crews (shipper_id, name, code, kind, rate_per_tonne) VALUES ($1, 'Demo Loader Works', 'JCB-1', 'MACHINE', 14)`, [shipper.id]);
  const gang = await one(`INSERT INTO freight_crews (shipper_id, name, code, kind, rate_per_tonne) VALUES ($1, 'Demo Gang A', 'GANG-A', 'GANG', 22)`, [shipper.id]);
  const workers = await Promise.all(['One', 'Two', 'Three'].map((n, i) =>
    one('INSERT INTO freight_workers (crew_id, shipper_id, name, card) VALUES ($1, $2, $3, $4)', [gang, shipper.id, `Demo Worker ${n}`, `CARD-10${i + 1}`])));
  for (const [payee, owner, holder] of [[carrier.id, carrier.id, carrier.name], [machine, shipper.id, 'Demo Loader Works'], ...workers.map((w) => [w, shipper.id, 'Demo Worker'])] as const) {
    await sampleAccount(pg, payee, owner, holder);
  }
}

/** Moves a driver's phone one step along the road, because a demo computer does not drive. Sent like a real phone would. */
export function pretendDriver(pg: Sql, base: string) {
  return async (req: Request, res: Response) => {
    const authorization = req.headers.authorization ?? '';
    const { rows: [d] } = await pg.query<any>('SELECT d.lat, d.lng, b.load_id FROM freight_drivers d JOIN freight_bookings b ON b.id = d.booking_id WHERE d.key_hash = $1', [hashKey(authorization.replace(/^Driver /, ''))]);
    if (!d) { res.status(404).json({ error: 'Trip not found.', code: 'not_found' }); return; }
    const { rows: [l] } = await pg.query<any>('SELECT l.*, p.path FROM freight_loads l LEFT JOIN freight_paths p ON p.load_id = l.id WHERE l.id = $1', [d.load_id]);
    const road = l.path ? decodePath(l.path) : [{ lat: l.pickup_lat, lng: l.pickup_lng }, { lat: l.dropoff_lat, lng: l.dropoff_lng }];
    const now = d.lat === null ? 0 : road.reduce((best, p, i) => ((p.lat - d.lat) ** 2 + (p.lng - d.lng) ** 2 < (road[best]!.lat - d.lat) ** 2 + (road[best]!.lng - d.lng) ** 2 ? i : best), 0);
    const at = road[Math.min(road.length - 1, now + Math.ceil(road.length / 12))]!;
    const reply = await fetch(`${base}/api/driver/position`, { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify({ ...at, accuracy_m: 10 }) });
    res.status(reply.status).json(await reply.json());
  };
}

/**
 * Sends the next record of a trip ("next"), or a problem: wrong_truck, stop, lock, short. "pay_day" makes its payments due today.
 * `?crew=` chooses the loading crew.
 */
export function pretendMachines(pg: Sql, base: string, payNow: () => Promise<void>) {
  return async (req: Request, res: Response) => {
    const { id, action } = req.params as Record<string, string>;
    const { rows: [pass] } = await pg.query<any>('SELECT p.*, l.road_minutes, l.trip_rules FROM freight_passes p JOIN freight_loads l ON l.id = p.load_id WHERE p.id::text = $1', [id]);
    if (!pass) { res.status(404).json({ error: 'Trip not found.', code: 'not_found' }); return; }
    const { rows: [truck] } = await pg.query<any>('SELECT * FROM freight_trucks WHERE id = $1', [pass.truck_id]);
    const send = async (secret: string, event: object) => {
      const reply = await fetch(`${base}/api/device/events`, { method: 'POST', headers: { authorization: `Device ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify(event) });
      res.status(reply.status).json(await reply.json());
    };
    const machine = async (kind: string, side: string) => {
      const secret = key(kind, side, pass.shipper_id);
      await pg.query('INSERT INTO freight_devices (shipper_id, name, kind, side, key_hash) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (key_hash) DO UPDATE SET active = true',
        [pass.shipper_id, `Demo ${{ GATE: 'gate', WEIGHBRIDGE: 'weighbridge', LAB: 'lab' }[kind]}, ${side === 'PICKUP' ? 'pickup' : 'delivery'}`, kind, side, hashKey(secret)]);
      return secret;
    };
    const tag = { rfid: truck.rfid, plate: truck.number }, empty = Number(truck.empty_tonnes), loaded = Number(pass.loaded_tonnes);
    /** The truck cannot really drive in a demo, so the clock is moved back. */
    const back = async (minutes: number) => {
      await pg.query(`UPDATE freight_passes SET times = jsonb_set(times, '{ON_THE_WAY}', to_jsonb((times->>'ON_THE_WAY')::timestamptz - $2 * interval '1 minute')) WHERE id = $1`, [id, minutes]);
      const { rows: [{ at, day }] } = await pg.query<any>(`SELECT (times->>'ON_THE_WAY')::timestamptz - interval '10 minutes' AS at, to_char((times->>'ON_THE_WAY')::timestamptz AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day FROM freight_passes WHERE id = $1`, [id]);
      await pg.query(`INSERT INTO freight_attendance (id, worker_id, crew_id, day, at) SELECT id || '/' || $2, id, crew_id, $2, $3 FROM freight_workers WHERE crew_id = $1 AND active
        ON CONFLICT (id) DO UPDATE SET at = LEAST(freight_attendance.at, EXCLUDED.at)`, [pass.crew_id, day, at]);
    };
    const gps = async (extra = {}) => {
      const secret = key('gps', truck.number);
      await pg.query('UPDATE freight_trucks SET gps_key_hash = $2 WHERE id = $1', [truck.id, hashKey(secret)]);
      const { rows } = await pg.query<any>('SELECT path FROM freight_paths WHERE load_id = $1', [pass.load_id]);
      const road = rows[0] ? decodePath(rows[0].path) : [];
      const { rows: [l] } = await pg.query<any>('SELECT * FROM freight_loads WHERE id = $1', [pass.load_id]);
      const at = road[Math.floor(road.length / 2)] ?? { lat: (l.pickup_lat + l.dropoff_lat) / 2, lng: (l.pickup_lng + l.dropoff_lng) / 2 };
      return [secret, { type: 'GPS', ...at, lock_open: false, ...extra }] as const;
    };
    const deliver = async (share: number) => {
      await back((pass.road_minutes ?? 180) + 10);
      await send(await machine('WEIGHBRIDGE', 'DROPOFF'), { type: 'WEIGHT', ...tag, tonnes: empty + loaded * share, sealed: true, photo: PHOTO });
    };
    const wrong = () => { res.status(409).json({ error: 'This step is already recorded or out of order.', code: 'wrong_step' }); };

    if (action === 'pay_day') {
      await pg.query(`UPDATE trip_payments SET due_on = $2 WHERE pass_id = $1 AND status = 'WAITING'`, [id, todayInIndia()]);
      await payNow();
      res.json({ ok: true });
      return;
    }
    if (action === 'wrong_truck') { await send(await machine('GATE', 'PICKUP'), { type: 'ENTRY', ...tag, plate: 'OD99ZZ0000', driver_licence: truck.driver_licence }); return; }
    if (['stop', 'lock', 'short'].includes(action!)) {
      if (pass.status !== 'ON_THE_WAY') { wrong(); return; }
      if (action === 'short') { await deliver(0.94); return; }
      const [secret, event] = await gps({ lock_open: action === 'lock' });
      if (action === 'stop') {
        await pg.query('UPDATE freight_passes SET gps = gps || $2::jsonb WHERE id = $1', [id, { ...event, at: new Date().toISOString(), stop_lat: event.lat, stop_lng: event.lng, stopped_since: new Date(Date.now() - 95 * 60_000).toISOString(), stop_told: false }]);
      }
      await send(secret, event);
      return;
    }
    if (action !== 'next') { res.status(404).json({ error: 'Unknown action.', code: 'not_found' }); return; }

    if (pass.status === 'ISSUED') { await send(await machine('GATE', 'PICKUP'), { type: 'ENTRY', ...tag, driver_licence: truck.driver_licence }); return; }
    if (pass.status === 'ENTERED') { await send(await machine('WEIGHBRIDGE', 'PICKUP'), { type: 'WEIGHT', ...tag, tonnes: empty, sealed: true }); return; }
    if (pass.status === 'WEIGHED_EMPTY') {
      const { rows: crews } = await pg.query<any>('SELECT * FROM freight_crews WHERE shipper_id = $1 AND active ORDER BY created_at', [pass.shipper_id]);
      let crew = crews.find((c) => c.id === req.query.crew) ?? crews[0];
      crew ??= (await pg.query<any>(`INSERT INTO freight_crews (shipper_id, name, code, kind, rate_per_tonne) VALUES ($1, 'Demo Loader Works', 'JCB-1', 'MACHINE', 14) RETURNING *`, [pass.shipper_id])).rows[0];
      await send(await machine('WEIGHBRIDGE', 'PICKUP'), { type: 'WEIGHT', ...tag, tonnes: empty + Number(pass.planned_tonnes), sealed: true, crew_code: crew.code, photo: PHOTO });
      return;
    }
    if (pass.status === 'ON_THE_WAY') {
      if (pass.reweigh_needed && pass.reweighed_tonnes === null) {
        await back(5);
        await send(await machine('WEIGHBRIDGE', 'PICKUP'), { type: 'WEIGHT', ...tag, tonnes: empty + loaded, sealed: true });
      } else if (!pass.gps.at) await send(...await gps());
      else await deliver(0.998);
      return;
    }
    const side = ['PICKUP', 'DROPOFF'].find((s) => !pass.samples[s]);
    if (pass.status === 'DELIVERED' && !pass.result && side) {
      await send(await machine('LAB', side), { type: 'SAMPLE', pass_code: pass.code, moisture: side === 'PICKUP' ? 8 : 8.6, ash: side === 'PICKUP' ? 31 : 31.4 });
      return;
    }
    wrong();
  };
}
