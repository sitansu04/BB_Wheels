import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import type { Sql } from '../src/db/sql.ts';
import { createTwilioSender, indianMobile } from '../src/services/alert.service.ts';
import { createApp } from '../src/app.ts';
import { addDays, todayInIndia } from '../src/utils/input.ts';
import { createPhotonSearch } from '../src/wheels/services/place-search.service.ts';
import { createValhallaRouter, joinPaths, type TruckRouter } from '../src/wheels/services/truck-route.service.ts';
import { applySchemaAgain, createDatabase, TestDb, makeGstin } from './helpers.ts';

let pg: Sql;
let server: ReturnType<ReturnType<typeof createApp>['listen']>;
let base = '';
let truckRouter: TruckRouter = async () => ({ km: 123.2, minutes: 197, path: 'abc' });
let shipper = '', a = '', b = '', unapproved = '', admin = '';

async function company(name: string, role: string, verified = true, capacity: number | null = 9e6) {
  const { rows } = await pg.query<{ id: string }>('INSERT INTO accounts (email) VALUES ($1) RETURNING id', [`${name}@example.test`]);
  await pg.query(`UPDATE profiles SET company_name=$2, role=$3, verified=$4, max_capacity_tonnes=$5, phone='98' WHERE id=$1`, [rows[0]!.id, name, role, verified, capacity]);
  return rows[0]!.id;
}
let calls = 0;
async function call(token: string, method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method, // A new made-up address every 100 calls keeps the tests under the rate limit.
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${Math.floor(calls++ / 100)}` }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (res.status === 204 ? null : await res.json()) as any };
}
const load = (extra = {}) => ({
  material: 'Coal', pickup: 'Port', dropoff: 'Plant', total_tonnes: 900000, rate_per_tonne: 400,
  pickup_address: 'Gate 2', pickup_lat: 20.27, pickup_lng: 86.67, dropoff_address: 'Plot 7, Gate 4', dropoff_lat: 20.95, dropoff_lng: 86.03, ready_date: addDays(todayInIndia(), 1), ...extra,
});
const post = async (extra = {}) => (await call(shipper, 'POST', '/api/freight', load(extra))).body.id as string;
const book = (who: string, id: string, tonnes: unknown, version = 1) => call(who, 'POST', `/api/freight/${id}/book`, { tonnes, version });
const offer = (who: string, id: string, tonnes: number, rate_per_tonne: number, version = 1) => call(who, 'POST', `/api/freight/${id}/offers`, { tonnes, rate_per_tonne, version });
const upload = async (who: string, trip: string, kind: string, body = Buffer.from('%PDF-1.7 test')) => (await fetch(`${base}/api/freight/bookings/${trip}/documents/${kind}?name=a.pdf`, { method: 'PUT', headers: { authorization: `Bearer ${who}` }, body })).status;
const deliver = async (who: string, trip: string, delivered_tonnes: number) => {
  for (const status of ['READY', 'PICKED_UP', 'ON_THE_WAY']) await call(who, 'POST', `/api/freight/bookings/${trip}/status`, { status });
  assert.equal(await upload(who, trip, 'receipt'), 204);
  assert.equal((await call(who, 'POST', `/api/freight/bookings/${trip}/deliver`, { delivered_tonnes })).status, 200);
};
const mineOf = async (who: string, trip: string) => {
  const board = (await call(who, 'GET', '/api/freight')).body;
  return [...board.my_trips, ...board.my_loads.flatMap((l: any) => l.bookings)].find((t: any) => t.id === trip);
};
const alerts = async (who: string) => (await call(who, 'GET', '/api/notifications')).body.map((n: any) => n.message) as string[];
const texts: [string, string][] = [];
const switches = async (allow_edit: boolean, allow_offers: boolean) => assert.equal((await call(admin, 'PUT', '/api/admin/freight-settings', { allow_edit, allow_offers, release_days: 1, fee_per_tonne: 20 })).status, 200);

before(async () => {
  pg = await createDatabase();
  const db = new TestDb(pg);
  server = createApp({ db, gstLookup: null, truckRouter: (from, to) => truckRouter(from, to), placeSearch: async (q, kind, near) => { if (q === 'down') throw new Error('x'); return [{ title: q, detail: kind, town: JSON.stringify(near), address: '', lat: 1, lng: 2 }]; }, sendText: async (phone, message) => { texts.push([phone, message]); }, frontendOrigins: [], trustProxyHops: 1 }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  shipper = await company('shipper', 'industry');
  a = await company('carrier-a', 'vendor');
  b = await company('carrier-b', 'vendor');
  admin = await company('admin', 'admin');
  unapproved = await company('new', 'vendor', false);
});
after(async () => { server.close(); await pg.close(); });

test('several carriers share one load until it is full', async () => {
  const id = await post();
  assert.equal((await book(a, id, 300000)).status, 201);
  const seen = (await call(b, 'GET', '/api/freight')).body.open.find((l: any) => l.id === id);
  assert.equal(seen.total_tonnes - seen.booked_tonnes, 600000);
  assert.equal(seen.bookings, undefined, 'other carriers stay private');
  const trip = (await call(a, 'GET', '/api/freight')).body.my_trips.find((t: any) => t.load_id === id);
  assert.deepEqual([trip.dropoff_address, trip.dropoff_lat, trip.dropoff_lng, trip.pickup_address], ['Plot 7, Gate 4', 20.95, 86.03, 'Gate 2']);
  assert.equal((await book(b, id, 600001)).body.code, 'not_enough_left');
  assert.equal((await book(b, id, 600000)).status, 201);
  assert.equal((await call(a, 'GET', '/api/freight')).body.open.some((l: any) => l.id === id), false);
  const mine = (await call(shipper, 'GET', '/api/freight')).body.my_loads.find((l: any) => l.id === id);
  assert.deepEqual(mine.bookings.map((x: any) => [x.carrier_name, x.tonnes]), [['carrier-b', 600000], ['carrier-a', 300000]]);
});

test('bookings sent together never exceed the load', async () => {
  const id = await post({ total_tonnes: 100 });
  const results = await Promise.all([a, b, a, b, a].map((who) => book(who, id, 40)));
  assert.equal(results.filter((r) => r.status === 201).length, 2);
  assert.equal(results.filter((r) => r.status === 409).length, 3);
});

test('who can post and book', async () => {
  const id = await post();
  assert.equal((await book(shipper, id, 1)).body.code, 'forbidden', 'load owners cannot book');
  assert.equal((await call(a, 'POST', '/api/freight', load())).body.code, 'forbidden', 'transporters cannot post');
  assert.deepEqual((await call(shipper, 'GET', '/api/freight')).body.open, []);
  assert.equal((await book(unapproved, id, 1)).body.code, 'not_approved');
  const newOwner = await company('new-owner', 'industry', false);
  assert.equal((await call(newOwner, 'POST', '/api/freight', load())).body.code, 'not_approved');
  assert.equal((await book(a, crypto.randomUUID(), 1)).status, 404);
});

test('a transporter cannot book more than its free capacity', async () => {
  const c = await company('carrier-c', 'vendor', true, null);
  const [one, two] = [await post(), await post()];
  assert.equal((await book(c, one, 10)).body.code, 'capacity_missing');
  assert.equal((await call(c, 'PUT', '/api/freight/capacity', { tonnes: 0 })).status, 400);
  assert.equal((await call(shipper, 'PUT', '/api/freight/capacity', { tonnes: 5 })).status, 403);
  assert.equal((await call(c, 'PUT', '/api/freight/capacity', { tonnes: 100 })).status, 204);
  assert.equal((await book(c, one, 101)).body.code, 'over_capacity');
  // Two loads at the same moment, each fine alone but too much together.
  const both = await Promise.all([book(c, one, 60), book(c, two, 60)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.deepEqual((await call(c, 'GET', '/api/freight')).body.capacity, { max: 100, in_use: 60 });
  const trip = both.find((r) => r.status === 201)!.body.id;
  await deliver(c, trip, 60);
  assert.equal((await book(c, two, 100)).status, 201, 'delivery frees the capacity');
});

test('a booking can be cancelled until 2 days before the load is ready', async () => {
  const d = await company('carrier-d', 'vendor', true, 100);
  const cancel = (who: string, id: string) => call(who, 'POST', `/api/freight/bookings/${id}/cancel`);
  const early = await post({ total_tonnes: 100, ready_date: addDays(todayInIndia(), 2) });
  const late = await post({ ready_date: addDays(todayInIndia(), 1) });

  const trip = (await book(d, early, 100)).body.id;
  assert.equal((await cancel(a, trip)).body.code, 'cannot_cancel', 'someone else');
  const twice = await Promise.all([cancel(d, trip), cancel(d, trip)]);
  assert.deepEqual(twice.map((r) => r.status).sort(), [200, 409], 'tonnes go back only once');
  const board = (await call(d, 'GET', '/api/freight')).body;
  assert.deepEqual(board.capacity, { max: 100, in_use: 0 });
  const reopened = board.open.find((l: any) => l.id === early);
  assert.equal(reopened.booked_tonnes, 0);
  assert.equal(reopened.cancel_until, todayInIndia());

  const readyTrip = (await book(d, early, 5)).body.id;
  await call(d, 'POST', `/api/freight/bookings/${readyTrip}/status`, { status: 'READY' });
  assert.equal((await cancel(d, readyTrip)).body.status, 'CANCELLED', 'ready but not picked up');

  const lateTrip = (await book(d, late, 10)).body.id;
  const age = (id: string, minutes: number) => pg.query("UPDATE freight_bookings SET created_at = now() - $2 * interval '1 minute' WHERE id = $1", [id, minutes]);
  const undoSeconds = async (id: string) => (await call(d, 'GET', '/api/freight')).body.my_trips.find((t: any) => t.id === id).undo_seconds;
  await age(lateTrip, 5.1);
  assert.equal(await undoSeconds(lateTrip), 0);
  assert.equal((await cancel(d, lateTrip)).body.code, 'cannot_cancel', 'too close to the ready date');
  await age(lateTrip, 4.5);
  const remaining = await undoSeconds(lateTrip);
  assert.ok(remaining > 20 && remaining <= 30);
  assert.equal((await cancel(a, lateTrip)).body.code, 'cannot_cancel', 'someone else');
  assert.equal((await cancel(d, lateTrip)).status, 200, 'booked by mistake, still within 5 minutes');
  const notMistake = (await book(d, late, 10)).body.id;
  await call(d, 'POST', `/api/freight/bookings/${notMistake}/status`, { status: 'READY' });
  assert.equal(await undoSeconds(notMistake), 0);
  assert.equal((await cancel(d, notMistake)).body.code, 'cannot_cancel', 'marked ready, so not a mistake');
  const moving = (await book(d, early, 10)).body.id;
  for (const status of ['READY', 'PICKED_UP']) await call(d, 'POST', `/api/freight/bookings/${moving}/status`, { status });
  assert.equal((await cancel(d, moving)).body.code, 'cannot_cancel', 'already picked up');
});

test('a load can be edited or removed only until its first booking', async () => {
  const early = { ready_date: addDays(todayInIndia(), 5) };
  const edit = (who: string, id: string, extra = {}) => call(who, 'PUT', `/api/freight/${id}`, load({ ...early, ...extra }));
  const remove = (who: string, id: string) => call(who, 'DELETE', `/api/freight/${id}`);
  const id = await post(early);
  const other = await company('edit-other', 'industry');
  assert.equal((await edit(other, id)).status, 404);
  assert.equal((await edit(a, id)).status, 403);
  assert.equal((await edit(shipper, id, { total_tonnes: 0 })).status, 400);
  const changed = await edit(shipper, id, { rate_per_tonne: 300, pickup_lat: 21 });
  assert.deepEqual([changed.status, changed.body.rate_per_tonne, changed.body.pickup_lat, changed.body.road_km], [200, 300, 21, null]);

  // Someone still looking at the old price is not booked at the new one.
  assert.equal((await book(a, id, 10)).body.code, 'load_changed');
  const trip = await book(a, id, 10, 2);
  assert.equal(trip.body.rate_per_tonne, 300);
  assert.equal((await edit(shipper, id)).body.code, 'already_booked');
  assert.equal((await call(a, 'POST', `/api/freight/bookings/${trip.body.id}/cancel`)).status, 200);
  assert.equal((await remove(shipper, id)).body.code, 'already_booked', 'a cancelled booking still counts');

  const race = await post(early);
  const [booked, edited] = await Promise.all([book(a, race, 10), edit(shipper, race, { rate_per_tonne: 1 })]);
  assert.deepEqual([booked.status, edited.status].filter((s) => s === 409).length, 1, 'only one of the two wins');

  const gone = await post(early);
  assert.equal((await remove(other, gone)).status, 404);
  assert.equal((await remove(shipper, gone)).status, 204);
  assert.equal((await book(a, gone, 1)).status, 404);

  const kept = await post(early);
  await switches(false, false);
  assert.equal((await edit(shipper, kept)).body.code, 'edit_off');
  assert.equal((await remove(shipper, kept)).body.code, 'edit_off');
  assert.equal((await call(shipper, 'GET', '/api/freight')).body.settings.allow_edit, false);
  await switches(true, false);
  assert.equal((await edit(shipper, kept)).status, 200);
});

test('a route worked out for the old places is not saved after an edit', async () => {
  let finish = () => {};
  truckRouter = () => new Promise((r) => { finish = () => r({ km: 1, minutes: 1, path: 'old' }); });
  const id = await post();
  await new Promise((r) => setTimeout(r, 20));
  truckRouter = async () => ({ km: 77, minutes: 70, path: 'new' });
  await call(shipper, 'PUT', `/api/freight/${id}`, load({ pickup_lat: 22 }));
  finish();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual((await call(shipper, 'GET', `/api/freight/${id}/route`)).body, { km: 77, minutes: 70, path: 'new' });
  truckRouter = async () => ({ km: 123.2, minutes: 197, path: 'abc' });
});

test('price offers work only when an administrator switches them on', async () => {
  const id = await post({ total_tonnes: 100 });
  const answer = (who: string, offerId: string, action: string) => call(who, 'POST', `/api/freight/offers/${offerId}/${action}`);
  assert.equal((await call(shipper, 'PUT', '/api/admin/freight-settings', { allow_edit: true, allow_offers: true, release_days: 1, fee_per_tonne: 20 })).status, 403);
  assert.equal((await offer(a, id, 40, 450)).body.code, 'offers_off');
  await switches(true, true);
  assert.equal((await offer(shipper, id, 40, 450)).status, 403);
  assert.equal((await offer(unapproved, id, 40, 450)).body.code, 'not_approved');
  assert.equal((await offer(a, id, 101, 450)).body.code, 'not_enough_left');

  const first = (await offer(a, id, 40, 450)).body.id;
  assert.equal((await offer(a, id, 40, 460)).body.code, 'offer_exists');
  const second = (await offer(b, id, 60, 380)).body.id;
  const board = (await call(shipper, 'GET', '/api/freight')).body;
  assert.equal(board.my_loads.find((l: any) => l.id === id).booked_tonnes, 0, 'an offer books nothing');
  assert.deepEqual(board.offers.map((o: any) => [o.carrier_name, o.tonnes, o.rate_per_tonne]), [['carrier-b', 60, 380], ['carrier-a', 40, 450]]);
  assert.deepEqual((await call(a, 'GET', '/api/freight')).body.offers.map((o: any) => o.id), [first], 'other offers stay private');

  assert.equal((await answer(await company('offer-other', 'industry'), first, 'accept')).body.code, 'offer_closed');
  assert.equal((await answer(a, first, 'accept')).status, 403);
  const twice = await Promise.all([answer(shipper, first, 'accept'), answer(shipper, first, 'accept')]);
  assert.deepEqual(twice.map((r) => r.status).sort(), [201, 409]);
  assert.equal(twice.find((r) => r.status === 201)!.body.rate_per_tonne, 450, 'booked at the offered price');
  assert.equal((await call(shipper, 'GET', '/api/freight')).body.my_loads.find((l: any) => l.id === id).booked_tonnes, 40);

  assert.equal((await answer(shipper, second, 'decline')).body.status, 'DECLINED');
  const third = (await offer(b, id, 10, 390)).body.id;
  assert.equal((await answer(b, third, 'withdraw')).body.status, 'WITHDRAWN');
  assert.equal((await answer(shipper, third, 'accept')).body.code, 'offer_closed');

  // Filling the load closes what is still waiting.
  const fourth = (await offer(b, id, 10, 390)).body.id;
  assert.equal((await book(a, id, 60)).status, 201);
  const status = async (offerId: string) => (await call(b, 'GET', '/api/freight')).body.offers.find((o: any) => o.id === offerId).status;
  assert.equal(await status(fourth), 'CLOSED');

  // So does editing the load, or switching offers off.
  const next = await post();
  const fifth = (await offer(b, next, 10, 390)).body.id;
  await call(shipper, 'PUT', `/api/freight/${next}`, load({ rate_per_tonne: 200 }));
  assert.equal(await status(fifth), 'CLOSED');
  const sixth = (await offer(b, next, 10, 390, 2)).body.id;
  await switches(true, false);
  assert.deepEqual((await call(b, 'GET', '/api/freight')).body.offers, []);
  assert.equal((await answer(shipper, sixth, 'accept')).body.code, 'offers_off');
  await switches(true, true);
  assert.equal(await status(sixth), 'CLOSED');
  await switches(true, false);
});

test('road distance is worked out once and stored', async () => {
  let calls = 0;
  truckRouter = async () => { calls++; throw new Error('routing is down'); };
  const id = await post();
  const route = async (who: string) => (await call(who, 'GET', `/api/freight/${id}/route`));
  assert.deepEqual((await route(a)).body, { km: null, minutes: null, path: null }, 'an outage does not break the page');
  truckRouter = async () => { calls++; return { km: 123.2, minutes: 197, path: 'abc' }; };
  assert.deepEqual((await route(a)).body, { km: 123, minutes: 197, path: null }, 'no road line before booking');
  const after = calls;
  assert.equal((await route(shipper)).body.path, 'abc');
  assert.equal(calls, after, 'stored, not asked again');
  assert.equal((await call(a, 'GET', '/api/freight')).body.open.find((l: any) => l.id === id).road_km, 123);
  const other = await company('other-owner', 'industry');
  assert.equal((await route(other)).status, 404);
});

test('exact places are hidden until a transporter books', async () => {
  truckRouter = async () => ({ km: 123.2, minutes: 197, path: 'abc' });
  const id = await post({ ready_date: addDays(todayInIndia(), 5), pickup_lat: 20.2653, pickup_lng: 86.672, dropoff_lat: 20.963, dropoff_lng: 86.027 });
  const secrets = /Gate 2|Plot 7|20\.2653|86\.672|20\.963|86\.027|"abc"/;
  const everything = async (who: string) => JSON.stringify([
    (await call(who, 'GET', '/api/freight')).body.open.filter((l: any) => l.id === id),
    (await call(who, 'GET', '/api/freight')).body.my_trips.filter((t: any) => t.load_id === id),
    (await call(who, 'GET', `/api/freight/${id}/route`)).body,
  ]);
  const open = (await call(a, 'GET', '/api/freight')).body.open.find((l: any) => l.id === id);
  assert.deepEqual([open.pickup, open.pickup_address, open.pickup_lat, open.dropoff_lng], ['Port', null, 20.3, 86]);
  assert.doesNotMatch(await everything(a), secrets);

  const trip = (await book(a, id, 10)).body.id;
  const mine = (await call(a, 'GET', '/api/freight')).body.my_trips.find((t: any) => t.id === trip);
  assert.deepEqual([mine.dropoff_address, mine.dropoff_lat], ['Plot 7, Gate 4', 20.963]);
  assert.equal((await call(a, 'GET', `/api/freight/${id}/route`)).body.path, 'abc');
  assert.doesNotMatch(await everything(b), secrets, 'someone else booking does not reveal it to others');

  assert.equal((await call(a, 'POST', `/api/freight/bookings/${trip}/cancel`)).status, 200);
  assert.doesNotMatch(await everything(a), secrets, 'hidden again after cancelling');
});

test('road distance from the transporter to pickups', async () => {
  const [one, two] = [await post(), await post({ pickup_lat: 10 })];
  truckRouter = async (_from, to) => { if (to.lat === 10) throw new Error('down'); return { km: 55.5, minutes: 60, path: '' }; };
  const ask = (who: string, body: object) => call(who, 'POST', '/api/freight/road-distances', { lat: 20.4, lng: 85.8, load_ids: [one, two], ...body });
  assert.deepEqual((await ask(a, {})).body, { [one]: 60, [two]: null });
  assert.equal((await ask(shipper, {})).status, 403);
  assert.equal((await ask(a, { lat: 100 })).status, 400);
  assert.equal((await ask(a, { load_ids: [] })).status, 400);
});

test('the routing service is asked for a truck route', async (t) => {
  let sent: any;
  let reply = { status: 200, body: { trip: { summary: { length: 123.215, time: 11835.8 }, legs: [{ shape: 'xyz' }] } } as object };
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    sent = JSON.parse(String(init.body));
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
  const router = createValhallaRouter('http://routes.test/');
  assert.deepEqual(await router({ lat: 1, lng: 2 }, { lat: 3, lng: 4 }), { km: 123.2, minutes: 197, path: 'xyz' });
  assert.equal(sent.costing, 'truck');
  assert.deepEqual(sent.locations, [{ lat: 1, lon: 2 }, { lat: 3, lon: 4 }]);
  reply = { status: 400, body: { error_code: 442 } };
  assert.equal(await router({ lat: 1, lng: 2 }, { lat: 3, lng: 4 }), null);
  reply = { status: 503, body: {} };
  await assert.rejects(router({ lat: 1, lng: 2 }, { lat: 3, lng: 4 }), /503/);
});

test('a trip too long for the routing service is measured in two parts', async (t) => {
  const asked: { lat: number; lon: number }[][] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { locations } = JSON.parse(String(init.body));
    asked.push(locations);
    return Response.json({ trip: { summary: { length: 1000, time: 60000 }, legs: [{ shape: '_p~iF~ps|U_ulLnnqC' }] } });
  });
  const router = createValhallaRouter('http://routes.test');
  const bangalore = { lat: 13.012, lng: 77.678 }, kolkata = { lat: 22.58, lng: 88.41 };
  const route = await router(bangalore, kolkata);
  assert.deepEqual([route?.km, route?.minutes, asked.length], [2000, 2000, 4]);
  assert.ok(asked.every(([a, b]) => a!.lat !== bangalore.lat || b!.lat !== kolkata.lat));
  asked.length = 0;
  await router(bangalore, { lat: 17.7, lng: 83.2 });
  assert.equal(asked.length, 1, 'shorter trips are still asked for directly');
  assert.equal(await router(bangalore, { lat: 51.5, lng: -0.1 }), null, 'too far even in two parts');
});

test('places are suggested to signed-in companies', async () => {
  const find = (who: string, query: string) => call(who, 'GET', `/api/freight/places?${query}`);
  const [place] = (await find(shipper, 'q=paradip&kind=address&lat=20.2&lng=86.6')).body;
  assert.deepEqual([place.title, place.detail, place.town], ['paradip', 'address', '{"lat":20.2,"lng":86.6}']);
  assert.equal((await find(a, 'q=pune&kind=town')).body[0].town, 'null');
  assert.equal((await find(shipper, 'q=pu&kind=town')).status, 400);
  assert.equal((await find(shipper, 'q=down&kind=town')).body.code, 'search_down');
  assert.equal((await find('nobody', 'q=pune&kind=town')).status, 401);
});

test('Photon results become places in India', async (t) => {
  const seen: URL[] = [];
  const feature = (properties: object) => ({ geometry: { coordinates: [77.67, 13.01] }, properties: { countrycode: 'IN', state: 'Karnataka', ...properties } });
  const nagar = feature({ name: 'Ramamurthy Nagar', district: 'Horamavu', city: 'Bengaluru', county: 'Bangalore East', postcode: '560016' });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    seen.push(new URL(url));
    return Response.json({ features: [nagar, nagar, feature({ name: 'Elsewhere', countrycode: 'BD' }), feature({ housenumber: '4', street: 'MG Road', city: 'Bengaluru' }), feature({})] });
  });
  const search = createPhotonSearch('https://photon.test/');
  assert.deepEqual(await search('rama', 'address', { lat: 13, lng: 77 }), [
    { lat: 13.01, lng: 77.67, title: 'Ramamurthy Nagar', town: 'Bengaluru, Karnataka', detail: 'Horamavu, Bengaluru, Karnataka, 560016', address: 'Ramamurthy Nagar, Horamavu, Bengaluru, 560016' },
    { lat: 13.01, lng: 77.67, title: '4 MG Road', town: 'Bengaluru, Karnataka', detail: '4 MG Road, Bengaluru, Karnataka', address: '4 MG Road, Bengaluru' },
  ]);
  assert.deepEqual([seen[0]!.searchParams.get('countrycode'), seen[0]!.searchParams.get('lat'), seen[0]!.searchParams.getAll('layer')], ['IN', '13', []]);
  const [west, south, east, north] = seen[0]!.searchParams.get('bbox')!.split(',').map(Number) as [number, number, number, number];
  assert.ok(west > 76.5 && west < 77 && east > 77 && east < 77.5 && south === 12.6 && north === 13.4, 'only places around the chosen town');
  assert.equal((await search('rama', 'town', null))[0]!.town, 'Ramamurthy Nagar, Karnataka');
  assert.equal(seen[1]!.searchParams.get('bbox'), '68,6,97.5,37.5');
  assert.deepEqual(seen[1]!.searchParams.getAll('layer'), ['city', 'district', 'locality']);
});

test('two road lines join into one', () => {
  // The example from the polyline format's documentation, cut after its second point.
  assert.equal(joinPaths('_p~iF~ps|U_ulLnnqC', '_flwFn`faV_mqNvxq`@').startsWith('_p~iF~ps|U_ulLnnqC'), true);
  assert.equal(joinPaths('_p~iF~ps|U', '_p~iF~ps|U_ulLnnqC'), '_p~iF~ps|U??_ulLnnqC');
});

test('registration saves capacity for transporters only', async () => {
  for (const [role, email, pan, expected] of [['vendor', 'v@example.test', 'AAACE9001F', '250.00'], ['industry', 'i@example.test', 'AAACE9002F', null]] as const) {
    const form = {
      role, email, pan, gstin: makeGstin(pan), company_name: role, full_name: 'Test', password: 'secret123', phone: '98',
      state: 'West Bengal', city: 'Kolkata', business_category: 'Logistics', max_capacity_tonnes: '250',
    };
    assert.equal((await call('', 'POST', '/api/register', form)).status, 201);
    const { rows } = await pg.query<any>('SELECT max_capacity_tonnes, verified FROM profiles WHERE email = $1', [email]);
    assert.deepEqual(rows[0], { max_capacity_tonnes: expected && Number(expected), verified: false });
  }
});

test('a transporter who signs in by mobile OTP fills in details once', async () => {
  assert.equal((await call('', 'POST', '/api/login/code', { phone: '98765 00001' })).status, 204);
  const code = texts.findLast(([to]) => to === '+919876500001')![1].slice(0, 6);
  const login = await call('', 'POST', '/api/login/phone', { phone: '9876500001', code });
  assert.equal(login.status, 200);
  const me = login.body.token as string;
  const details = (extra = {}) => ({ full_name: 'Driver One', company_name: 'OTP Movers', pan: 'AAACE9003F', gstin: makeGstin('AAACE9003F'), state: 'West Bengal', city: 'Kolkata', max_capacity_tonnes: '500', ...extra });
  const save = (who: string, extra = {}) => call(who, 'PUT', '/api/kyc/first-details', details(extra));
  const profile = (await call(me, 'GET', '/api/me')).body;
  assert.deepEqual([profile.role, profile.needs_details, profile.verified], ['vendor', true, false]);
  assert.equal((await save(me, { gstin: '19AAACE9003F1Z0' })).status, 400);
  assert.equal((await save(me, { max_capacity_tonnes: '' })).status, 400);
  assert.equal((await save(me, { phone: '+910000000000', verified: true, role: 'admin' })).status, 204);
  const saved = await pg.query<any>('SELECT role, verified, phone, business_category, max_capacity_tonnes FROM profiles WHERE phone = $1', ['+919876500001']);
  assert.deepEqual(saved.rows[0], { role: 'vendor', verified: false, phone: '+919876500001', business_category: 'Logistics', max_capacity_tonnes: 500 });
  assert.equal((await call(me, 'GET', '/api/me')).body.needs_details, false);
  assert.equal((await save(me)).body.code, 'already_saved');
  assert.equal((await book(me, await post(), 1)).body.code, 'not_approved', 'an OTP does not replace business verification');
  assert.equal((await save(shipper)).status, 403);
});

test('delivery needs a receipt and weight, and the load owner confirms it', async () => {
  const trip = (await book(a, await post(), 100)).body.id;
  const at = (path: string) => `/api/freight/bookings/${trip}/${path}`;
  assert.equal(await upload(a, trip, 'receipt'), 409, 'not on the way yet');
  for (const status of ['READY', 'PICKED_UP', 'ON_THE_WAY']) await call(a, 'POST', at('status'), { status });
  assert.equal((await call(a, 'POST', at('deliver'), { delivered_tonnes: 90 })).body.code, 'receipt_missing');
  assert.equal(await upload(a, trip, 'receipt', Buffer.from('<script>')), 400);
  assert.equal(await upload(shipper, trip, 'receipt'), 403);
  assert.equal(await upload(b, trip, 'receipt'), 404);
  assert.equal(await upload(a, trip, 'receipt'), 204);
  assert.equal((await call(a, 'POST', at('deliver'), { delivered_tonnes: 101 })).status, 400);
  assert.equal((await call(b, 'POST', at('deliver'), { delivered_tonnes: 90 })).status, 404);
  assert.equal((await call(a, 'POST', at('deliver'), { delivered_tonnes: 90 })).status, 200);
  const seen = await mineOf(shipper, trip);
  assert.deepEqual([seen.delivered_tonnes, seen.amount_due, seen.documents[0].kind, seen.documents[0].mine], [90, 36000, 'receipt', false]);
  assert.match(await (await fetch(base + (await call(shipper, 'GET', at('documents/receipt'))).body.url)).text(), /^%PDF/);
  assert.equal((await call(b, 'GET', at('documents/receipt'))).status, 404);

  assert.equal((await call(shipper, 'POST', at('problem'), { problem: 'Weight slip says 85' })).status, 200);
  assert.equal((await mineOf(a, trip)).problem, 'Weight slip says 85');
  assert.equal((await call(a, 'POST', at('deliver'), { delivered_tonnes: 85 })).status, 200, 'corrected');
  assert.equal((await call(shipper, 'POST', at('confirm'), { delivered_tonnes: 90 })).body.code, 'stale_delivery', 'agreed to an old weight');
  assert.equal((await call(a, 'POST', at('confirm'), { delivered_tonnes: 85 })).status, 403);
  assert.equal((await call(shipper, 'POST', at('confirm'), { delivered_tonnes: 85 })).status, 200);
  assert.equal((await call(a, 'POST', at('deliver'), { delivered_tonnes: 100 })).status, 409, 'closed after confirming');
  assert.equal(await upload(a, trip, 'receipt'), 409);
  assert.equal((await call(shipper, 'POST', at('problem'), { problem: 'Late' })).status, 409);
});

test('trip documents can be added by both sides but replaced only by whoever added them', async () => {
  const trip = (await book(a, await post(), 10)).body.id;
  assert.equal(await upload(shipper, trip, 'eway_bill'), 204);
  assert.equal(await upload(a, trip, 'eway_bill'), 409);
  assert.equal(await upload(shipper, trip, 'eway_bill'), 204);
  assert.equal(await upload(a, trip, 'lorry_receipt'), 204);
  assert.equal(await upload(a, trip, 'passport'), 400);
  assert.equal((await mineOf(a, trip)).documents.length, 2);
});

test('payments are recorded by the owner and never pass the balance', async () => {
  const trip = (await book(a, await post(), 10)).body.id; // 10 t at 400 = 4000
  const pay = (who: string, amount: number, extra = {}) => call(who, 'POST', `/api/freight/bookings/${trip}/payments`, { amount, paid_on: todayInIndia(), reference: 'UTR1', ...extra });
  assert.equal((await pay(a, 100)).status, 403);
  assert.equal((await pay(await company('pay-other', 'industry'), 100)).status, 404);
  assert.equal((await pay(shipper, 100, { paid_on: addDays(todayInIndia(), 1) })).status, 400);
  const both = await Promise.all([pay(shipper, 2500), pay(shipper, 2500)]);
  assert.deepEqual(both.map((x) => x.status).sort(), [201, 409], 'two at once cannot pass the total');
  const advance = both.find((x) => x.status === 201)!.body;
  assert.equal(advance.kind, 'ADVANCE');
  assert.equal((await call(b, 'POST', `/api/freight/payments/${advance.id}/received`)).status, 409);
  assert.equal((await call(a, 'POST', `/api/freight/payments/${advance.id}/received`)).status, 200);
  assert.equal((await call(shipper, 'DELETE', `/api/freight/payments/${advance.id}`)).status, 409, 'already received');
  await deliver(a, trip, 9);
  const second = (await pay(shipper, 1000)).body;
  assert.equal(second.kind, 'BALANCE');
  assert.deepEqual(await mineOf(a, trip).then((t) => [t.amount_due, t.paid, t.balance]), [3600, 3500, 100]);
  assert.equal((await call(shipper, 'DELETE', `/api/freight/payments/${second.id}`)).status, 204);
  assert.equal((await mineOf(shipper, trip)).balance, 1100);
});

test('a booking that is not picked up can be released after the set days', async () => {
  const id = await post({ total_tonnes: 100 });
  const trip = (await book(a, id, 60)).body.id;
  const release = (who: string) => call(who, 'POST', `/api/freight/bookings/${trip}/release`);
  const setDate = (days: number) => pg.query('UPDATE freight_bookings SET ready_date = $2 WHERE id = $1', [trip, addDays(todayInIndia(), days)]);
  await setDate(0);
  assert.equal((await release(shipper)).body.code, 'cannot_release');
  await setDate(-1);
  assert.equal((await mineOf(shipper, trip)).release_from, todayInIndia());
  assert.equal((await release(a)).status, 403);
  assert.equal((await release(await company('rel-other', 'industry'))).status, 409);
  const twice = await Promise.all([release(shipper), release(shipper)]);
  assert.deepEqual(twice.map((x) => x.status).sort(), [200, 409]);
  assert.equal((await call(shipper, 'GET', '/api/freight')).body.my_loads.find((l: any) => l.id === id).booked_tonnes, 0);
  const gone = await mineOf(a, trip);
  assert.deepEqual([gone.status, gone.dropoff_address, gone.amount_due], ['RELEASED', null, 0]);
  assert.equal((await call(a, 'GET', `/api/freight/${id}/route`)).body.path, null);
  const moving = (await book(a, id, 10)).body.id;
  for (const status of ['READY', 'PICKED_UP']) await call(a, 'POST', `/api/freight/bookings/${moving}/status`, { status });
  await pg.query('UPDATE freight_bookings SET ready_date = $2 WHERE id = $1', [moving, addDays(todayInIndia(), -9)]);
  assert.equal((await call(shipper, 'POST', `/api/freight/bookings/${moving}/release`)).status, 409, 'already picked up');
});

test('a load closes when its ready date passes, until the owner sets a new one', async () => {
  const id = await post({ total_tonnes: 100 });
  const mine = async () => (await call(shipper, 'GET', '/api/freight')).body.my_loads.find((l: any) => l.id === id);
  const isOpen = async () => (await call(a, 'GET', '/api/freight')).body.open.some((l: any) => l.id === id);
  const move = (who: string, days: number) => call(who, 'PUT', `/api/freight/${id}/ready-date`, { ready_date: addDays(todayInIndia(), days) });
  assert.equal((await move(shipper, 3)).body.code, 'not_expired');
  await pg.query('UPDATE freight_loads SET ready_date = $2 WHERE id = $1', [id, addDays(todayInIndia(), -1)]);
  assert.equal(await isOpen(), false);
  assert.equal((await mine()).expired, true);
  assert.equal((await book(a, id, 10)).body.code, 'load_expired');
  assert.equal((await move(shipper, -1)).status, 400);
  assert.equal((await move(await company('date-other', 'industry'), 3)).status, 404);
  assert.equal((await move(shipper, 3)).status, 200);
  assert.equal(await isOpen(), true);
  assert.equal((await mine()).expired, false);
  assert.equal((await book(a, id, 10)).body.code, 'load_changed');
  assert.equal((await book(a, id, 10, 2)).status, 201);
});

test('the smallest booking is kept, except for the last tonnes', async () => {
  assert.equal((await call(shipper, 'POST', '/api/freight', load({ total_tonnes: 100, min_tonnes: 101 }))).status, 400);
  const id = await post({ total_tonnes: 100, min_tonnes: 40 });
  assert.equal((await book(a, id, 39)).body.code, 'below_minimum');
  assert.equal((await book(a, id, 75)).status, 201);
  assert.equal((await book(b, id, 24)).body.code, 'below_minimum');
  assert.equal((await book(b, id, 25)).status, 201);
  const free = await post({ min_tonnes: '' });
  assert.equal((await book(a, free, 1)).status, 201);
  await call(shipper, 'PUT', `/api/freight/${await post({ min_tonnes: 5 })}`, load({ min_tonnes: '' })).then((x) => assert.equal(x.body.min_tonnes, null));
});

test('both sides rate each other once after delivery', async () => {
  const [owner, mover] = [await company('rated-owner', 'industry'), await company('rated-mover', 'vendor')];
  const rate = (who: string, trip: string, stars: number) => call(who, 'POST', `/api/freight/bookings/${trip}/rating`, { stars });
  const trips: string[] = [];
  for (const [i, stars] of [5, 4].entries()) {
    const id = (await call(owner, 'POST', '/api/freight', load())).body.id;
    const trip = (await book(mover, id, 10)).body.id;
    trips.push(trip);
    if (!i) assert.equal((await rate(owner, trip, 5)).status, 409, 'not delivered');
    await deliver(mover, trip, 10);
    assert.equal((await rate(owner, trip, stars)).status, 204);
  }
  assert.equal((await rate(mover, trips[0]!, 3)).status, 204);
  assert.equal((await rate(mover, trips[0]!, 5)).body.code, 'already_rated');
  assert.equal((await rate(b, trips[0]!, 1)).status, 404);
  assert.equal((await rate(mover, trips[1]!, 6)).status, 400);
  const seen = await mineOf(owner, trips[0]!);
  assert.deepEqual([seen.rating, seen.my_stars], [{ average: 4.5, count: 2 }, 5]);
  assert.deepEqual((await call(a, 'GET', '/api/freight')).body.open.find((l: any) => l.shipper_name === 'rated-owner').rating, { average: 3, count: 1 });
});

test('saved routes and booking changes send alerts', async () => {
  const [near, far, pending] = [await company('near', 'vendor'), await company('far', 'vendor'), await company('pending', 'vendor', false)];
  await pg.query("UPDATE profiles SET phone = '098765 43210' WHERE id = $1", [near]);
  const save = (who: string, route: object) => call(who, 'POST', '/api/freight/routes', route);
  assert.equal((await save(near, {})).status, 400);
  assert.equal((await save(shipper, { pickup: 'x' })).status, 403);
  const saved = (await save(near, { pickup: 'route town' })).body;
  await save(near, { dropoff: 'Plant' });
  await save(far, { pickup: 'route town', dropoff: 'Elsewhere' });
  await save(pending, { pickup: 'route town' });
  texts.length = 0;
  const id = await post({ pickup: 'Route Town, Odisha', material: '{company}', total_tonnes: 150000 });
  const expected = 'New load on your route: 1,50,000 tonnes of {company}, Route Town, Odisha to Plant, ₹400 per tonne.';
  assert.deepEqual(await alerts(near), [expected], 'once, even with two matching routes');
  assert.deepEqual([await alerts(far), await alerts(pending)], [[], []]);
  assert.deepEqual(texts, [['+919876543210', `BB Wheels: ${expected}`]]);
  assert.equal((await call(far, 'DELETE', `/api/freight/routes/${saved.id}`)).status, 204);
  assert.equal((await call(near, 'GET', '/api/freight')).body.routes.length, 2, 'others cannot remove it');
  await call(near, 'DELETE', `/api/freight/routes/${saved.id}`);
  assert.equal((await call(near, 'GET', '/api/freight')).body.routes.length, 1);

  const trip = (await book(near, id, 10)).body.id;
  assert.match((await alerts(shipper))[0]!, /^near booked 10 tonnes/);
  await call(near, 'POST', `/api/freight/bookings/${trip}/status`, { status: 'READY' });
  assert.match((await alerts(shipper))[0]!, /^near is ready for pickup/);
  assert.doesNotMatch(JSON.stringify(await alerts(shipper)), /Gate 2|Plot 7/, 'no exact address in alerts');
  assert.equal((await call(shipper, 'POST', '/api/notifications/read')).status, 204);
  assert.ok((await call(shipper, 'GET', '/api/notifications')).body.every((n: any) => n.is_read));
});

test('text alerts go to Twilio', async (t) => {
  let sent: any;
  let status = 201;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => { sent = { url, body: Object.fromEntries(init.body as URLSearchParams), auth: (init.headers as any).authorization }; return new Response('{}', { status }); });
  await createTwilioSender({ accountSid: 'AC1', authToken: 'key', from: 'whatsapp:+1415' })('+919876543210', 'Hi');
  assert.deepEqual(sent.body, { To: 'whatsapp:+919876543210', From: 'whatsapp:+1415', Body: 'Hi' });
  assert.match(sent.url, /Accounts\/AC1\/Messages\.json$/);
  status = 400;
  await assert.rejects(createTwilioSender({ accountSid: 'AC1', authToken: 'key', from: '+1415' })('+919876543210', 'Hi'), /400/);
  assert.equal(sent.body.To, '+919876543210');
  assert.deepEqual(['98765 43210', '+91-9876543210', '12345', null].map(indianMobile), ['+919876543210', '+919876543210', null, null]);
});

test('bad input is refused', async () => {
  const id = await post();
  for (const tonnes of [0, -5, '', 'x', 0.001]) assert.equal((await book(a, id, tonnes)).status, 400);
  assert.equal((await book(a, 'nope', 1)).status, 400);
  for (const bad of [{ total_tonnes: 0 }, { ready_date: '2020-01-01' }, { ready_date: 'soon' }, { material: ' ' }, { dropoff_address: '' }, { dropoff_lat: undefined }, { pickup_lng: 500 }]) {
    assert.equal((await call(shipper, 'POST', '/api/freight', load(bad))).status, 400);
  }
});

test('only the carrier moves a trip forward, in order', async () => {
  const trip = (await book(a, await post(), 10)).body.id;
  const move = (who: string, status: string) => call(who, 'POST', `/api/freight/bookings/${trip}/status`, { status });
  assert.equal((await move(b, 'PICKED_UP')).status, 409);
  assert.equal((await move(a, 'DELIVERED')).status, 400, 'delivery needs proof');
  assert.equal((await move(a, 'ON_THE_WAY')).status, 409);
  assert.equal((await move(a, 'BOOKED')).status, 400);
  assert.equal((await move(b, 'READY')).status, 409);
  const twice = await Promise.all([move(a, 'READY'), move(a, 'READY')]);
  assert.deepEqual(twice.map((x) => x.status).sort(), [200, 409]);
  for (const status of ['PICKED_UP', 'ON_THE_WAY']) assert.equal((await move(a, status)).body.status, status);
  await upload(a, trip, 'receipt');
  assert.equal((await call(a, 'POST', `/api/freight/bookings/${trip}/deliver`, { delivered_tonnes: 9.5 })).body.status, 'DELIVERED');
  // The load owner sees the final step and when each one happened.
  const seen = (await call(shipper, 'GET', '/api/freight')).body.my_loads.flatMap((l: any) => l.bookings).find((x: any) => x.id === trip);
  assert.equal(seen.status, 'DELIVERED');
  assert.deepEqual(Object.keys(seen.status_times).sort(), ['DELIVERED', 'ON_THE_WAY', 'PICKED_UP', 'READY']);
});

test('the schema can run again without changing the settings', async () => {
  await switches(false, true);
  await applySchemaAgain(pg);
  assert.deepEqual((await call(admin, 'GET', '/api/admin/freight-settings')).body, { allow_edit: false, allow_offers: true, release_days: 1, fee_per_tonne: 20, pay_days: 3, reweigh_percent: 10 }, 'choices survive');
  assert.ok((await call(shipper, 'GET', '/api/freight')).body.my_loads.length > 0);
});
