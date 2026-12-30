import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import type { Sql } from '../src/db/sql.ts';
import { createApp } from '../src/app.ts';
import { todayInIndia } from '../src/utils/input.ts';
import { createCashfreeGateway, type GatewayOrder, type PaymentGateway } from '../src/payments/services/gateway.service.ts';
import { createDatabase, TestDb, startPayments } from './helpers.ts';

const SECRET = 'test-secret';
let pg: Sql;
let server: ReturnType<ReturnType<typeof createApp>['listen']>;
let payments: Awaited<ReturnType<typeof startPayments>>;
let base = '', owner = '', other = '', carrier = '', admin = '';
const orders = new Map<string, GatewayOrder>();
let created: any[] = [], broken = false;
const gateway: PaymentGateway = {
  mode: 'sandbox',
  create: async (order) => {
    if (broken) throw new Error('down');
    if (orders.has(order.id)) throw new Error('order exists');
    created.push(order);
    const made: GatewayOrder = { status: 'ACTIVE', amount: order.amount, sessionId: `s-${order.id}` };
    orders.set(order.id, made);
    return made;
  },
  find: async (id) => orders.get(id) ?? null,
  readWebhook: createCashfreeGateway({ appId: 'x', secretKey: SECRET, production: false }).readWebhook,
};

async function company(name: string, role: string, phone = '9812345678') {
  const { rows } = await pg.query<{ id: string }>('INSERT INTO accounts (email) VALUES ($1) RETURNING id', [`${name}@example.test`]);
  await pg.query('UPDATE profiles SET company_name=$2, role=$3, verified=true, max_capacity_tonnes=9e6, phone=$4 WHERE id=$1', [rows[0]!.id, name, role, phone]);
  return rows[0]!.id;
}
async function call(token: string, method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (res.status === 204 ? null : await res.json()) as any };
}
const load = (extra = {}) => ({
  material: 'Coal', pickup: 'Port', dropoff: 'Plant', total_tonnes: 1000, rate_per_tonne: 400, pickup_address: 'Gate 2', pickup_lat: 20.27, pickup_lng: 86.67,
  dropoff_address: 'Gate 4', dropoff_lat: 20.95, dropoff_lng: 86.03, ready_date: todayInIndia(), ...extra,
});
async function delivered(tonnes: number, confirm = true, who = owner) {
  const posted = await call(who, 'POST', '/api/freight', load());
  const trip = (await call(carrier, 'POST', `/api/freight/${posted.body.id}/book`, { tonnes: 500, version: 1 })).body.id as string;
  await pg.query(`UPDATE freight_bookings SET status = 'DELIVERED', delivered_tonnes = $2 WHERE id = $1`, [trip, tonnes]);
  if (confirm) assert.equal((await call(who, 'POST', `/api/freight/bookings/${trip}/confirm`, { delivered_tonnes: tonnes })).status, 200);
  return trip;
}
const pay = (trip: string, who = owner, body?: object) => call(who, 'POST', `/api/freight/bookings/${trip}/fee/pay`, body);
const check = (trip: string, who = owner) => call(who, 'POST', `/api/freight/bookings/${trip}/fee/check`);
const feeOnBoard = async (trip: string) => (await call(owner, 'GET', '/api/freight')).body.my_loads.flatMap((l: any) => l.bookings).find((b: any) => b.id === trip).fee;
const webhook = (orderId: string, secret = SECRET, changed = '') => {
  const body = JSON.stringify({ data: { order: { order_id: orderId } }, type: 'PAYMENT_SUCCESS_WEBHOOK' });
  const time = String(Date.now());
  return fetch(`${payments.url}/webhooks/cashfree`, {
    method: 'POST', body: body + changed,
    headers: { 'content-type': 'application/json', 'x-webhook-timestamp': time, 'x-webhook-signature': createHmac('sha256', secret).update(time + body).digest('base64') },
  });
};

