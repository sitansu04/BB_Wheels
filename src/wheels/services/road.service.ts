import { inBackground } from '../../utils/background.ts';
import type { Db, Row } from '../../models/query.ts';
import { loadModel } from '../models/load.model.ts';
import type { Spot, TruckRouter } from './truck-route.service.ts';

export const spot = (lat: unknown, lng: unknown): Spot | null => (typeof lat === 'number' && typeof lng === 'number' ? { lat, lng } : null);
export const NO_ROAD = { km: null, minutes: null, path: null };

export function roadService(db: Db, truckRouter: TruckRouter | null) {
  const loads = loadModel(db);
  /** The truck route of a load. Worked out once, then stored. */
  async function ofLoad(load: Row): Promise<{ km: number | null; minutes: number | null; path: string | null }> {
    if (load.road_km !== null) return { km: load.road_km, minutes: load.road_minutes, path: await loads.path(load.id) };
    const from = spot(load.pickup_lat, load.pickup_lng), to = spot(load.dropoff_lat, load.dropoff_lng);
    const road = truckRouter && from && to ? await truckRouter(from, to) : null;
    return road && await loads.saveRoad(load, road) ? road : NO_ROAD;
  }
  return {
    ofLoad,
    /** For a load that is live at once and gets its road distance a moment later. */
    workOut(load: Row) { inBackground(ofLoad(load).catch((e) => console.error('Truck route failed for load', load.id, e))); },
  };
}

/** Points of the routing service's encoded road line. */
export function decodePath(path: string): Spot[] {
  const points: Spot[] = [];
  let i = 0, lat = 0, lng = 0;
  const next = () => {
    let shift = 0, value = 0, byte: number;
    do { byte = path.charCodeAt(i++) - 63; value |= (byte & 31) << shift; shift += 5; } while (byte >= 32);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (i < path.length) { lat += next(); lng += next(); points.push({ lat: lat / 1e6, lng: lng / 1e6 }); }
  return points;
}
/** Straight-line km. Good enough up to a few hundred km. */
export function kmBetween(a: Spot, b: Spot): number {
  const x = (b.lng - a.lng) * Math.cos(((a.lat + b.lat) * Math.PI) / 360), y = b.lat - a.lat;
  return Math.hypot(x, y) * 111.2;
}
/** How far a spot is from the road line, in km. */
export function kmFromRoad(at: Spot, road: Spot[]): number {
  const squash = Math.cos((at.lat * Math.PI) / 180);
  let best = Infinity;
  for (let i = 1; i < road.length; i++) {
    const ax = (road[i - 1]!.lng - at.lng) * squash, ay = road[i - 1]!.lat - at.lat;
    const dx = (road[i]!.lng - at.lng) * squash - ax, dy = road[i]!.lat - at.lat - ay;
    const along = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + along * dx, ay + along * dy));
  }
  return best * 111.2;
}
