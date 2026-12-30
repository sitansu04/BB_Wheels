import { z } from 'zod';
import type { Spot } from './truck-route.service.ts';

export interface Place extends Spot {
  /** What people look for in the list, e.g. "Paradip Port". */
  title: string;
  /** Where it is, to tell apart places with the same name. */
  detail: string;
  /** Town and state, e.g. "Paradip, Odisha". */
  town: string;
  address: string;
}
/** Suggests places in India while someone types. With `near`, the centre of a town, only places in and around it. Throws if the service fails. */
export type PlaceSearch = (query: string, kind: 'town' | 'address', near: Spot | null) => Promise<Place[]>;

const part = z.string().trim().nullish();
const Reply = z.object({
  features: z.array(z.object({
    geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]) }),
    properties: z.object({
      name: part, housenumber: part, street: part, locality: part, district: part, city: part, county: part, state: part, postcode: part, countrycode: part,
    }),
  })),
});
/** Leaves out empty parts and repeats. */
const join = (...parts: (string | null | undefined)[]) =>
  parts.filter((p, i): p is string => Boolean(p) && parts.findIndex((q) => q?.toLowerCase() === p!.toLowerCase()) === i).join(', ');

/** About 45 km each way, which takes in a big city and the industrial areas around it. */
const AROUND = 0.4;
function boxAround({ lat, lng }: Spot) {
  const wide = AROUND / Math.cos((lat * Math.PI) / 180);
  return [lng - wide, lat - AROUND, lng + wide, lat + AROUND].map((n) => n.toFixed(4)).join(',');
}

/** Photon, an open-source search on OpenStreetMap data that is made for suggestions. */
export function createPhotonSearch(baseUrl: string): PlaceSearch {
  const url = `${baseUrl.replace(/\/$/, '')}/api/`;
  return async (query, kind, near) => {
    const params = new URLSearchParams({ q: query, lang: 'en', limit: '8', bbox: near ? boxAround(near) : '68,6,97.5,37.5', countrycode: 'IN' });
    if (kind === 'town') for (const layer of ['city', 'district', 'locality']) params.append('layer', layer);
    if (near) { params.set('lat', String(near.lat)); params.set('lon', String(near.lng)); }
    const response = await fetch(`${url}?${params}`, { signal: AbortSignal.timeout(6_000) });
    if (!response.ok) throw new Error(`Place search failed with status ${response.status}`);
    const found = Reply.parse(await response.json()).features.flatMap(({ geometry, properties: p }): Place[] => {
      const [lng, lat] = geometry.coordinates;
      const title = p.name || join([p.housenumber, p.street].filter(Boolean).join(' '));
      if (p.countrycode !== 'IN' || !title) return [];
      const town = kind === 'town' ? join(title, p.state) : join(p.city || p.county || p.district || title, p.state);
      const street = [p.housenumber, p.street].filter(Boolean).join(' ');
      return [{
        lat, lng, title, town: town.slice(0, 150),
        detail: kind === 'town' ? join(p.city, p.county, p.state) : join(street, p.locality, p.district, p.city, p.state, p.postcode),
        address: join(title, street, p.locality, p.district, p.city, p.postcode).slice(0, 300),
      }];
    });
    // One road or town is often listed several times.
    return found.filter((a, i) => found.findIndex((b) => b.title === a.title && b.detail === a.detail) === i).slice(0, 6);
  };
}
