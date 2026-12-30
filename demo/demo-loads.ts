// Ten load owners, ten transporters and 100 sample loads for the BB Wheels demo. Every company and address is made up.
import type { Sql } from '../src/db/sql.ts';
import { addDays, todayInIndia } from '../src/utils/input.ts';
import { sampleAccount, sampleFleet, type Company } from './demo-machines.ts';
import { ROUTES, roads, routeKey } from './demo-routes.ts';

type AddCompany = (role: 'industry' | 'vendor', name: string, person: string, email: string, pan: string, code: string, state: string, city: string) => Promise<Company>;
type Material = [name: string, tonnes: number];

// Each owner has three routes in ROUTES, in the same order.
const OWNERS: [name: string, code: string, state: string, city: string, materials: Material[]][] = [
  ['Demo Mahanadi Steel Ltd', '21', 'Odisha', 'Rourkela', [['Iron ore fines', 60000], ['Coking coal', 25000], ['Steel coils', 4000], ['Iron ore lumps', 35000], ['Manganese ore', 9000], ['TMT bars', 2500], ['Steel plates', 1800], ['Dolomite', 12000], ['Steel billets', 6000], ['Blast furnace slag', 20000]]],
  ['Demo Korba Power Ltd', '22', 'Chhattisgarh', 'Korba', [['Steam coal', 80000], ['Washed coal', 30000], ['Bottom ash', 15000], ['Fly ash', 22000], ['Transformer parts', 180], ['Lignite', 18000], ['Gypsum', 7000], ['Boiler tubes', 350], ['Coal fines', 26000], ['Biomass pellets', 3000]]],
  ['Demo Aravalli Cement Ltd', '08', 'Rajasthan', 'Udaipur', [['Cement bags', 8000], ['Kota stone', 1500], ['Limestone', 40000], ['Cement clinker', 24000], ['Marble slabs', 900], ['Silica sand', 10000], ['White cement', 1200], ['Sandstone blocks', 2200], ['Feldspar', 5000], ['Wall putty', 600]]],
  ['Demo Punjab Agro Foods', '03', 'Punjab', 'Ludhiana', [['Wheat', 12000], ['Paddy', 7000], ['Basmati rice', 3000], ['Maize', 5000], ['Wheat flour', 900], ['Mustard seed', 1600], ['Cattle feed', 1100], ['Barley', 2400], ['Rice bran', 1300], ['Potatoes', 800]]],
  ['Demo Gujarat Fertilisers Ltd', '24', 'Gujarat', 'Vadodara', [['Urea', 15000], ['Soda ash', 4500], ['DAP fertiliser', 9000], ['Potash', 8000], ['Caustic soda flakes', 1200], ['Rock phosphate', 14000], ['Industrial salt', 20000], ['PVC resin', 950], ['Bentonite', 6500], ['Sulphur', 5500]]],
  ['Demo Sahyadri Consumer Goods', '27', 'Maharashtra', 'Navi Mumbai', [['Sugar', 4000], ['Onions', 700], ['Frozen peas', 150], ['Packaged drinking water', 500], ['Grapes', 120], ['Tinned food', 260], ['Soap and detergent', 420], ['Tomatoes', 90], ['Biscuits', 180], ['Milk powder', 240]]],
  ['Demo Deccan Buildmart', '29', 'Karnataka', 'Bengaluru', [['Barytes', 11000], ['Floor tiles', 650], ['Granite blocks', 3200], ['Ballari iron ore', 45000], ['Plywood', 210], ['Crushed stone', 16000], ['Sponge iron', 7500], ['Glass sheets', 160], ['Bricks', 2800], ['Sanitary ware', 140]]],
  ['Demo Kongu Mills and Machines', '33', 'Tamil Nadu', 'Coimbatore', [['Cotton yarn', 380], ['Pump sets', 220], ['Raw cotton', 1400], ['Fabric rolls', 170], ['Sago', 900], ['Timber logs', 2600], ['Motor castings', 480], ['Aluminium ingots', 750], ['Copra', 640], ['Garments', 75]]],
  ['Demo Coromandel Port Traders', '37', 'Andhra Pradesh', 'Visakhapatnam', [['Aluminium coils', 1900], ['Non-basmati rice', 8500], ['Palm oil in drums', 2100], ['Scrap metal', 5200], ['Red chillies', 310], ['Imported coal', 32000], ['Copper cathodes', 420], ['Black gram', 1250], ['Frozen shrimp', 130], ['Zinc ingots', 860]]],
  ['Demo Brahmaputra Tea and Jute', '18', 'Assam', 'Guwahati', [['Tea chests', 190], ['Jute bags', 520], ['Petroleum coke', 13000], ['Bamboo', 1700], ['Paper reels', 1050], ['Ball clay', 6200], ['Ginger', 85], ['Raw jute', 2300], ['Ferro alloys', 3400], ['Rubber sheets', 270]]],
];
const TRANSPORTERS: [name: string, code: string, state: string, city: string, plate: string][] = [
  ['Demo Kalinga Roadways', '21', 'Odisha', 'Cuttack', 'OD33'], ['Demo Hooghly Carriers', '19', 'West Bengal', 'Kolkata', 'WB23'],
  ['Demo Yamuna Freight Lines', '07', 'Delhi', 'Delhi', 'DL01'], ['Demo Thar Transport Co', '08', 'Rajasthan', 'Jodhpur', 'RJ19'],
  ['Demo Saurashtra Trucking', '24', 'Gujarat', 'Rajkot', 'GJ03'], ['Demo Western Ghats Movers', '27', 'Maharashtra', 'Pune', 'MH12'],
  ['Demo Cauvery Goods Carriers', '29', 'Karnataka', 'Bengaluru', 'KA51'], ['Demo Pandian Lorry Service', '33', 'Tamil Nadu', 'Salem', 'TN30'],
  ['Demo Godavari Logistics', '37', 'Andhra Pradesh', 'Vijayawada', 'AP16'], ['Demo Kaziranga Haulage', '18', 'Assam', 'Guwahati', 'AS01'],
];

