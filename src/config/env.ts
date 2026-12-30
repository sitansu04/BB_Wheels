import { createCashfreeBankLookup } from '../payments/services/bank-lookup.service.ts';
import { createCashfreeGateway } from '../payments/services/gateway.service.ts';
import { createTwilioSender } from '../services/alert.service.ts';
import { createCashfreeLookup } from '../services/gst-lookup.service.ts';
import { createPhotonSearch } from '../wheels/services/place-search.service.ts';
import { createValhallaRouter } from '../wheels/services/truck-route.service.ts';

const read = (name: string) => process.env[name]?.trim() || null;

/** The POC with made-up data. Set DEMO=0 for a real site. */
export const DEMO = read('DEMO') !== '0';
/** The Vercel and Neon connection sets DATABASE_URL by itself. */
export const databaseUrl = () => read('DATABASE_URL') ?? read('POSTGRES_URL');
/** Where the demo keeps its data on this computer when there is no DATABASE_URL. */
export const LOCAL_DATA = '.data/database';

/** The address of the website, for links back from the payment page. */
export const website = () => (read('SITE_URL') ?? 'http://localhost:3001').replace(/\/$/, '');
/** Who may call this API from a browser. Any site until SITE_URL is set: people sign in with a key, never a cookie, so another site cannot act for them. */
export const allowedOrigins = () => (read('SITE_URL') ? [website()] : '*' as const);

/** Outside services. Each one is off, and null, until its keys are set. */
export function services() {
  const cashfree = (id: string, secret: string) => { const a = read(id), b = read(secret); return a && b ? [a, b] as const : null; };
  const secureId = cashfree('CASHFREE_CLIENT_ID', 'CASHFREE_CLIENT_SECRET'), gateway = cashfree('CASHFREE_PG_APP_ID', 'CASHFREE_PG_SECRET_KEY');
  const keys = secureId && { clientId: secureId[0], clientSecret: secureId[1], production: read('CASHFREE_ENV') === 'production' };
  const [accountSid, authToken, from] = [read('TWILIO_ACCOUNT_SID'), read('TWILIO_AUTH_TOKEN'), read('TWILIO_FROM')];
  const routing = read('ROUTING_URL') ?? (DEMO ? 'https://valhalla1.openstreetmap.de' : null), places = read('PLACE_SEARCH_URL') ?? (DEMO ? 'https://photon.komoot.io' : null);
  return {
    gstLookup: keys && createCashfreeLookup(keys),
    bankLookup: keys && createCashfreeBankLookup(keys),
    feeGateway: gateway && createCashfreeGateway({ appId: gateway[0], secretKey: gateway[1], production: read('CASHFREE_PG_ENV') === 'production' }),
    sendText: accountSid && authToken && from ? createTwilioSender({ accountSid, authToken, from }) : null,
    truckRouter: routing ? createValhallaRouter(routing) : null,
    placeSearch: places ? createPhotonSearch(places) : null,
  };
}