before(async () => {
  pg = await createDatabase();
  const db = new TestDb(pg);
  payments = await startPayments({ db, feeGateway: gateway, payouts: null });
  server = createApp({ db, gstLookup: null, payments: payments.client, frontendOrigins: ['https://site.test'] }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  owner = await company('owner', 'industry'); other = await company('other', 'industry');
  carrier = await company('carrier', 'vendor'); admin = await company('admin', 'admin');
});
beforeEach(() => { created = []; broken = false; });
after(async () => { server.close(); payments.close(); await pg.close(); });

test('the load owner pays ₹20 per delivered tonne plus GST, once', async () => {
  const trip = await delivered(288, false);
  assert.deepEqual([(await feeOnBoard(trip)).status, (await pay(trip)).body.code], ['LATER', 'no_fee'], 'nothing is due before the delivery is confirmed');
  await call(owner, 'POST', `/api/freight/bookings/${trip}/confirm`, { delivered_tonnes: 288 });
  const fee = await feeOnBoard(trip);
  assert.deepEqual([fee.amount, fee.gst, fee.total, fee.status], [5760, 1036.8, 6796.8, 'DUE']);

  const opened = await pay(trip);
  assert.deepEqual([opened.body.paid, opened.body.session_id, opened.body.mode], [false, `s-bbw-${trip}-1`, 'sandbox']);
  assert.deepEqual(created, [{ id: `bbw-${trip}-1`, amount: 6796.8, customer: { id: owner.replaceAll('-', ''), name: 'owner', phone: '+919812345678' }, returnUrl: `https://site.test/?fee=${trip}` }]);
  assert.ok(created[0].id.length <= 45, 'Cashfree allows 45 characters');
  assert.equal((await pay(trip)).body.session_id, opened.body.session_id, 'a second tap opens the same order');
  assert.equal(created.length, 1);

  assert.deepEqual((await check(trip)).body, { paid: false }, 'coming back without paying counts for nothing');
  orders.get(`bbw-${trip}-1`)!.status = 'PAID';
  assert.deepEqual((await Promise.all([check(trip), check(trip), pay(trip)])).map((r) => r.body), [{ paid: true }, { paid: true }, { paid: true }]);
  const paid = await feeOnBoard(trip);
  assert.deepEqual([paid.status, paid.order_id, Boolean(paid.paid_at)], ['PAID', `bbw-${trip}-1`, true]);
  const told = (await call(owner, 'GET', '/api/notifications')).body.filter((n: any) => n.message.startsWith('Your BB Wheels fee'));
  assert.equal(told.length, 1);
});

test('only the load owner of the booking can pay or see the fee', async () => {
  const trip = await delivered(100);
  assert.equal((await pay(trip, other)).status, 404);
  assert.equal((await check(trip, other)).status, 404);
  assert.equal((await pay(trip, carrier)).status, 403);
  assert.equal((await call(carrier, 'GET', '/api/freight')).body.my_trips.find((t: any) => t.id === trip).fee, undefined);
});

test('a webhook counts only with a real signature, and the gateway is still asked', async () => {
  const trip = await delivered(100), id = `bbw-${trip}-1`;
  await pay(trip);
  assert.equal((await webhook(id, 'wrong')).status, 401);
  assert.equal((await webhook(id, SECRET, ' ')).status, 401, 'a changed message is refused');
  assert.equal((await webhook(id)).status, 200);
  assert.equal((await feeOnBoard(trip)).status, 'DUE', 'the gateway does not say it is paid');
  orders.get(id)!.status = 'PAID';
  assert.equal((await webhook(id)).status, 200);
  assert.equal((await webhook(id)).status, 200, 'the same message can arrive twice');
  assert.equal((await feeOnBoard(trip)).status, 'PAID');
  assert.equal((await webhook('someone-else')).status, 200);
});

test('a wrong amount is never recorded as paid', async () => {
  const trip = await delivered(100);
  await pay(trip);
  Object.assign(orders.get(`bbw-${trip}-1`)!, { status: 'PAID', amount: 1 });
  assert.equal((await check(trip)).status, 500);
  assert.equal((await feeOnBoard(trip)).status, 'DUE');
});

test('paying works again after the gateway was down or an order ended', async () => {
  const trip = await delivered(100);
  broken = true;
  assert.equal((await pay(trip)).body.code, 'gateway_down');
  broken = false;
  const both = await Promise.all([pay(trip), pay(trip)]);
  assert.deepEqual(both.map((r) => r.body.order_id), [`bbw-${trip}-1`, `bbw-${trip}-1`]);
  orders.get(`bbw-${trip}-1`)!.status = 'ENDED';
  assert.equal((await pay(trip)).body.order_id, `bbw-${trip}-2`);
});

test('an administrator sets the fee, and it applies only to new loads', async () => {
  const old = await delivered(100);
  const settings = (await call(admin, 'GET', '/api/admin/freight-settings')).body;
  assert.equal(settings.fee_per_tonne, 20);
  const set = (fee_per_tonne: unknown, who = admin) => call(who, 'PUT', '/api/admin/freight-settings', { ...settings, fee_per_tonne });
  assert.equal((await set(5, owner)).status, 403);
  for (const bad of [-1, 1001, 1.234, '20', null]) assert.equal((await set(bad)).status, 400, String(bad));
  assert.equal((await set(12.5)).status, 200);
  assert.equal((await feeOnBoard(old)).amount, 2000);
  assert.equal((await feeOnBoard(await delivered(100))).amount, 1250);
  assert.equal((await call(owner, 'POST', '/api/freight', load({ fee_per_tonne: 20 }))).body.code, 'fee_changed', 'nobody posts with a fee they did not see');
  assert.equal((await call(owner, 'POST', '/api/freight', load({ fee_per_tonne: 12.5 }))).status, 201);
  await set(0);
  const free = await delivered(100);
  assert.deepEqual([await feeOnBoard(free), (await pay(free)).body.code], [null, 'no_fee']);
  await set(20);
});

test('the administrator sees fees collected and unpaid', async () => {
  const before = (await call(admin, 'GET', '/api/admin/freight-fees')).body;
  const trip = await delivered(100);
  assert.deepEqual((await call(admin, 'GET', '/api/admin/freight-fees')).body, { ...before, unpaid: before.unpaid + 2000 });
  await pay(trip);
  orders.get(`bbw-${trip}-1`)!.status = 'PAID';
  await check(trip);
  assert.deepEqual((await call(admin, 'GET', '/api/admin/freight-fees')).body, { ...before, collected: before.collected + 2000 });
  assert.equal((await call(owner, 'GET', '/api/admin/freight-fees')).status, 403);
});

test('a load owner registered with a landline is asked for a mobile number', async () => {
  const noPhone = await company('no-phone', 'industry', '033-22');
  const trip = await delivered(100, true, noPhone);
  assert.equal((await pay(trip, noPhone)).body.code, 'phone_missing');
  assert.equal((await pay(trip, noPhone, { phone: '12345' })).body.code, 'phone_missing');
  assert.equal((await pay(trip, noPhone, { phone: '98765 43210' })).status, 200);
  assert.equal(created[0].customer.phone, '+919876543210');
});

test('Cashfree is asked in the documented way', async (t) => {
  const seen: [string, RequestInit][] = [];
  const answer = { order_id: 'bbw-1', order_amount: 23.6, order_currency: 'INR', order_status: 'ACTIVE', payment_session_id: 'session_1' };
  let status = 200;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => { seen.push([url, init]); return Response.json(answer, { status }); });
  const cashfree = createCashfreeGateway({ appId: 'app', secretKey: 'key', production: true });
  const order = { id: 'bbw-1', amount: 23.6, customer: { id: 'c1', name: 'Co', phone: '+919812345678' }, returnUrl: 'https://site.test/' };
  assert.deepEqual(await cashfree.create(order), { status: 'ACTIVE', amount: 23.6, sessionId: 'session_1' });
  assert.equal(seen[0]![0], 'https://api.cashfree.com/pg/orders');
  const headers = seen[0]![1].headers as Record<string, string>;
  assert.deepEqual([headers['x-client-id'], headers['x-client-secret'], headers['x-api-version'], headers['x-idempotency-key']], ['app', 'key', '2025-01-01', 'bbw-1']);
  assert.equal(JSON.parse(String(seen[0]![1].body)).order_meta.return_url, 'https://site.test/');
  for (const [from, to] of [['PAID', 'PAID'], ['EXPIRED', 'ENDED'], ['TERMINATED', 'ENDED']]) {
    answer.order_status = from!;
    assert.equal((await cashfree.find('bbw-1'))?.status, to);
  }
  await assert.rejects(cashfree.find('bbw-2'), /different order/);
  status = 404;
  assert.equal(await cashfree.find('bbw-1'), null);
  status = 500;
  await assert.rejects(cashfree.find('bbw-1'), /status 500/);
});

