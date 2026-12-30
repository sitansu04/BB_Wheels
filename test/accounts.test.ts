import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import type { Sql } from '../src/db/sql.ts';
import { createApp } from '../src/app.ts';
import type { GstLookup } from '../src/services/gst-lookup.service.ts';
import { recheckApproved } from '../src/services/kyc.service.ts';
import { addDays, todayInIndia } from '../src/utils/input.ts';
import { applySchemaAgain, createDatabase, TestDb, makeGstin } from './helpers.ts';

let pg: Sql;
let db: TestDb;
let server: ReturnType<ReturnType<typeof createApp>['listen']>;
let base = '';
let admin = '';
let lookup: GstLookup = async () => { throw new Error('offline'); };
const PASSWORD = 'secret 123';
const texts: [string, string][] = [];
const PDF = Buffer.from('%PDF-1.7 test');

before(async () => {
  pg = await createDatabase();
  db = new TestDb(pg);
  server = createApp({ db, gstLookup: (gstin) => lookup(gstin), sendText: async (to, message) => { texts.push([to, message]); }, frontendOrigins: ['http://localhost:3000'] }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  admin = await addUser('admin@example.test');
  await pg.query(`UPDATE profiles SET role = 'admin', verified = true WHERE id = $1`, [admin]);
});
after(async () => { server.close(); await pg.close(); });

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body !== undefined && { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  return { status: res.status, body: raw ? JSON.parse(raw) : null };
}
async function addUser(email: string) {
  return (await pg.query<{ id: string }>('INSERT INTO accounts (email) VALUES ($1) RETURNING id', [email])).rows[0]!.id;
}
const idOf = async (email: string) => (await pg.query<{ id: string }>('SELECT id FROM accounts WHERE email = $1', [email])).rows[0]!.id;

let counter = 1000;
function registration(role: 'industry' | 'vendor', extra = {}) {
  const pan = `AAACE${++counter}F`;
  return {
    role, company_name: `${role} ${counter}`, full_name: 'Test Person', email: `${role}${counter}@example.test`,
    password: PASSWORD, phone: '9876543210', pan, gstin: makeGstin(pan), state: 'West Bengal', city: 'Kolkata',
    business_category: 'Steel & Metal', ...extra,
  };
}
async function member(role: 'industry' | 'vendor', approved = true) {
  const input = registration(role);
  assert.equal((await call('POST', '/api/register', undefined, input)).status, 201);
  const id = await idOf(input.email);
  if (approved) {
    lookup = async () => ({ found: true, status: 'Active', names: [input.company_name] });
    await submitKyc(id);
    assert.equal(await kyc(id), 'approved');
  }
  return id;
}
async function upload(id: string, kind: string, body: Buffer = PDF) {
  return (await fetch(`${base}/api/kyc/documents/${kind}?name=file.pdf`, { method: 'PUT', headers: { authorization: `Bearer ${id}`, 'content-type': 'application/octet-stream' }, body: new Uint8Array(body) })).status;
}
async function submitKyc(id: string) {
  assert.equal(await upload(id, 'gst_certificate'), 204);
  assert.equal(await upload(id, 'pan_card'), 204);
  assert.equal((await call('POST', '/api/kyc/submit', id)).status, 204);
}
const kyc = async (id: string) => (await call('GET', '/api/kyc', id)).body.status;
const load = () => ({
  material: 'Coal', pickup: 'Port', dropoff: 'Plant', total_tonnes: 100, rate_per_tonne: 400, ready_date: addDays(todayInIndia(), 1),
  pickup_address: 'Gate 2', pickup_lat: 20.27, pickup_lng: 86.67, dropoff_address: 'Plot 7', dropoff_lat: 20.95, dropoff_lng: 86.03,
});

test('registration saves GST details but never approves the account', async () => {
  const input = registration('vendor', { verified: true });
  assert.equal((await call('POST', '/api/register', undefined, input)).status, 201);
  const { rows } = await pg.query<any>('SELECT * FROM profiles WHERE email = $1', [input.email]);
  assert.equal(rows[0].gstin, input.gstin);
  assert.equal(rows[0].role, 'vendor');
  assert.equal(rows[0].verified, false);
});

test('registration rejects a bad GSTIN, an admin role and a used email', async () => {
  const input = registration('vendor');
  assert.equal((await call('POST', '/api/register', undefined, { ...input, gstin: '19AAACE1234F1Z0' })).status, 400);
  assert.equal((await call('POST', '/api/register', undefined, { ...input, role: 'admin' })).status, 400);
  assert.equal((await call('POST', '/api/register', undefined, input)).status, 201);
  assert.equal((await call('POST', '/api/register', undefined, input)).status, 409);
});

test('a failed profile save reports an error and leaves no half-made account', async () => {
  const input = registration('vendor');
  db.failing.add('insert:profiles');
  const failed = await call('POST', '/api/register', undefined, input);
  db.failing.clear();
  assert.equal(failed.status, 500);
  assert.equal((await pg.query('SELECT 1 FROM accounts WHERE email = $1', [input.email])).rows.length, 0);
  assert.equal((await pg.query('SELECT 1 FROM profiles WHERE email = $1', [input.email])).rows.length, 0);
  assert.equal((await call('POST', '/api/register', undefined, input)).status, 201);
});

test('KYC needs real documents before it can be submitted', async () => {
  const id = await member('vendor', false);
  assert.equal(await kyc(id), 'not_submitted');
  assert.equal((await call('POST', '/api/kyc/submit', id)).status, 400);
  assert.equal(await upload(id, 'gst_certificate', Buffer.from('<script>')), 400);
  assert.equal(await upload(id, 'selfie'), 400);
  assert.equal(await upload(id, 'pan_card', Buffer.concat([PDF, Buffer.alloc(6_000_000)])), 413);
});

test('KYC sends problems back with a reason, and approves once fixed', async () => {
  const id = await member('vendor', false);
  for (const [record, reason] of [
    [{ found: false, status: '', names: [] }, /not found/],
    [{ found: true, status: 'Cancelled', names: ['x'] }, /Cancelled/],
    [{ found: true, status: 'Active', names: ['Someone Else Ltd'] }, /name does not match/],
  ] as const) {
    lookup = async () => ({ ...record, names: [...record.names] });
    await submitKyc(id);
    const { body } = await call('GET', '/api/kyc', id);
    assert.equal(body.status, 'changes_needed');
    assert.match(body.details.kyc_rejection_reason, reason);
    assert.equal((await call('POST', '/api/freight/00000000-0000-4000-8000-000000000000/book', id, { tonnes: 1, version: 1 })).status, 403);
  }
  const { body } = await call('GET', '/api/kyc', id);
  lookup = async () => ({ found: true, status: 'Active', names: [body.details.company_name.toUpperCase()] });
  await submitKyc(id);
  assert.equal(await kyc(id), 'approved');
  assert.equal(await upload(id, 'pan_card'), 409);
});

test('unclear cases wait for an administrator, who cannot approve outdated details', async () => {
  const id = await member('vendor', false);
  lookup = async () => { throw new Error('offline'); };
  await submitKyc(id);
  assert.equal(await kyc(id), 'under_review');
  assert.equal((await call('GET', `/api/admin/kyc/${id}`, id)).status, 403);
  const seen = (await call('GET', `/api/admin/kyc/${id}`, admin)).body;
  assert.equal(seen.documents.length, 2);
  await upload(id, 'pan_card');
  const approval = { gst_legal_name: 'Test', gst_active: true, submitted_at: seen.profile.kyc_submitted_at };
  assert.equal((await call('POST', `/api/admin/kyc/${id}/approve`, admin, approval)).status, 409);
  await submitKyc(id);
  const fresh = (await call('GET', `/api/admin/kyc/${id}`, admin)).body;
  assert.equal((await call('POST', `/api/admin/kyc/${id}/approve`, admin, { ...approval, submitted_at: fresh.profile.kyc_submitted_at })).status, 200);
  assert.equal(await kyc(id), 'approved');

  await call('POST', `/api/admin/kyc/${id}/reject`, admin, { reason: 'Suspected fraud' });
  lookup = async () => ({ found: true, status: 'Active', names: [seen.profile.company_name] });
  await submitKyc(id);
  assert.equal(await kyc(id), 'under_review', 'a withdrawn account is never approved automatically');
});

test('a GSTIN that is already approved is not approved automatically again', async () => {
  const first = await member('vendor');
  const details = (await call('GET', '/api/kyc', first)).body.details;
  const second = await member('vendor', false);
  lookup = async () => ({ found: true, status: 'Active', names: [details.company_name] });
  assert.equal((await call('PUT', '/api/kyc/details', second, details)).status, 204);
  await submitKyc(second);
  assert.equal(await kyc(second), 'under_review');
});

test('the scheduled re-check withdraws cancelled registrations only', async () => {
  const [good, bad, unknown] = [await member('vendor'), await member('vendor'), await member('vendor')];
  const gstin = async (id: string) => (await call('GET', '/api/kyc', id)).body.details.gstin;
  const [badGstin, unknownGstin] = [await gstin(bad), await gstin(unknown)];
  await recheckApproved(db, async (g) => {
    if (g === unknownGstin) throw new Error('offline');
    return { found: true, status: g === badGstin ? 'Cancelled' : 'Active', names: ['x'] };
  });
  assert.deepEqual([await kyc(good), await kyc(bad), await kyc(unknown)], ['approved', 'changes_needed', 'approved']);
});

test('roles and verification are enforced', async () => {
  const [owner, transporter] = [await member('industry', false), await member('vendor')];
  assert.equal((await call('GET', '/api/freight')).status, 401);
  assert.equal((await call('GET', '/api/freight', 'nonsense')).status, 401);
  assert.equal((await call('GET', '/api/admin/profiles', transporter)).status, 403);
  assert.equal((await call('POST', '/api/freight', transporter, load())).status, 403);
  const early = await call('POST', '/api/freight', owner, load());
  assert.deepEqual([early.status, early.body.code], [403, 'not_approved']);
  db.failing.add('insert:freight_loads');
  const failed = await call('POST', '/api/freight', await member('industry'), load());
  db.failing.clear();
  assert.equal(failed.status, 500, 'a failed save is reported, not hidden');
});

test('email and password login, and logging out', async () => {
  const input = registration('vendor');
  const first = (await call('POST', '/api/register', undefined, input)).body.token;
  assert.equal((await call('GET', '/api/me', first)).body.email, input.email);
  for (const login of [{ email: input.email, password: 'secret 124' }, { email: 'nobody@example.test', password: PASSWORD }]) {
    const wrong = await call('POST', '/api/login', undefined, login);
    assert.deepEqual([wrong.status, wrong.body.code], [401, 'wrong_login'], 'the reply does not say which part is wrong');
  }
  assert.equal((await call('POST', '/api/login', undefined, { email: input.email })).status, 400);
  const { body: { token } } = await call('POST', '/api/login', undefined, { email: ` ${input.email.toUpperCase()} `, password: PASSWORD });
  assert.equal((await call('GET', '/api/me', token)).status, 200);
  const { rows: [saved] } = await pg.query('SELECT a.password_hash, (SELECT string_agg(s.id, $2) FROM sessions s WHERE s.account_id = a.id) AS keys FROM accounts a WHERE email = $1', [input.email, ' ']);
  assert.ok(!saved.password_hash.includes(PASSWORD) && !saved.keys.includes(token), 'only hashes are kept');
  assert.equal((await call('POST', '/api/logout', token)).status, 204);
  assert.deepEqual([(await call('GET', '/api/me', token)).status, (await call('GET', '/api/me', first)).status], [401, 200], 'only this login ends');
  await pg.query(`UPDATE sessions SET expires_at = NOW() - INTERVAL '1 minute'`);
  assert.equal((await call('GET', '/api/me', first)).status, 401, 'old logins end by themselves');
  await pg.query(`UPDATE sessions SET expires_at = NOW() + INTERVAL '1 day'`);
});

test('a mobile code works once, for a few tries and a few minutes', async () => {
  const phone = '9876500077', code = async () => (await call('POST', '/api/login/code', undefined, { phone })).status;
  const use = async (value: string) => { const r = await call('POST', '/api/login/phone', undefined, { phone: `+91 ${phone}`, code: value }); return r.status === 200 ? r.body.token as string : r.body.code as string; };
  const again = () => pg.query(`UPDATE login_codes SET sent_at = NOW() - INTERVAL '2 minutes'`);
  const sent = () => texts.at(-1)![1].slice(0, 6), other = () => (sent() === '111111' ? '222222' : '111111');
  assert.equal((await call('POST', '/api/login/code', undefined, { phone: '12345' })).status, 400);
  assert.equal(await code(), 204);
  assert.deepEqual([texts.at(-1)![0], await code()], ['+919876500077', 429], 'a new code only after a minute');
  // Guesses sent at the same moment all count.
  assert.deepEqual([...new Set(await Promise.all(Array.from({ length: 5 }, () => use(other()))))], ['wrong_code']);
  assert.equal(await use(sent()), 'wrong_code', 'no more tries, even with the right code');
  await again(); await code();
  const token = await use(sent());
  assert.equal((await call('GET', '/api/me', token)).body.needs_details, true);
  assert.equal(await use(sent()), 'wrong_code', 'each code works once');
  await again(); await code();
  await pg.query(`UPDATE login_codes SET expires_at = NOW() - INTERVAL '1 second'`);
  assert.equal(await use(sent()), 'wrong_code', 'expired');
  await again(); await code();
  const back = await use(sent());
  const [a, b] = [await call('GET', '/api/me', token), await call('GET', '/api/me', back)];
  assert.equal(a.body.id, b.body.id, 'the same phone opens the same account');
});

test('documents open only through a private link that expires', async () => {
  const id = await member('vendor', false);
  lookup = async () => { throw new Error('offline'); };
  await submitKyc(id);
  const { url } = (await call('GET', `/api/admin/kyc/${id}`, admin)).body.documents[0];
  const file = await fetch(base + url);
  assert.deepEqual([file.status, file.headers.get('content-type'), Buffer.from(await file.arrayBuffer()).equals(PDF)], [200, 'application/pdf', true]);
  assert.equal((await fetch(`${base}/api/files/guess`)).status, 404);
  await pg.query(`UPDATE file_links SET expires_at = NOW() - INTERVAL '1 second'`);
  assert.equal((await fetch(base + url)).status, 404);
});

test('schema.sql can be run again on an existing database', async () => {
  await applySchemaAgain(pg);
});
