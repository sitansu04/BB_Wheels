// Sample companies, loads, bookings and trucks. All made up.
import type { Sql } from '../src/db/sql.ts';
import { hashPassword } from '../src/utils/secret.ts';
import { gstinCheckDigit } from '../src/utils/gst.ts';
import { addDays, todayInIndia } from '../src/utils/input.ts';
import { fleetSizes, sampleMarket } from './demo-loads.ts';
import { sampleFleet, samplePasses } from './demo-machines.ts';
import { ROADS_BY_NAME } from './demo-sample-roads.ts';

export const DEMO_PASSWORD = process.env.DEMO_PASSWORD?.trim() || 'demo1234';
/** Used only by the demo: pretend payments, and the day the sample dates were last moved to. */
const DEMO_TABLES = `
  CREATE TABLE IF NOT EXISTS public.demo_orders (id TEXT PRIMARY KEY, amount NUMERIC(14, 2) NOT NULL, paid BOOLEAN NOT NULL DEFAULT FALSE);
  CREATE TABLE IF NOT EXISTS public.demo_day (id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id), day DATE NOT NULL);
`;
export const makeGstin = (pan: string, stateCode = '19') => { const first = `${stateCode}${pan}1Z`; return first + gstinCheckDigit(first); };

/** Makes the demo tables, and keeps the password of the sample accounts the same as DEMO_PASSWORD. Returns true if the database has no sample data yet. */
export async function prepareDemo(sql: Sql): Promise<boolean> {
  await sql.exec(DEMO_TABLES);
  if ((await sql.query('SELECT 1 FROM demo_day')).rows.length) {
    await sql.query(`UPDATE accounts SET password_hash = $1 WHERE email LIKE '%@demo.test'`, [await hashPassword(DEMO_PASSWORD)]);
    return false;
  }
  return !(await sql.query('SELECT 1 FROM accounts LIMIT 1')).rows.length;
}

/** Moves the ready dates forward as days pass, so the sample loads stay open for booking. */
export async function keepDatesFresh(sql: Sql) {
  await sql.transaction(async (tx) => {
    const { rows: [saved] } = await tx.query<{ day: string }>('SELECT day FROM demo_day FOR UPDATE'), today = todayInIndia();
    if (!saved || saved.day >= today) return;
    for (const table of ['freight_loads', 'freight_bookings']) await tx.query(`UPDATE ${table} SET ready_date = ready_date + ($1::date - $2::date)`, [today, saved.day]);
    await tx.query('UPDATE demo_day SET day = $1', [today]);
  });
}