test('without gateway keys nothing can be paid', async () => {
  const db = new TestDb(pg);
  const trip = await delivered(100), was = base, service = payments;
  const noKeys = await startPayments({ db, feeGateway: null, payouts: null });
  const down = await startPayments({ db, feeGateway: gateway, payouts: null });
  down.close();
  for (const [client, code] of [[null, 'payments_off'], [noKeys.client, 'payments_off'], [down.client, 'payments_down']] as const) {
    const off = createApp({ db, gstLookup: null, payments: client, frontendOrigins: [] }).listen(0);
    await new Promise((r) => off.once('listening', r));
    base = `http://localhost:${(off.address() as AddressInfo).port}`;
    try {
      assert.equal((await pay(trip)).body.code, code);
      assert.equal((await call(owner, 'GET', '/api/freight')).body.pay_online, false, 'the rest of the app keeps working');
    } finally { base = was; off.close(); }
  }
  payments = noKeys;
  try { assert.equal((await webhook('x')).status, 401); } finally { payments = service; noKeys.close(); }
});

test('only the backend can use the payment service', async () => {
  for (const [method, path] of [['GET', '/status'], ['POST', '/settle'], ['POST', '/fees/check'], ['POST', '/accounts'], ['GET', '/accounts/review'], ['POST', '/trip-payments/x/paid']]) {
    for (const authorization of ['', 'Bearer wrong', `Bearer ${owner}`]) {
      assert.equal((await fetch(payments.url + path, { method, headers: { authorization } })).status, 401, path);
    }
  }
});
