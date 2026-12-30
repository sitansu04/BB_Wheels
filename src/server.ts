import { randomBytes } from 'node:crypto';
import cors from 'cors';
import type { AddressInfo } from 'node:net';
import express, { type Express } from 'express';
import { pretendDriver, pretendMachines } from '../demo/demo-machines.ts';
import { pretendBank, pretendGateway, pretendGst, pretendPayouts } from '../demo/pretend-services.ts';
import { keepDatesFresh } from '../demo/sample-data.ts';
import { createApp } from './app.ts';
import { allowedOrigins, DEMO, databaseUrl, LOCAL_DATA, services, website } from './config/env.ts';
import { Db } from './db/db.ts';
import { connectLocal, connectServer } from './db/sql.ts';
import { createPaymentApp } from './payments/app.ts';
import { inBackground } from './utils/background.ts';
import { createPaymentClient } from './wheels/services/payment-client.service.ts';

const SWEEP_MS = 60_000;

/** Listens only inside this computer, on any free port. */
const listenInside = (app: Express) => new Promise<string>((done, fail) => {
  const server = app.listen(0, '127.0.0.1', (error?: Error) => (error ? fail(error) : done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
});

/** Starts everything the API needs. */
async function start(): Promise<Express> {
  const url = databaseUrl();
  if (!url && process.env.VERCEL) throw new Error('DATABASE_URL is missing. Connect a Neon database to this project in Vercel, then deploy again.');
  const sql = url ? connectServer(url) : await connectLocal(LOCAL_DATA), db = new Db(sql), real = services();

  // The payment service is an app of its own, with its own keys. It is reached only through its private address and key.
  const serviceKey = randomBytes(32).toString('hex');
  const payments = createPaymentApp({
    db, serviceKey, website: website(), sendText: real.sendText, feeGateway: DEMO ? pretendGateway(sql) : real.feeGateway,
    bankLookup: DEMO ? pretendBank : real.bankLookup, payouts: DEMO ? pretendPayouts : null,
  });
  const api = createApp({
    db, gstLookup: DEMO ? pretendGst(sql) : real.gstLookup, truckRouter: real.truckRouter, placeSearch: real.placeSearch, sendText: real.sendText,
    ...(DEMO && { fixedCode: '123456' }), payments: createPaymentClient(await listenInside(payments.app), serviceKey), frontendOrigins: allowedOrigins(), trustProxyHops: 1,
  });

  const app = express();
  app.disable('x-powered-by');
  // To see at a glance that the API and its database work.
  app.get(['/', '/health'], async (_req, res) => {
    await sql.query('SELECT 1 FROM public.accounts LIMIT 1');
    res.json({ ok: true, name: 'BB Wheels API', database: 'connected' });
  });
  // Picks up trips whose payment falls due. There is no program that always runs on Vercel, so visits start it.
  let swept = 0;
  app.use((_req, _res, next) => {
    if (Date.now() - swept > SWEEP_MS) { swept = Date.now(); inBackground(Promise.all([payments.run(), DEMO && keepDatesFresh(sql)])); }
    next();
  });
  if (DEMO) {
    const inside = await listenInside(api);
    app.use('/api/demo', cors({ origin: allowedOrigins(), maxAge: 86_400 }));
    app.post('/api/demo/pay/:id', async (req, res) => {
      const { rows } = await sql.query('UPDATE demo_orders SET paid = TRUE WHERE id = $1 RETURNING id', [req.params.id]);
      res.status(rows.length ? 204 : 404).end();
    });
    app.post('/api/demo/driver/next', pretendDriver(sql, inside));
    app.post('/api/demo/passes/:id/:action', pretendMachines(sql, inside, payments.run));
  }
  app.use(api);
  return app;
}

let started: Promise<Express> | undefined;
/** One backend per running program. If it cannot start, the next request tries again. */
export function backend(): Promise<Express> {
  started ??= start().catch((e) => { started = undefined; throw e; });
  return started;
}
