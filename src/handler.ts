import type { IncomingMessage, ServerResponse } from 'node:http';
import { databaseUrl } from './config/env.ts';
import { backend } from './server.ts';

/** Vercel calls this for every request. */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  let app;
  try { app = await backend(); } catch (e) {
    console.error('The backend could not start:', e);
    const error = databaseUrl() ? 'The BB Wheels server could not start. Please try again in a minute.' : 'The BB Wheels server has no database yet. In Vercel, connect a Neon database to this project, then deploy again.';
    res.writeHead(503, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' });
    res.end(JSON.stringify({ error, code: 'not_ready' }));
    return;
  }
  // Express answers on its own. Vercel must wait until the reply is complete.
  await new Promise<void>((done) => { res.once('close', done); app(req, res); });
}