/** Random fleet sizes from 10 to 1,000 trucks. The fixed start gives the same sizes at every restart. */
export function fleetSizes(start = 2026) {
  let state = start;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return 10 + Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32) * 991);
  };
}

type Status = 'BOOKED' | 'READY' | 'PICKED_UP' | 'ON_THE_WAY' | 'DELIVERED';
const STEPS: Status[] = ['READY', 'PICKED_UP', 'ON_THE_WAY', 'DELIVERED'];
interface Part { percent: number; status?: Status; cancelled?: true; end?: 'PAID' | 'WAITING' | 'PROBLEM'; advance?: true }
/** Ten situations. Every owner has one load in each. `ready` is days from today, `started` is hours since the first step. */
const SITUATIONS: { ready: number; started?: number; min?: true; passes?: true; parts: Part[] }[] = [
  { ready: 6, min: true, parts: [{ percent: 25 }] },
  { ready: 9, parts: [{ percent: 30 }, { percent: 20 }] },
  { ready: 3, started: 3, parts: [{ percent: 40, status: 'READY', advance: true }, { percent: 25 }, { percent: 15 }] },
  { ready: 0, started: 8, parts: [{ percent: 35, status: 'ON_THE_WAY', advance: true }, { percent: 30, status: 'PICKED_UP' }, { percent: 20, status: 'ON_THE_WAY' }, { percent: 15, status: 'READY' }] },
  { ready: -12, started: 288, parts: [{ percent: 60, status: 'DELIVERED', end: 'PAID', advance: true }, { percent: 40, status: 'DELIVERED', end: 'PAID' }] },
  { ready: -4, started: 96, parts: [{ percent: 55, status: 'DELIVERED', end: 'WAITING', advance: true }, { percent: 45, status: 'DELIVERED', end: 'PROBLEM' }] },
  { ready: 0, passes: true, parts: [{ percent: 20 }, { percent: 15 }] },
  { ready: 8, parts: [{ percent: 30, cancelled: true }, { percent: 25 }] },
  { ready: -3, parts: [{ percent: 20 }] }, // Never picked up, so the owner can release it.
  { ready: 14, min: true, parts: [{ percent: 50 }, { percent: 30 }] },
];

