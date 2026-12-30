import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import type { Sql } from '../src/db/sql.ts';
import { createApp } from '../src/app.ts';
import { shareEqually, transporterPayment } from '../src/payments/services/amounts.ts';
import { createCashfreeBankLookup, type BankLookup } from '../src/payments/services/bank-lookup.service.ts';
import type { Payout, PayoutResult } from '../src/payments/services/payout.service.ts';
import { addDays, todayInIndia } from '../src/utils/input.ts';
import { decodePath, kmFromRoad } from '../src/wheels/services/road.service.ts';
import { createDatabase, TestDb, startPayments } from './helpers.ts';

let pg: Sql, db: any;
let server: ReturnType<ReturnType<typeof createApp>['listen']>;
let payments: Awaited<ReturnType<typeof startPayments>>;
let base = '', owner = '', other = '', carrier = '', rival = '', admin = '';
let gate = '', scale = '', farScale = '', lab = '', farLab = '';
const sent: Payout[] = [];
const transfers = new Map<string, PayoutResult>();
let bank: 'ok' | 'fails' | 'no answer' = 'ok';
const PHOTO = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]).toString('base64');

let calls = 0;
async function call(token: string, method: string, path: string, body?: unknown, scheme = 'Bearer') {
  const res = await fetch(base + path, {
    method, headers: { authorization: `${scheme} ${token}`, 'content-type': 'application/json', 'x-forwarded-for': `10.1.0.${Math.floor(calls++ / 100)}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (res.status === 204 ? null : await res.json()) as any };
}
const send = (key: string, event: object) => call(key, 'POST', '/api/device/events', event, 'Device');
async function made(token: string, path: string, body: object) {
  const res = await call(token, 'POST', path, body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}
async function company(name: string, role: string) {
  const { rows } = await pg.query<{ id: string }>('INSERT INTO accounts (email) VALUES ($1) RETURNING id', [`${name}@example.test`]);
  await pg.query('UPDATE profiles SET company_name=$2, role=$3, verified=true, max_capacity_tonnes=9e6 WHERE id=$1', [rows[0]!.id, name, role]);
  return rows[0]!.id;
}
const rules = { expiry_hours: 48, material_value: 3000, shortage_percent: 0.5, late_penalty: 500, tds_percent: 2, check_sample: false };
const load = (extra = {}) => ({
  material: 'Coal', pickup: 'Mine', dropoff: 'Plant', total_tonnes: 1000, rate_per_tonne: 400, pickup_address: 'Gate 2', pickup_lat: 20.27, pickup_lng: 86.67,
  dropoff_address: 'Gate 4', dropoff_lat: 20.95, dropoff_lng: 86.03, ready_date: todayInIndia(), trip_rules: rules, ...extra,
});
/** The routing service's road line format. */
function encode(points: [number, number][]) {
  let out = '', last = [0, 0];
  for (const point of points) {
    const now = point.map((v) => Math.round(v * 1e6));
    for (const i of [0, 1]) {
      const change = now[i]! - last[i]!;
      let value = change < 0 ? ~(change << 1) : change << 1;
      for (; value >= 32; value >>>= 5) out += String.fromCharCode((32 | (value & 31)) + 63);
      out += String.fromCharCode(value + 63);
    }
    last = now;
  }
  return out;
}
let trucks = 0;
async function truck(who = carrier, extra = {}) {
  const n = String(++trucks).padStart(4, '0');
  return made(who, '/api/freight/trucks', { number: `OD 05 AB ${n}`, rfid: `TAG-${n}`, driver_name: 'Ravi', driver_licence: `OD05 2020000${n}`, max_load_tonnes: 30, empty_tonnes: 12, ...extra });
}
async function booking(extra = {}, tonnes = 100) {
  const posted = await made(owner, '/api/freight', load(extra));
  return (await made(carrier, `/api/freight/${posted.id}/book`, { tonnes, version: 1 })).id as string;
}
const issue = (trip: string, t: any, tonnes = 25, who = carrier) => call(who, 'POST', `/api/freight/bookings/${trip}/passes`, { truck_id: t.id, tonnes });
const tag = (t: any) => ({ rfid: t.rfid, plate: t.number });
const enter = (t: any) => send(gate, { type: 'ENTRY', ...tag(t), driver_licence: t.driver_licence });
const weigh = (t: any, tonnes: number, extra = {}, key = scale) => send(key, { type: 'WEIGHT', ...tag(t), tonnes, sealed: true, ...extra });
const position = (t: any, extra = {}) => send(t.key, { type: 'GPS', lat: 20.6, lng: 86.35, lock_open: false, ...extra });
/** A truck normally needs 197 minutes, so the tests move the loading time back. */
const travel = (pass: string, minutes = 200) =>
  pg.query(`UPDATE freight_passes SET times = jsonb_set(times, '{ON_THE_WAY}', to_jsonb(now() - $2 * interval '1 minute')) WHERE id = $1`, [pass, minutes]);
/** Up to and including loading. */
async function loaded(trip: string, t: any, tonnes = 25, crew_code = 'JCB-1') {
  const pass = await issue(trip, t);
  assert.equal(pass.status, 201, JSON.stringify(pass.body));
  assert.deepEqual([(await enter(t)).body.status, (await weigh(t, 12)).body.status], ['ENTERED', 'WEIGHED_EMPTY']);
  const full = await weigh(t, 12 + tonnes, { crew_code, photo: PHOTO });
  assert.equal(full.body.status, 'ON_THE_WAY', JSON.stringify(full.body));
  return pass.body.id as string;
}
async function delivered(trip: string, t: any, tonnes = 24.9, minutes = 200, photo: string | null = PHOTO) {
  const id = await loaded(trip, t);
  assert.equal((await position(t)).status, 200);
  await travel(id, minutes);
  assert.equal((await weigh(t, 12 + tonnes, photo ? { photo } : {}, farScale)).body.status, 'DELIVERED');
  return id;
}
const seen = async (id: string, who = owner) => (await call(who, 'GET', '/api/freight/control')).body.passes.find((p: any) => p.id === id);
const codes = (pass: any) => pass.problems.map((p: any) => p.code);
const settings = async (changes: object) => {
  const now = (await call(admin, 'GET', '/api/admin/freight-settings')).body;
  assert.equal((await call(admin, 'PUT', '/api/admin/freight-settings', { ...now, ...changes })).status, 200);
};
const alerts = async (who: string) => (await call(who, 'GET', '/api/notifications')).body.map((n: any) => n.message) as string[];
const account = (who: string, payee: string, extra = {}) => call(who, 'POST', '/api/freight/accounts', { payee_id: payee, account_number: '123456789012', ifsc: 'SBIN0001234', ...extra });
const accountsOf = async (who: string, payee = who) => (await call(who, 'GET', '/api/freight/accounts')).body.find((p: any) => p.id === payee).accounts as any[];
const proof = (who: string, id: string, body = Buffer.from('%PDF-1.4 cheque')) => fetch(`${base}/api/freight/accounts/${id}/proof?name=cheque.pdf`, { method: 'PUT', headers: { authorization: `Bearer ${who}` }, body }).then((r) => r.status);
/** What the pretend bank says: ends in 00 = unknown, 11 = someone else's, 22 = does not answer. */
const bankLookup: BankLookup = async ({ accountNumber: n, name }) => {
  if (n.endsWith('22')) throw new Error('timeout');
  return n.endsWith('00') ? { result: 'INVALID', code: 'INVALID_ACCOUNT_FAIL', nameAtBank: null, bankName: null, nameMatches: false }
    : { result: 'VALID', code: 'ACCOUNT_IS_VALID', nameAtBank: n.endsWith('11') ? 'Somebody Else' : name.toUpperCase(), bankName: 'Test Bank', nameMatches: false };
};
const history = async (id: string, who = owner) => (await call(who, 'GET', `/api/freight/passes/${id}/log`)).body.map((l: any) => l.action) as string[];

before(async () => {
  pg = await createDatabase();
  db = new TestDb(pg);
  payments = await startPayments({
    db, feeGateway: null, bankLookup, payouts: {
      mode: 'demo', find: async (id) => transfers.get(id) ?? null,
      send: async (p) => {
        sent.push(p);
        const result: PayoutResult = bank === 'ok' ? { status: 'PAID', reference: `UTR${sent.length}` } : { status: 'FAILED', reference: null };
        if (bank === 'no answer') { transfers.set(p.id, { status: 'PAID', reference: 'UTR-LATE' }); throw new Error('timeout'); }
        transfers.set(p.id, result);
        return result;
      },
    },
  });
  server = createApp({ db, gstLookup: null, truckRouter: async () => ({ km: 120, minutes: 197, path: '' }), payments: payments.client, frontendOrigins: [], trustProxyHops: 1 }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  owner = await company('owner', 'industry'); other = await company('other', 'industry');
  carrier = await company('carrier', 'vendor'); rival = await company('rival', 'vendor'); admin = await company('admin', 'admin');
  const machine = async (kind: string, side: string) => (await made(owner, '/api/freight/devices', { name: `${kind} ${side}`, kind, side })).key as string;
  gate = await machine('GATE', 'PICKUP'); scale = await machine('WEIGHBRIDGE', 'PICKUP'); farScale = await machine('WEIGHBRIDGE', 'DROPOFF');
  lab = await machine('LAB', 'PICKUP'); farLab = await machine('LAB', 'DROPOFF');
  await made(owner, '/api/freight/crews', { name: 'Loader Co', code: 'jcb-1', kind: 'MACHINE', rate_per_tonne: 12 });
  await settings({ reweigh_percent: 0, pay_days: 3 });
});
beforeEach(() => { sent.length = 0; bank = 'ok'; });
after(async () => { server.close(); payments.close(); await pg.close(); });

test('a clean trip is approved and paid without anyone typing a bill', async () => {
  const trip = await booking(), t = await truck();
  const id = await delivered(trip, t);
  await payments.run();
  const pass = await seen(id);
  assert.deepEqual([pass.status, pass.result, pass.problems, pass.loaded_tonnes, pass.delivered_tonnes, pass.crew], ['DELIVERED', 'CLEAN', [], 25, 24.9, 'Loader Co']);
  // 24.9 t x 400 = 9,960. The 0.1 t lost is within the allowed 0.5%. TDS 2% = 199.20.
  const [mine, loader] = ['TRANSPORTER', 'LOADER'].map((k) => pass.payments.find((p: any) => p.payee_kind === k));
  assert.deepEqual([mine.gross, mine.shortage, mine.penalty, mine.tds, mine.net, mine.status, mine.due_on], [9960, 0, 0, 199.2, 9760.8, 'WAITING', addDays(todayInIndia(), 3)]);
  assert.deepEqual([loader.tonnes, loader.net], [25, 300], 'the contractor is paid for the loaded tonnes');
  const theirs = await seen(id, carrier);
  assert.deepEqual([theirs.payments.map((p: any) => p.payee_kind), theirs.crew], [['TRANSPORTER'], null], 'the transporter does not see what loaders are paid');

  assert.equal((await account(carrier, carrier)).status, 204);
  await payments.run();
  assert.equal(sent.length, 0, 'nothing is sent before it is due');
  await pg.query('UPDATE trip_payments SET due_on = $1', [todayInIndia()]);
  await Promise.all([payments.run(), payments.run()]);
  await payments.run();
  assert.deepEqual(sent.map((p) => [p.amount, p.accountNumber]), [[9760.8, '123456789012']], 'paid once, and not to the loader without a bank account');
  const paid = (await seen(id, carrier)).payments[0];
  assert.deepEqual([paid.status, paid.reference], ['PAID', 'UTR1']);
  assert.deepEqual(await history(id), ['PASS_ISSUED', 'ENTERED', 'WEIGHED_EMPTY', 'LOADED', 'DELIVERED', 'CLEAN', 'PAYMENT_WORKED_OUT', 'PAID']);
  assert.ok(!(await history(id, carrier)).includes('PAYMENT_WORKED_OUT'));
  assert.ok((await alerts(carrier)).some((m) => m.includes('₹9,760.8') && m.includes('UTR1')));

  const board = await call(owner, 'GET', '/api/freight');
  assert.equal(board.body.my_loads.flatMap((l: any) => l.bookings).find((b: any) => b.id === trip).status, 'ON_THE_WAY', 'the booking follows its trucks');
  const done = await call(carrier, 'POST', `/api/freight/bookings/${trip}/finish`);
  assert.deepEqual([done.body.status, done.body.delivered_tonnes, Boolean(done.body.confirmed_at)], ['DELIVERED', 24.9, true]);
  const b = (await call(owner, 'GET', '/api/freight')).body.my_loads.flatMap((l: any) => l.bookings).find((x: any) => x.id === trip);
  assert.deepEqual([b.amount_due, b.paid, b.balance, b.fee.amount], [9760.8, 9760.8, 0, 498]);
});

test('only the registered truck, tag and driver get in', async () => {
  const trip = await booking(), t = await truck(), second = await truck();
  assert.equal((await enter(t)).body.code, 'refused', 'no pass yet');
  const pass = await issue(trip, t);
  assert.match(pass.body.code, /^BBP-[A-Z2-9]{8}$/);
  assert.equal((await send(gate, { type: 'ENTRY', rfid: t.rfid, plate: second.number, driver_licence: t.driver_licence })).body.code, 'refused', 'tag on another truck');
  assert.equal((await send(gate, { type: 'ENTRY', ...tag(t), driver_licence: 'OD0520209999999' })).body.code, 'refused', 'another driver');
  assert.ok((await alerts(owner)).some((m) => m.includes('refused truck') && m.includes('driver')));
  assert.ok((await history(pass.body.id)).includes('REFUSED'));
  assert.equal((await weigh(t, 12)).status, 409, 'no weighing before entry');
  await pg.query(`UPDATE freight_passes SET expires_at = now() - interval '1 minute' WHERE id = $1`, [pass.body.id]);
  assert.match((await enter(t)).body.error, /expired/);
  await pg.query(`UPDATE freight_passes SET expires_at = now() + interval '1 hour' WHERE id = $1`, [pass.body.id]);
  assert.equal((await enter(t)).status, 200);
  assert.equal((await enter(t)).body.code, 'wrong_step', 'a pass opens the gate once');
});

test('a pass is used for one trip, by one truck, within the booked tonnes', async () => {
  const trip = await booking({}, 40), t = await truck(), second = await truck();
  assert.equal((await issue(trip, t, 31)).body.code, 'too_many_tonnes', 'more than the truck carries');
  assert.equal((await issue(trip, t, 25, rival)).status, 404);
  assert.equal((await issue(trip, await truck(rival))).status, 404, 'a truck of another company');
  assert.equal((await issue(trip, t)).status, 201);
  assert.equal((await issue(trip, t, 5)).body.code, 'truck_busy');
  assert.equal((await issue(trip, second, 16)).body.code, 'too_many_tonnes');
  assert.equal((await issue(trip, second, 15)).status, 201);
  assert.equal((await call(carrier, 'DELETE', `/api/freight/trucks/${t.id}`)).body.code, 'truck_busy');
  const open = (await call(carrier, 'GET', '/api/freight/control')).body.passes.find((p: any) => p.truck_number === second.number && p.status === 'ISSUED');
  assert.equal((await call(owner, 'POST', `/api/freight/passes/${open.id}/cancel`)).status, 403);
  assert.equal((await call(carrier, 'POST', `/api/freight/passes/${open.id}/cancel`)).status, 204);
  assert.equal((await call(carrier, 'POST', `/api/freight/passes/${open.id}/cancel`)).body.code, 'cannot_cancel');
  assert.equal((await call(carrier, 'POST', `/api/freight/bookings/${trip}/finish`)).body.code, 'trips_open');
  // Passes sent together must not go over the booking either.
  const three = await Promise.all([truck(), truck(), truck()]);
  const together = await Promise.all(three.map((x) => issue(trip, x, 10)));
  assert.deepEqual(together.map((r) => r.status).sort(), [201, 409, 409]);
});

test('machines sign in with their own key and send only their own records', async () => {
  const trip = await booking(), t = await truck();
  await issue(trip, t);
  assert.equal((await send('bbw_wrong', { type: 'GPS', lat: 20, lng: 86, lock_open: false })).status, 401);
  assert.equal((await call(owner, 'POST', '/api/device/events', { type: 'GPS' })).status, 401, 'a login is not a machine');
  assert.equal((await send(gate, { type: 'WEIGHT', ...tag(t), tonnes: 12, sealed: true })).status, 403);
  assert.equal((await position({ key: gate })).status, 403);
  assert.equal((await weigh(t, 12, {}, t.key)).status, 403);
  const theirGate = await made(other, '/api/freight/devices', { name: 'Gate', kind: 'GATE', side: 'PICKUP' });
  assert.equal((await send(theirGate.key, { type: 'ENTRY', ...tag(t), driver_licence: t.driver_licence })).body.code, 'refused', 'another company\'s gate');
  assert.equal((await call(other, 'DELETE', `/api/freight/devices/${theirGate.id}`)).status, 204);
  assert.equal((await send(theirGate.key, { type: 'ATTENDANCE', card: 'X' })).status, 401, 'a removed machine is locked out');
  const control = JSON.stringify((await call(owner, 'GET', '/api/freight/control')).body) + JSON.stringify((await call(carrier, 'GET', '/api/freight/control')).body);
  assert.ok(!control.includes('hash') && !control.includes(gate) && !control.includes(t.key));
});

test('the loaded weight needs a registered crew and a real load', async () => {
  const trip = await booking(), t = await truck();
  await issue(trip, t); await enter(t); await weigh(t, 12);
  assert.equal((await weigh(t, 12.2, { crew_code: 'JCB-1' })).body.code, 'not_loaded');
  assert.equal((await weigh(t, 37)).body.code, 'refused', 'no crew');
  assert.equal((await weigh(t, 37, { crew_code: 'NOBODY' })).body.code, 'refused');
  assert.equal((await weigh(t, 37, { crew_code: 'JCB-1', photo: Buffer.from('not a photo').toString('base64') })).body.code, 'invalid_file');
  assert.equal((await weigh(t, 37, { crew_code: 'jcb-1' })).body.status, 'ON_THE_WAY');
  assert.equal((await weigh(t, 37, { crew_code: 'JCB-1' })).body.code, 'wrong_step', 'a repeated message changes nothing');
});

test('anything that does not match goes on hold and is not paid', async () => {
  const trip = await booking({ total_tonnes: 5000 }, 1000);
  const cases: [string[], () => Promise<string>][] = [
    [['short'], async () => delivered(trip, await truck(), 23)],
    [['gained'], async () => delivered(trip, await truck(), 25.5)],
    [['too_fast'], async () => delivered(trip, await truck(), 24.9, 60)],
    [['no_photo'], async () => delivered(trip, await truck(), 24.9, 200, null)],
    [['empty_weight'], async () => delivered(trip, await truck(carrier, { empty_tonnes: 14 }))],
    [['no_gps'], async () => { const t = await truck(), id = await loaded(trip, t); await travel(id); await weigh(t, 36.9, { photo: PHOTO }, farScale); return id; }],
    [['lock'], async () => { const t = await truck(), id = await loaded(trip, t); await position(t, { lock_open: true }); await position(t); await travel(id); await weigh(t, 36.9, { photo: PHOTO }, farScale); return id; }],
    [['seal'], async () => { const t = await truck(), id = await loaded(trip, t); await position(t); await travel(id); await weigh(t, 36.9, { photo: PHOTO, sealed: false }, farScale); return id; }],
    [['overloaded'], async () => { const t = await truck(), id = await loaded(trip, t, 33); await position(t); await travel(id); await weigh(t, 44.9, { photo: PHOTO }, farScale); return id; }],
  ];
  for (const [expected, run] of cases) {
    const pass = await seen(await run());
    assert.deepEqual([pass.result, codes(pass)], ['HOLD', expected]);
  }
  await payments.run();
  const { rows } = await pg.query('SELECT 1 FROM trip_payments WHERE booking_id = $1', [trip]);
  assert.equal(rows.length, 0);
  assert.equal((await call(carrier, 'POST', `/api/freight/bookings/${trip}/finish`)).body.code, 'trips_open');
  assert.ok((await alerts(carrier)).some((m) => m.startsWith('Payment on hold')));
});

test('a surprise second weighing cannot be skipped', async () => {
  await settings({ reweigh_percent: 100 });
  try {
    const trip = await booking(), t = await truck(), id = await loaded(trip, t);
    assert.equal((await weigh(t, 37)).body.code, 'wrong_step', 'too soon to be a real second weighing');
    await travel(id, 5);
    assert.equal((await weigh(t, 36)).body.second_weighing, false);
    await position(t); await travel(id);
    await weigh(t, 36.9, { photo: PHOTO }, farScale);
    assert.deepEqual(codes(await seen(id)), ['reweigh']);
    assert.deepEqual(codes(await seen(await delivered(trip, await truck()))), ['reweigh_missing']);
  } finally { await settings({ reweigh_percent: 0 }); }
});

test('samples from both ends must match before a trip is approved', async () => {
  const trip = await booking({ trip_rules: { ...rules, check_sample: true } });
  const run = async (moisture: number, ash: number) => {
    const id = await delivered(trip, await truck()), { code } = await seen(id);
    assert.equal((await seen(id)).result, null, 'waits for the samples');
    assert.equal((await send(farLab, { type: 'SAMPLE', pass_code: code, moisture, ash })).status, 200);
    assert.equal((await send(lab, { type: 'SAMPLE', pass_code: code, moisture: 8, ash: 30 })).status, 200);
    assert.equal((await send(lab, { type: 'SAMPLE', pass_code: code, moisture: 1, ash: 1 })).body.code, 'wrong_step', 'a sample cannot be replaced');
    return seen(id);
  };
  assert.equal((await run(9, 31)).result, 'CLEAN');
  assert.deepEqual(codes(await run(14, 41)), ['moisture', 'ash']);
});

test('GPS raises alerts for long stops, diversions and an open lock', async () => {
  const trip = await booking(), t = await truck(), id = await loaded(trip, t);
  // The road goes straight from pickup to delivery.
  await pg.query('DELETE FROM freight_paths WHERE load_id = (SELECT load_id FROM freight_passes WHERE id = $1)', [id]);
  await pg.query('INSERT INTO freight_paths SELECT load_id, $2 FROM freight_passes WHERE id = $1', [id, encode([[20.27, 86.67], [20.95, 86.03]])]);
  await position(t);
  await pg.query(`UPDATE freight_passes SET gps = jsonb_set(gps, '{stopped_since}', to_jsonb(now() - interval '90 minutes')) WHERE id = $1`, [id]);
  await position(t); await position(t);
  await position(t, { lock_open: true }); await position(t, { lock_open: true });
  await position(t, { lat: 20.6, lng: 86.0 }); await position(t, { lat: 20.6, lng: 86.0 });
  assert.deepEqual((await history(id)).filter((a) => ['LONG_STOP', 'LOCK_OPENED', 'OFF_ROAD'].includes(a)), ['LONG_STOP', 'LOCK_OPENED', 'OFF_ROAD'], 'each is told once');
  const gps = (await seen(id, carrier)).gps;
  assert.deepEqual([gps.long_stops, gps.diversions, gps.lock_opened, gps.lat], [1, 1, true, 20.6]);
  assert.ok((await alerts(carrier)).some((m) => m.includes('standing for 90 minutes')));
  const road = [{ lat: 20, lng: 86 }, { lat: 21, lng: 86 }];
  assert.ok(kmFromRoad({ lat: 20.5, lng: 86 }, road) < 0.01);
  assert.ok(Math.abs(kmFromRoad({ lat: 20.5, lng: 86.1 }, road) - 10.4) < 0.3);
  assert.deepEqual(decodePath(encode([[38.5, -120.2], [40.7, -120.95]])), [{ lat: 38.5, lng: -120.2 }, { lat: 40.7, lng: -120.95 }]);
});

test('a manual change needs a reason and the two other sides', async () => {
  const trip = await booking(), id = await delivered(trip, await truck(), 23);
  const ask = (who: string, body: object) => call(who, 'POST', `/api/freight/passes/${id}/corrections`, body);
  const answer = (who: string, change: string, what = 'approve') => call(who, 'POST', `/api${who === admin ? '/admin/freight-corrections' : '/freight/corrections'}/${change}/${what}`);
  assert.equal((await ask(carrier, { action: 'RELEASE', reason: 'x' })).status, 400);
  assert.equal((await ask(rival, { action: 'RELEASE', reason: 'The bag was torn on the way' })).status, 404);
  assert.equal((await ask(carrier, { action: 'RELEASE', delivered_tonnes: 26, reason: 'The bag was torn on the way' })).status, 400);
  const first = await made(carrier, `/api/freight/passes/${id}/corrections`, { action: 'RELEASE', reason: 'The bag was torn on the way' });
  assert.equal((await ask(owner, { action: 'REJECT', reason: 'Coal was sold on the way' })).body.code, 'already_asked');
  assert.equal((await answer(carrier, first.id)).body.code, 'cannot_answer', 'never the one who asked');
  assert.equal((await answer(rival, first.id)).status, 404);
  assert.equal((await answer(owner, first.id, 'decline')).body.status, 'DECLINED');
  assert.equal((await seen(id)).result, 'HOLD');

  const second = await made(carrier, `/api/freight/passes/${id}/corrections`, { action: 'RELEASE', delivered_tonnes: 23.5, reason: 'Scale slip shows 23.5 tonnes' });
  assert.equal((await answer(owner, second.id)).body.status, 'PENDING', 'one approval is not enough');
  assert.equal((await answer(owner, second.id)).body.code, 'cannot_answer', 'one side counts once');
  assert.equal((await seen(id)).result, 'HOLD');
  const waiting = (await call(admin, 'GET', '/api/admin/freight-corrections')).body.find((c: any) => c.id === second.id);
  assert.deepEqual([waiting.approvals, waiting.can_answer, waiting.weighed_tonnes, waiting.delivered_tonnes, waiting.carrier_name], [1, true, 23, 23.5, 'carrier']);
  assert.equal((await answer(admin, second.id)).body.status, 'APPROVED');
  await payments.run();
  const pass = await seen(id), mine = pass.payments.find((p: any) => p.payee_kind === 'TRANSPORTER');
  // 23.5 x 400 = 9,400. Lost 1.5 t less the allowed 0.125 t = 1.375 t x 3,000 = 4,125. TDS 188.
  assert.deepEqual([pass.result, mine.gross, mine.shortage, mine.tds, mine.net], ['RELEASED', 9400, 4125, 188, 5087]);
  assert.equal((await ask(owner, { action: 'REJECT', reason: 'Changed my mind about it' })).body.code, 'wrong_status', 'a paid trip cannot be changed');

  const bad = await delivered(trip, await truck(), 20);
  const reject = await made(owner, `/api/freight/passes/${bad}/corrections`, { action: 'REJECT', reason: 'Coal was sold on the way' });
  await answer(carrier, reject.id); await answer(admin, reject.id);
  await payments.run();
  assert.deepEqual([(await seen(bad)).result, (await seen(bad)).payments], ['REJECTED', []]);
});

test('the log can never be changed or removed', async () => {
  for (const sql of [`UPDATE freight_log SET actor = 'x'`, 'DELETE FROM freight_log', 'TRUNCATE freight_log']) await assert.rejects(pg.exec(sql), /cannot be changed/);
});

test('gang workers are paid directly, shared by who was present', async () => {
  const gang = await made(owner, '/api/freight/crews', { name: 'Gang A', code: 'G-A', kind: 'GANG', rate_per_tonne: 10 });
  const worker = (name: string) => made(owner, `/api/freight/crews/${gang.id}/workers`, { name, card: `CARD-${name}` });
  const [asha, bala, chand] = [await worker('Asha'), await worker('Bala'), await worker('Chand')];
  assert.equal((await send(gate, { type: 'ATTENDANCE', card: 'card-asha' })).status, 200);
  assert.equal((await send(gate, { type: 'ATTENDANCE', card: 'CARD-ASHA' })).status, 200);
  assert.equal((await send(gate, { type: 'ATTENDANCE', card: 'CARD-BALA' })).status, 200);
  assert.equal((await send(gate, { type: 'ATTENDANCE', card: 'CARD-NOBODY' })).body.code, 'refused');
  // Present since early this morning, whatever time the tests run.
  const trip = await booking(), t = await truck(), id = await loaded(trip, t, 25.001, 'G-A');
  await position(t); await travel(id);
  const { rows: [{ day }] } = await pg.query<any>(`SELECT to_char((times->>'ON_THE_WAY')::timestamptz AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day FROM freight_passes WHERE id = $1`, [id]);
  await pg.query(`UPDATE freight_attendance SET day = $1, at = now() - interval '5 hours'`, [day]);
  await weigh(t, 36.9, { photo: PHOTO }, farScale);
  await payments.run();
  const pass = await seen(id);
  assert.deepEqual(pass.payments.filter((p: any) => p.payee_kind === 'WORKER').map((p: any) => [p.payee_name, p.net]), [['Asha', 125.01], ['Bala', 125]]);
  assert.equal((await account(owner, asha.id)).status, 204);
  assert.equal((await account(other, bala.id)).status, 404, 'only the load owner of the worker');
  assert.equal((await account(carrier, chand.id)).status, 404);

  const nobody = await made(owner, '/api/freight/crews', { name: 'Gang B', code: 'G-B', kind: 'GANG', rate_per_tonne: 10 });
  assert.ok(nobody.id);
  const truck2 = await truck(), id2 = await loaded(trip, truck2, 25, 'G-B');
  await position(truck2); await travel(id2); await weigh(truck2, 36.9, { photo: PHOTO }, farScale);
  assert.deepEqual(codes(await seen(id2)), ['no_attendance']);
});

test('confirmed advances are taken off once', async () => {
  const trip = await booking();
  const advance = (body: object) => call(owner, 'POST', `/api/freight/bookings/${trip}/payments`, { paid_on: todayInIndia(), ...body });
  assert.equal((await advance({ amount: 12000 })).body.code, 'reference_missing', 'no cash');
  const given = (await advance({ amount: 12000, reference: 'UTR123456' })).body;
  await advance({ amount: 500, reference: 'UTR123457' });
  assert.equal((await call(carrier, 'POST', `/api/freight/payments/${given.id}/received`)).status, 200);
  const [one, two] = [await delivered(trip, await truck()), await delivered(trip, await truck())];
  await payments.run();
  const lines = [...(await seen(one)).payments, ...(await seen(two)).payments].filter((p: any) => p.payee_kind === 'TRANSPORTER');
  assert.deepEqual(lines.map((p: any) => p.advance).sort((a: number, b: number) => b - a), [9760.8, 2239.2]);
  assert.deepEqual(lines.map((p: any) => p.net).sort((a: number, b: number) => a - b), [0, 7521.6]);
  await call(carrier, 'POST', `/api/freight/bookings/${trip}/finish`);
  assert.equal((await advance({ amount: 1, reference: 'UTR123458' })).body.code, 'paid_automatically');
});

test('a failed transfer is tried again, and an unclear one is never sent twice', async () => {
  const trip = await booking(), driver = await truck();
  assert.equal((await account(carrier, carrier)).body.code, 'already_added', 'from the first test');
  await settings({ pay_days: 0 });
  try {
    bank = 'fails';
    const id = await delivered(trip, driver);
    await payments.run();
    const mine = async () => (await seen(id, carrier)).payments[0];
    assert.equal((await mine()).status, 'FAILED');
    bank = 'ok';
    await payments.run();
    assert.equal((await mine()).status, 'FAILED', 'not tried again with the same account');
    assert.equal((await account(carrier, carrier, { account_number: '999999999999' })).status, 204);
    await payments.run();
    assert.equal((await mine()).status, 'FAILED', 'a second account is not used until it is chosen');
    const next = (await accountsOf(carrier)).find((a) => a.last4 === '9999');
    assert.equal((await call(carrier, 'POST', `/api/freight/accounts/${next.id}/use`)).status, 204);
    await payments.run();
    assert.equal((await mine()).status, 'PAID');
    const ids = sent.filter((p) => p.id.startsWith(id)).map((p) => p.id.slice(-2));
    assert.deepEqual(ids, ['-1', '-2'], 'a new transfer number');

    bank = 'no answer';
    const second = await delivered(trip, await truck());
    await payments.run();
    bank = 'ok';
    await payments.run();
    const line = (await seen(second, carrier)).payments[0];
    assert.deepEqual([line.status, line.reference, sent.filter((p) => p.id.startsWith(second)).length], ['PAID', 'UTR-LATE', 1]);
  } finally { await settings({ pay_days: 3 }); }
});

test('without a payout provider the load owner enters the bank reference', async () => {
  const manual = await startPayments({ db, feeGateway: null, payouts: null });
  const app = createApp({ db, gstLookup: null, payments: manual.client, frontendOrigins: [], trustProxyHops: 1 }).listen(0);
  await new Promise((r) => app.once('listening', r));
  const was = base;
  try {
    const id = await delivered(await booking(), await truck());
    await payments.run();
    const line = (await seen(id)).payments.find((p: any) => p.payee_kind === 'TRANSPORTER');
    const paid = (who: string, reference: string) => call(who, 'POST', `/api/freight/trip-payments/${line.id}/paid`, { reference });
    assert.equal((await paid(owner, 'SBIN12345678')).body.code, 'paid_automatically');
    base = `http://localhost:${(app.address() as AddressInfo).port}`;
    assert.equal((await paid(owner, 'x')).status, 400);
    assert.equal((await paid(other, 'SBIN12345678')).status, 404);
    assert.equal((await paid(carrier, 'SBIN12345678')).status, 403);
    assert.equal((await paid(owner, 'SBIN12345678')).status, 204);
    assert.equal((await paid(owner, 'SBIN12345678')).body.code, 'already_paid');
    assert.equal((await seen(id)).payments.find((p: any) => p.id === line.id).reference, 'SBIN12345678');
  } finally { base = was; app.close(); manual.close(); }
});

test('with truck passes nobody can type a status or a weight', async () => {
  const trip = await booking();
  assert.equal((await call(carrier, 'POST', `/api/freight/bookings/${trip}/status`, { status: 'READY' })).body.code, 'uses_passes');
  assert.equal((await call(carrier, 'POST', `/api/freight/bookings/${trip}/deliver`, { delivered_tonnes: 100 })).body.code, 'uses_passes');
  await loaded(trip, await truck());
  assert.equal((await call(carrier, 'POST', `/api/freight/bookings/${trip}/cancel`)).body.code, 'cannot_cancel');
});

test('a late trip costs the agreed penalty', () => {
  const trip = { loaded: 25, delivered: 24.9, rate: 400, late: true };
  assert.deepEqual(transporterPayment(trip, rules), { gross: 9960, shortage: 0, penalty: 500, tds: 199.2, net: 9260.8 });
  assert.equal(transporterPayment({ ...trip, delivered: 1 }, rules).net, 0, 'never below zero');
  assert.deepEqual(shareEqually(100, 3), [33.34, 33.33, 33.33]);
});

test('only a verified bank account can get payments', async () => {
  const add = (n: string) => account(rival, rival, { account_number: n });
  const find = async (last4: string) => (await accountsOf(rival)).find((a) => a.last4 === last4);
  const act = (who: string, id: string, action: string, body?: object) => call(who, 'POST', `/api/freight/accounts/${id}/${action}`, body);
  const review = async () => (await call(admin, 'GET', '/api/admin/freight-accounts')).body as any[];
  const decide = (id: string, action: string, body?: object) => call(admin, 'POST', `/api/admin/freight-accounts/${id}/${action}`, body);

  assert.equal((await add('111111111100')).status, 204);
  const unknown = await find('1100');
  assert.deepEqual([unknown.status, unknown.is_primary], ['REJECTED', false]);
  assert.match(unknown.note, /no such account/);
  assert.equal((await add('111111111111')).status, 204);
  assert.equal((await add('111111111122')).status, 204);
  const [strange, silent] = [await find('1111'), await find('1122')];
  assert.deepEqual([strange.status, silent.status], ['REVIEW', 'REVIEW']);
  assert.doesNotMatch(JSON.stringify(strange), /Somebody/, 'the owner is not told whose account it is');
  for (const a of [unknown, strange]) assert.equal((await act(rival, a.id, 'use')).body.code, 'not_verified');
  assert.equal((await call(rival, 'GET', '/api/freight/control')).body.paid_to_bank.length, 0);

  assert.equal((await decide(strange.id, 'approve')).body.code, 'proof_missing');
  assert.equal(await proof(carrier, strange.id), 404);
  assert.equal(await proof(rival, strange.id, Buffer.from('hello')), 400);
  assert.equal(await proof(rival, strange.id), 204);
  const waiting = (await review()).find((a) => a.id === strange.id);
  assert.deepEqual([waiting.account_number, waiting.name_at_bank, waiting.proof_name], ['111111111111', 'Somebody Else', 'cheque.pdf'], 'the administrator compares the full number');
  assert.match(await (await fetch(base + (await call(admin, 'GET', `/api/admin/freight-accounts/${strange.id}/proof`)).body.url)).text(), /^%PDF/);
  assert.equal((await call(rival, 'GET', '/api/admin/freight-accounts')).status, 403);
  assert.equal((await decide(strange.id, 'reject', {})).status, 400, 'a reason is needed');
  assert.equal((await decide(strange.id, 'reject', { reason: 'The cheque is in another name.' })).status, 204);
  assert.deepEqual([(await find('1111')).status, (await find('1111')).note], ['REJECTED', 'The cheque is in another name.']);
  assert.equal((await decide(strange.id, 'approve')).body.code, 'already_checked');

  assert.equal(await proof(rival, silent.id), 204);
  assert.equal((await decide(silent.id, 'approve')).status, 204);
  assert.deepEqual([(await find('1122')).status, (await find('1122')).is_primary], ['VERIFIED', true], 'the first verified account is used');
  assert.equal(await proof(rival, silent.id), 409);

  assert.equal((await add('111111111133')).status, 204);
  const second = await find('1133');
  assert.deepEqual([second.status, second.is_primary], ['VERIFIED', false]);
  assert.equal((await act(carrier, second.id, 'use')).status, 404, 'not another company');
  assert.equal((await call(carrier, 'DELETE', `/api/freight/accounts/${second.id}`)).status, 404);
  assert.equal((await call(rival, 'DELETE', `/api/freight/accounts/${silent.id}`)).body.code, 'in_use');
  await Promise.all([act(rival, second.id, 'use'), act(rival, silent.id, 'use'), act(rival, second.id, 'use')]);
  assert.equal((await accountsOf(rival)).filter((a) => a.is_primary).length, 1);
  await act(rival, second.id, 'use');
  assert.equal((await call(rival, 'DELETE', `/api/freight/accounts/${silent.id}`)).status, 204);
  assert.deepEqual((await call(rival, 'GET', '/api/freight/control')).body.paid_to_bank, [rival]);

  assert.equal((await add('111111111144')).status, 204);
  assert.equal((await add('111111111155')).status, 204);
  assert.equal((await add('111111111166')).body.code, 'too_many');
  assert.ok((await alerts(rival)).some((m) => /ending in 1133/.test(m) && /not you/.test(m)));
  assert.equal((await account(owner, owner)).status, 404, 'load owners add accounts only for the people they pay');
});

test('the bank check reads the answers of Cashfree', async () => {
  const lookup = createCashfreeBankLookup({ clientId: 'id', clientSecret: 'secret', production: false });
  const real = globalThis.fetch;
  let sentBody: any, address = '';
  const reply = (status: number, body: object) => { globalThis.fetch = (async (url: any, init: any) => { address = String(url); sentBody = JSON.parse(init.body); return new Response(JSON.stringify(body), { status }); }) as typeof fetch; };
  const ask = () => lookup({ accountNumber: '026291800001191', ifsc: 'YESB0000262', name: 'A&B (Transport), Co.' });
  try {
    reply(200, { account_status: 'VALID', account_status_code: 'ACCOUNT_IS_VALID', name_at_bank: 'A&B TRANSPORT CO', bank_name: 'YES BANK', name_match_result: 'GOOD_PARTIAL_MATCH' });
    assert.deepEqual(await ask(), { result: 'VALID', code: 'ACCOUNT_IS_VALID', nameAtBank: 'A&B TRANSPORT CO', bankName: 'YES BANK', nameMatches: true });
    assert.equal(address, 'https://sandbox.cashfree.com/verification/bank-account/sync');
    assert.deepEqual(sentBody, { bank_account: '026291800001191', ifsc: 'YESB0000262', name: 'A&B Transport Co.' });
    reply(200, { account_status: 'VALID', account_status_code: 'ACCOUNT_IS_VALID', name_at_bank: 'X', name_match_result: 'MODERATE_PARTIAL_MATCH' });
    assert.equal((await ask()).nameMatches, false);
    reply(200, { account_status: 'INVALID', account_status_code: 'INVALID_ACCOUNT_FAIL', name_at_bank: null });
    assert.equal((await ask()).result, 'INVALID');
    reply(200, { account_status: 'INVALID', account_status_code: 'NPCI_UNAVAILABLE', name_at_bank: null });
    assert.equal((await ask()).result, 'UNCLEAR', 'not the fault of the account');
    reply(422, { type: 'validation_error', code: 'fraud_account', message: 'x' });
    assert.equal((await ask()).result, 'INVALID');
    reply(403, { type: 'validation_error', code: 'ip_validation_failed', message: 'x' });
    await assert.rejects(ask, /403/);
  } finally { globalThis.fetch = real; }
});

test('setup is checked, and private between companies', async () => {
  const t = { number: 'OD05ZZ9999', rfid: 'R', driver_name: 'D', driver_licence: 'OD0520200000001', max_load_tonnes: 30, empty_tonnes: 12 };
  for (const bad of [{ number: 'TRUCK1' }, { driver_licence: '12' }, { max_load_tonnes: 0 }, { empty_tonnes: 'x' }, { rfid: ' ' }]) assert.equal((await call(carrier, 'POST', '/api/freight/trucks', { ...t, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await call(owner, 'POST', '/api/freight/trucks', t)).status, 403);
  assert.equal((await call(carrier, 'POST', '/api/freight/trucks', { ...t, number: '22 BH 1234 AA' })).status, 201);
  assert.equal((await call(rival, 'POST', '/api/freight/trucks', { ...t, number: '22BH1234AA', rfid: 'R2' })).body.code, 'already_registered');
  assert.equal((await call(owner, 'POST', '/api/freight/devices', { name: 'x', kind: 'GATE', side: 'DROPOFF' })).status, 400);
  assert.equal((await account(rival, carrier)).status, 404);
  assert.equal((await account(rival, rival, { ifsc: 'BAD' })).status, 400);
  assert.equal((await call(owner, 'POST', '/api/freight', load({ trip_rules: { ...rules, tds_percent: 31 } }))).status, 400);
  const shown = (await accountsOf(carrier)).find((a) => a.is_primary);
  assert.deepEqual([shown.last4, shown.account_number, shown.name_at_bank], ['9999', undefined, undefined], 'the full account number is never sent out');
  assert.equal((await call(other, 'GET', '/api/freight/control')).body.passes.length, 0);
  assert.equal((await call(rival, 'GET', '/api/admin/freight-corrections')).status, 403);
});

test('a driver phone is followed only while the trip is on the way', async () => {
  const phone = (key: string, method: string, path: string, body?: object) => fetch(`${base}/api/driver${path}`, {
    method, headers: { authorization: `Driver ${key}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: r.status === 204 ? null : await r.json() as any }));
  const here = { lat: 20.6123456, lng: 86.35, accuracy_m: 12.4 };
  const trip = await booking({ trip_rules: null }), path = `/api/freight/bookings/${trip}`;
  const board = async (who: string) => (await call(who, 'GET', '/api/freight')).body;
  const ownerSees = async () => (await board(owner)).my_loads.flatMap((l: any) => l.bookings).find((b: any) => b.id === trip).drivers as any[];
  assert.equal((await call(rival, 'POST', `${path}/drivers`, { name: 'Ravi' })).status, 404);
  assert.equal((await call(owner, 'POST', `${path}/drivers`, { name: 'Ravi' })).status, 403);
  assert.equal((await call(carrier, 'POST', `${path}/drivers`, {})).status, 400, 'a name is needed');
  const added = (await call(carrier, 'POST', `${path}/drivers`, { name: 'Ravi' })).body, key = added.key as string;
  assert.equal((await phone('bbw_wrong', 'GET', '/trip')).status, 401);

  const first = (await phone(key, 'GET', '/trip')).body;
  assert.deepEqual([first.status, first.name, first.transporter, 'pickup_address' in first, 'rate_per_tonne' in first], ['WAITING', 'Ravi', 'carrier', false, false]);
  assert.deepEqual((await phone(key, 'POST', '/position', here)).body, { status: 'WAITING' });
  assert.deepEqual((await ownerSees()).map((d) => d.lat), [null], 'nothing is kept before the trip is on the way');

  for (const status of ['READY', 'PICKED_UP', 'ON_THE_WAY']) assert.equal((await call(carrier, 'POST', `${path}/status`, { status })).status, 200);
  assert.equal((await phone(key, 'POST', '/position', { lat: 51, lng: 0 })).status, 400);
  assert.deepEqual((await phone(key, 'POST', '/position', here)).body, { status: 'ON_THE_WAY' });
  const [seenBy] = await ownerSees();
  assert.deepEqual([seenBy.name, seenBy.lat, seenBy.lng, seenBy.accuracy_m, 'key_hash' in seenBy], ['Ravi', 20.6123456, 86.35, 12, false]);
  assert.equal((await board(carrier)).my_trips.find((b: any) => b.id === trip).drivers[0].lat, 20.6123456);
  assert.ok(!JSON.stringify([await board(rival), await board(other)]).includes(added.id), 'other companies see nothing');

  assert.equal((await phone(key, 'DELETE', '/position')).status, 204);
  assert.equal((await ownerSees())[0].lat, null, 'the driver can stop at any time');
  await phone(key, 'POST', '/position', here);
  await pg.query(`UPDATE freight_bookings SET status = 'DELIVERED' WHERE id = $1`, [trip]);
  assert.deepEqual(await ownerSees(), []);
  assert.deepEqual((await pg.query('SELECT lat, lng, seen_at FROM freight_drivers WHERE id = $1', [added.id])).rows, [{ lat: null, lng: null, seen_at: null }], 'erased at delivery');
  assert.deepEqual([(await phone(key, 'POST', '/position', here)).body.status, (await phone(key, 'GET', '/trip')).body.status], ['ENDED', 'ENDED']);
  assert.equal((await call(carrier, 'POST', `${path}/drivers`, { name: 'Ravi' })).status, 409);

  // With truck passes, each truck trip has its own phone.
  const big = await booking(), t = await truck(), pass = await loaded(big, t);
  assert.equal((await call(carrier, 'POST', `/api/freight/bookings/${big}/drivers`, { name: 'Ravi' })).status, 404, 'the trip must be chosen');
  const link = () => call(carrier, 'POST', `/api/freight/bookings/${big}/drivers`, { pass_id: pass });
  const old = (await link()).body, fresh = (await link()).body;
  assert.deepEqual([fresh.truck_number, (await phone(old.key, 'GET', '/trip')).status], [t.number, 401], 'a new link replaces the old one');
  assert.equal((await phone(fresh.key, 'POST', '/position', here)).body.status, 'ON_THE_WAY');
  assert.equal((await seen(pass)).gps, null, 'a phone does not count as the GPS unit of the truck');
  assert.equal((await call(rival, 'DELETE', `/api/freight/drivers/${fresh.id}`)).status, 404);
  assert.equal((await position(t)).status, 200);
  await travel(pass);
  assert.equal((await weigh(t, 36.9, { photo: PHOTO }, farScale)).body.status, 'DELIVERED');
  assert.equal((await phone(fresh.key, 'GET', '/trip')).body.status, 'ENDED');
});
