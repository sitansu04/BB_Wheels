import { z } from 'zod';

export interface Spot { lat: number; lng: number }
export interface TruckRoute {
  km: number;
  minutes: number;
  /** The road line, as an encoded polyline with 6 decimal places. */
  path: string;
}

/** Finds the road route a truck would take, or null if no road connects the two spots. Throws if the service fails. */
export type TruckRouter = (from: Spot, to: Spot) => Promise<TruckRoute | null>;

const Reply = z.object({
  trip: z.object({
    summary: z.object({ length: z.number(), time: z.number() }),
    legs: z.array(z.object({ shape: z.string() })).min(1),
  }),
});
const NO_ROAD = [171, 442]; // Valhalla: no road near the spot, or no way between the two

/** Valhalla refuses trips longer than this in a straight line, unless its own settings are changed. */
const LONGEST_KM = 1500;
/** Cities where India's main highways meet. A trip too long for one request is measured in two parts through one of them. */
const HUBS: Spot[] = [
  [28.65, 77.10], [26.88, 75.80], [26.80, 80.90], [26.42, 80.33], [25.45, 78.60], [25.28, 82.95], [25.58, 85.18], [26.71, 88.42], [26.12, 91.75], // Delhi, Jaipur, Lucknow, Kanpur, Jhansi, Varanasi, Patna, Siliguri, Guwahati
  [23.02, 72.60], [21.20, 72.90], [22.72, 75.90], [21.10, 79.05], [21.24, 81.65], [21.47, 83.98], [23.35, 85.30], [22.62, 88.30], [20.30, 85.82], // Ahmedabad, Surat, Indore, Nagpur, Raipur, Sambalpur, Ranchi, Kolkata, Bhubaneswar
  [19.20, 72.98], [18.60, 73.80], [17.45, 78.60], [17.75, 83.22], [16.51, 80.65], [15.35, 75.12], [13.03, 77.55], [13.07, 80.20], // Thane, Pune, Hyderabad, Visakhapatnam, Vijayawada, Hubballi, Bengaluru, Chennai
].map(([lat, lng]) => ({ lat: lat!, lng: lng! }));

function straightKm(a: Spot, b: Spot) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** Joins two encoded road lines. Each point is stored as the step from the one before, so the second line needs a new first step. */
export function joinPaths(first: string, second: string): string {
  const read = (path: string, count = Infinity) => {
    let at = 0, points = 0, lat = 0, lng = 0;
    const next = () => {
      let result = 0, shift = 0, byte: number;
      do { byte = path.charCodeAt(at++) - 63; result += (byte & 31) * 2 ** shift; shift += 5; } while (byte >= 32);
      return result % 2 ? -(result + 1) / 2 : result / 2;
    };
    while (at < path.length && points++ < count) { lat += next(); lng += next(); }
    return { lat, lng, at };
  };
  const write = (step: number) => {
    let value = step < 0 ? -step * 2 - 1 : step * 2, out = '';
    while (value >= 32) { out += String.fromCharCode((value % 32) + 32 + 63); value = Math.floor(value / 32); }
    return out + String.fromCharCode(value + 63);
  };
  const end = read(first), start = read(second, 1);
  return first + write(start.lat - end.lat) + write(start.lng - end.lng) + second.slice(start.at);
}

/** Valhalla, an open-source routing engine with a truck mode. It avoids roads marked as closed to trucks. */
export function createValhallaRouter(baseUrl: string): TruckRouter {
  const url = `${baseUrl.replace(/\/$/, '')}/route`;
  const direct: TruckRouter = async (from, to) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        locations: [from, to].map(({ lat, lng }) => ({ lat, lon: lng })),
        costing: 'truck', units: 'kilometers', directions_type: 'none',
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code = (body as { error_code?: number } | null)?.error_code;
      if (code && NO_ROAD.includes(code)) return null;
      throw new Error(`Truck routing failed with status ${response.status}, code ${code ?? 'none'}`);
    }
    const { trip } = Reply.parse(body);
    return { km: Math.round(trip.summary.length * 10) / 10, minutes: Math.round(trip.summary.time / 60), path: trip.legs[0]!.shape };
  };
  return async (from, to) => {
    // A little under the limit, because the service moves each spot to the nearest road.
    const fits = (a: Spot, b: Spot) => straightKm(a, b) < LONGEST_KM - 20;
    if (fits(from, to)) return direct(from, to);
    const hubs = HUBS.filter((h) => fits(from, h) && fits(h, to))
      .sort((a, b) => straightKm(from, a) + straightKm(a, to) - straightKm(from, b) - straightKm(b, to)).slice(0, 2);
    const routes = await Promise.all(hubs.map(async (hub) => {
      const [a, b] = await Promise.all([direct(from, hub), direct(hub, to)]);
      return a && b ? { km: Math.round((a.km + b.km) * 10) / 10, minutes: a.minutes + b.minutes, path: joinPaths(a.path, b.path) } : null;
    }));
    return routes.filter((r) => r !== null).sort((a, b) => a.minutes - b.minutes)[0] ?? null;
  };
}