/** A one-page PDF that stands for the photo of a signed receipt. */
function receipt(): Buffer {
  const text = 'BT /F1 22 Tf 60 740 Td (Sample delivery receipt) Tj 0 -36 Td /F1 13 Tf (Made up for the BB Wheels demo. Not a real document.) Tj ET';
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${text.length}>>\nstream\n${text}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let out = '%PDF-1.4\n';
  const at = objects.map((body, i) => { const start = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return start; });
  const table = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export async function sampleMarket(pg: Sql, addCompany: AddCompany) {
  const letter = (i: number) => String.fromCharCode(65 + i), two = (i: number) => String(i + 1).padStart(2, '0');
  const nextFleet = fleetSizes(), owners: Company[] = [], carriers: Company[] = [];
  for (const [i, [name, code, state, city]] of OWNERS.entries()) {
    owners.push(await addCompany('industry', name, `Demo Load Owner ${i + 1}`, `loader${i + 1}@demo.test`, `AAACD30${two(i)}${letter(i)}`, code, state, city));
  }
  for (const [i, [name, code, state, city, plate]] of TRANSPORTERS.entries()) {
    const carrier = await addCompany('vendor', name, `Demo Transporter ${i + 1}`, `transporter${i + 1}@demo.test`, `AAACD40${two(i)}${letter(i)}`, code, state, city);
    carriers.push(carrier);
    await sampleFleet(pg, carrier.id, plate, nextFleet());
    await sampleAccount(pg, carrier.id, carrier.id, carrier.name);
  }
  // Set to a believable size at the end, once it is known how much each one carries.
  await pg.query('UPDATE profiles SET max_capacity_tonnes = 100000000 WHERE id = ANY($1::uuid[])', [carriers.map((c) => c.id)]);

  const today = todayInIndia(), road = roads(), paper = receipt();
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const day = (iso: string) => new Date(Date.parse(iso) + 5.5 * 3_600_000).toISOString().slice(0, 10);
  for (let k = 0; k < 10; k++) for (const [o, [, , , , materials]] of OWNERS.entries()) {
    const owner = owners[o]!, [material, tonnes] = materials[k]!, route = ROUTES[o * 3 + (k % 3)]!, way = road[routeKey(route)];
    const { ready, started = 0, min, passes, parts } = SITUATIONS[(k + o * 3) % 10]!;
    const rate = Math.round(((way?.km ?? 400) * (tonnes < 1000 ? 3.4 : 2.3) + 180) / 10) * 10; // Small loads cost more per tonne.
    const bookedAgo = started + 6 + ((k * 10 + o) % 9) * 2 + (ready < 0 && !started ? 96 : 0), postedAgo = bookedAgo + 5 + ((k * 7 + o * 3) % 40);
    // The database books nothing after the ready date, so past dates are set once the bookings are made.
    const { rows } = await pg.query<{ id: string }>(
      `INSERT INTO freight_loads (shipper_id, shipper_name, material, total_tonnes, min_tonnes, rate_per_tonne, ready_date, created_at, trip_rules, road_km, road_minutes,
        pickup, pickup_address, pickup_lat, pickup_lng, dropoff, dropoff_address, dropoff_lat, dropoff_lng)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`,
      [owner.id, owner.name, material, tonnes, min ? Math.ceil(tonnes / 20) : null, rate, today, ago(postedAgo),
        passes ? { expiry_hours: 72, material_value: 3000, shortage_percent: 0.5, late_penalty: 1000, tds_percent: 2, check_sample: /coal/i.test(material) } : null,
        way?.km ?? null, way?.minutes ?? null, ...route[0], ...route[1]]);
    const load = rows[0]!.id;
    if (way) await pg.query('INSERT INTO freight_paths VALUES ($1, $2)', [load, way.path]);

    for (const [n, part] of parts.entries()) {
      const carrier = carriers[(k + o * 4 + n * 3) % 10]!, share = (tonnes * part.percent) / 100;
      const { rows: [booking] } = await pg.query<{ id: string }>('SELECT id FROM book_freight($1, $2, $3, 1)', [load, carrier.id, share]);
      const id = booking!.id;
      if (part.cancelled) await pg.query('SELECT * FROM cancel_freight($1, $2, $3, 5)', [id, carrier.id, today]);
      const reached = STEPS.slice(0, STEPS.indexOf(part.status as Status) + 1);
      const hours = [0, 2, 3, 3 + Math.ceil((way?.minutes ?? 600) / 60) + 4]; // Since the first step.
      const times = Object.fromEntries(reached.map((s, i) => [s, ago(started - hours[i]! - n / 2)]));
      const arrived = part.status === 'DELIVERED' ? Math.round(share * (1 - (((k + o + n) % 6) / 1000)) * 100) / 100 : null;
      const confirmed = part.end === 'PAID' ? new Date(Date.parse(times.DELIVERED!) + 20 * 3_600_000).toISOString() : null;
      await pg.query(
        `UPDATE freight_bookings SET created_at = $2, status = COALESCE($3, status), status_times = status_times || $4::jsonb, delivered_tonnes = $5, confirmed_at = $6, problem = $7 WHERE id = $1`,
        [id, ago(bookedAgo - n), part.status ?? null, times, arrived, confirmed, part.end === 'PROBLEM' ? 'The stamp on the receipt is not clear. Please add a new photo.' : null]);
      if (arrived !== null) {
        await pg.query(`INSERT INTO stored_files (id, content_type, body) VALUES ($1, 'application/pdf', $2)`, [`freight/${id}/receipt`, paper]);
        await pg.query(`INSERT INTO freight_documents (id, booking_id, shipper_id, carrier_id, kind, file_name, uploaded_by, uploaded_at) VALUES ($1,$2,$3,$4,'receipt','sample-receipt.pdf',$4,$5)`,
          [`${id}/receipt`, id, owner.id, carrier.id, times.DELIVERED]);
      }
      const pay = (kind: string, amount: number, on: string, received: boolean) => pg.query(
        `INSERT INTO freight_payments (booking_id, shipper_id, carrier_id, kind, amount, paid_on, reference, received_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,'SAMPLE',$7,$8)`,
        [id, owner.id, carrier.id, kind, Math.round(amount * 100) / 100, day(on), received ? on : null, on]);
      const advance = part.advance ? Math.round(share * rate * 0.2) : 0;
      if (advance) await pay('ADVANCE', advance, ago(bookedAgo - n - 1), true);
      if (confirmed) {
        await pay('BALANCE', arrived! * rate - advance, new Date(Date.parse(confirmed) + 24 * 3_600_000).toISOString(), n === 0);
        for (const [rater, rated, stars] of [[owner.id, carrier.id, 5 - ((k + n) % 3)], [carrier.id, owner.id, 5 - (o % 2)]] as const) {
          await pg.query('INSERT INTO freight_ratings (booking_id, rater_id, rated_id, stars) VALUES ($1,$2,$3,$4)', [id, rater, rated, stars]);
        }
      }
    }
    if (ready !== 0) {
      await pg.query('UPDATE freight_loads SET ready_date = $2 WHERE id = $1', [load, addDays(today, ready)]);
      await pg.query('UPDATE freight_bookings SET ready_date = $2 WHERE load_id = $1', [load, addDays(today, ready)]);
    }
  }
  await pg.query(`UPDATE profiles p SET max_capacity_tonnes = 5000 * (1 + CEIL(1.4 * (SELECT COALESCE(SUM(tonnes), 0) FROM freight_bookings
    WHERE carrier_id = p.id AND status NOT IN ('DELIVERED', 'CANCELLED', 'RELEASED')) / 5000)) WHERE id = ANY($1::uuid[])`, [carriers.map((c) => c.id)]);
}