export async function addSampleData(pg: Sql) {
  const password = await hashPassword(DEMO_PASSWORD);
  async function company(role: 'industry' | 'vendor' | 'admin', name: string, person: string, email: string, pan: string, code: string, state: string, city: string, status: 'approved' | 'review' = 'approved') {
    const { rows } = await pg.query<{ id: string }>('INSERT INTO accounts (email, password_hash) VALUES ($1, $2) RETURNING id', [email, password]);
    const id = rows[0]!.id, approved = status === 'approved';
    await pg.query(
      `INSERT INTO profiles (id, email, role, company_name, full_name, pan, gstin, state, city, verified, phone, kyc_submitted_at, kyc_note, gst_legal_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'00000 00000',now(),$11,$12)`,
      [id, email, role, name, person, pan, makeGstin(pan, code), state, city, approved, approved ? null : 'The GST lookup service did not answer.', approved ? name : null]);
    return { id, name, state };
  }
  await company('admin', 'BB Wheels Administration', 'Demo Admin', 'admin@demo.test', 'AAACD0000A', '19', 'West Bengal', 'Kolkata');
  const buyers = [
    await company('industry', 'Demo Suryodaya Infra Ltd', 'Demo Buyer', 'buyer@demo.test', 'AAACD1001A', '19', 'West Bengal', 'Kolkata'),
    await company('industry', 'Demo Narmada Textiles Pvt Ltd', 'Demo Buyer Two', 'buyer2@demo.test', 'AAACD1002B', '24', 'Gujarat', 'Surat'),
    await company('industry', 'Demo Deccan Power Works', 'Demo Buyer Three', 'buyer3@demo.test', 'AAACD1003C', '36', 'Telangana', 'Hyderabad'),
  ];
  const vendors = [
    await company('vendor', 'Demo Eastern Steel Traders', 'Demo Supplier', 'supplier@demo.test', 'AAACD2001A', '20', 'Jharkhand', 'Jamshedpur'),
    await company('vendor', 'Demo Kaveri Electricals', 'Demo Supplier Two', 'supplier2@demo.test', 'AAACD2002B', '33', 'Tamil Nadu', 'Coimbatore'),
    await company('vendor', 'Demo Aravalli Packaging', 'Demo Supplier Three', 'supplier3@demo.test', 'AAACD2003C', '08', 'Rajasthan', 'Jaipur'),
    await company('vendor', 'Demo Konkan Logistics', 'Demo Supplier Four', 'supplier4@demo.test', 'AAACD2004D', '27', 'Maharashtra', 'Pune'),
    await company('vendor', 'Demo Ganga Buildmart', 'Demo Supplier Five', 'supplier5@demo.test', 'AAACD2005E', '09', 'Uttar Pradesh', 'Kanpur', 'review'),
  ];
  const today = todayInIndia();

  // Freight loads for the BB Wheels app. The second one is already part booked.
  type Spot = [place: string, address: string, lat: number, lng: number];
  const freight: [shipper: { id: string; name: string }, material: string, pickup: Spot, dropoff: Spot, tonnes: number, rate: number, daysAhead: number, booked: [vendor: number, tonnes: number][]][] = [
    [buyers[0]!, 'Coal', ['Paradip, Odisha', 'Sample coal yard, Gate 2, Paradip Port', 20.2653, 86.6720], ['Kalinganagar, Odisha', 'Sample steel plant, Gate 4, raw material yard, Kalinganagar', 20.9630, 86.0270], 900000, 410, 3, []],
    [buyers[2]!, 'Fly ash', ['Ramagundam, Telangana', 'Sample ash silo, Gate 1, Ramagundam', 18.7600, 79.4600], ['Hyderabad, Telangana', 'Sample cement depot, Plot 12, Hyderabad', 17.5200, 78.4300], 40000, 620, 2, [[1, 15000]]],
    [buyers[1]!, 'Packing cartons', ['Jaipur, Rajasthan', 'Sample packaging unit, Shed 9, Jaipur', 26.7800, 75.8300], ['Surat, Gujarat', 'Sample warehouse, Dock 3, Surat', 21.1300, 72.8600], 120, 2400, 1, []],
  ];
  for (const [v, tonnes] of [[0, 300000], [1, 20000], [3, 600000]] as const) {
    await pg.query('UPDATE profiles SET max_capacity_tonnes = $2 WHERE id = $1', [vendors[v]!.id, tonnes]);
  }
  for (const [i, [shipper, material, pickup, dropoff, tonnes, rate, ahead, booked]] of freight.entries()) {
    const { rows } = await pg.query<{ id: string }>(
      `INSERT INTO freight_loads (shipper_id, shipper_name, material, total_tonnes, rate_per_tonne, ready_date, created_at,
        pickup, pickup_address, pickup_lat, pickup_lng, dropoff, dropoff_address, dropoff_lat, dropoff_lng)
       VALUES ($1,$2,$3,$4,$5,$6, now() - $7 * interval '1 hour', $8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [shipper.id, shipper.name, material, tonnes, rate, addDays(today, ahead), i + 1, ...pickup, ...dropoff]);
    for (const [v, part] of booked) await pg.query('SELECT * FROM book_freight($1, $2, $3, 1)', [rows[0]!.id, vendors[v]!.id, part]);
  }

  // A load whose ready date has passed, with a booking that was never picked up.
  {
    const [place, address, lat, lng] = ['Bokaro, Jharkhand', 'Sample limestone yard, Gate 3, Bokaro', 23.6700, 86.1500];
    const { rows } = await pg.query<{ id: string }>(
      `INSERT INTO freight_loads (shipper_id, shipper_name, material, total_tonnes, min_tonnes, rate_per_tonne, ready_date, created_at,
        pickup, pickup_address, pickup_lat, pickup_lng, dropoff, dropoff_address, dropoff_lat, dropoff_lng)
       VALUES ($1,$2,'Limestone',5000,100,520,$3, now() - interval '5 days', $4,$5,$6,$7,'Durgapur, West Bengal','Sample plant, Gate 1, Durgapur',23.5200,87.3100) RETURNING id`,
      [buyers[0]!.id, buyers[0]!.name, today, place, address, lat, lng]);
    await pg.query('SELECT * FROM book_freight($1, $2, 800, 1)', [rows[0]!.id, vendors[3]!.id]);
    await pg.query(`UPDATE freight_loads SET ready_date = $2 WHERE id = $1`, [rows[0]!.id, addDays(today, -3)]);
    await pg.query(`UPDATE freight_bookings SET ready_date = $2, created_at = now() - interval '4 days' WHERE load_id = $1`, [rows[0]!.id, addDays(today, -3)]);
  }

  await samplePasses(pg, buyers[0]!, vendors[0]!);
  const nextFleet = fleetSizes(7);
  for (const [v, plate] of [[0, 'JH05'], [1, 'TN37'], [3, 'MH14']] as const) await sampleFleet(pg, vendors[v]!.id, plate, nextFleet());
  await sampleMarket(pg, company); // loader1 to loader10 and transporter1 to transporter10

  // The fee applies to the sample loads too.
  await pg.exec('UPDATE freight_loads SET fee_per_tonne = 20; UPDATE freight_bookings SET fee_per_tonne = 20;');
  for (const { id, pickup, dropoff } of (await pg.query('SELECT id, pickup, dropoff FROM freight_loads WHERE road_km IS NULL')).rows) {
    const road = ROADS_BY_NAME[`${pickup} > ${dropoff}`];
    if (!road) continue;
    await pg.query('INSERT INTO freight_paths VALUES ($1, $2)', [id, road.path]);
    await pg.query('UPDATE freight_loads SET road_km = $2, road_minutes = $3 WHERE id = $1', [id, road.km, road.minutes]);
  }
  await pg.query('INSERT INTO demo_day (day) VALUES ($1)', [today]);
}
