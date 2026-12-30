// The 30 routes of the sample loads in demo-loads.ts, three for each load owner. All addresses are made up.
// Their truck roads are kept in demo-roads.json, so the demo does not ask the public routing service for them at every start.
// After changing a route, run: npx tsx demo/demo-routes.ts
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { decodePath } from '../src/wheels/services/road.service.ts';
import { createValhallaRouter, type Spot, type TruckRoute } from '../src/wheels/services/truck-route.service.ts';

export type Place = [town: string, address: string, lat: number, lng: number];
const from = (town: string, site: string, lat: number, lng: number): Place => [town, `Sample ${site}, ${town.split(',')[0]}`, lat, lng];
export const ROUTES: [pickup: Place, dropoff: Place][] = [
  // Steel
  [from('Rourkela, Odisha', 'steel plant, Gate 2', 22.26, 84.85), from('Paradip, Odisha', 'port yard, Gate 5', 20.27, 86.67)],
  [from('Dhanbad, Jharkhand', 'rail siding, Gate 1', 23.80, 86.43), from('Rourkela, Odisha', 'steel plant, Gate 4', 22.26, 84.85)],
  [from('Jamshedpur, Jharkhand', 'rolling mill, Gate 3', 22.80, 86.20), from('Kolkata, West Bengal', 'steel stockyard, Plot 8', 22.57, 88.36)],
  // Power
  [from('Korba, Chhattisgarh', 'coal mine, Gate 1', 22.36, 82.73), from('Raipur, Chhattisgarh', 'power plant, Gate 2', 21.25, 81.63)],
  [from('Singrauli, Madhya Pradesh', 'coal mine, Gate 6', 24.20, 82.67), from('Varanasi, Uttar Pradesh', 'boiler yard, Gate 1', 25.32, 82.97)],
  [from('Talcher, Odisha', 'coal mine, Gate 4', 20.95, 85.23), from('Visakhapatnam, Andhra Pradesh', 'power plant, Gate 3', 17.69, 83.22)],
  // Cement
  [from('Udaipur, Rajasthan', 'cement plant, Gate 1', 24.59, 73.71), from('Ahmedabad, Gujarat', 'cement depot, Plot 21', 23.02, 72.57)],
  [from('Kota, Rajasthan', 'stone yard, Shed 4', 25.21, 75.86), from('Delhi', 'building depot, Plot 9', 28.61, 77.21)],
  [from('Jodhpur, Rajasthan', 'mineral yard, Gate 2', 26.24, 73.02), from('Jaipur, Rajasthan', 'cement plant, Gate 3', 26.91, 75.79)],
  // Food grains
  [from('Ludhiana, Punjab', 'grain market, Shed 12', 30.90, 75.86), from('Delhi', 'flour mill, Gate 1', 28.61, 77.21)],
  [from('Panipat, Haryana', 'grain silo, Gate 2', 29.39, 76.96), from('Jaipur, Rajasthan', 'food warehouse, Dock 5', 26.91, 75.79)],
  [from('Ludhiana, Punjab', 'food park, Dock 3', 30.90, 75.86), from('Kandla, Gujarat', 'port shed, Gate 7', 23.03, 70.22)],
  // Fertiliser and chemicals
  [from('Kandla, Gujarat', 'port tank yard, Gate 2', 23.03, 70.22), from('Indore, Madhya Pradesh', 'fertiliser depot, Plot 14', 22.72, 75.86)],
  [from('Vadodara, Gujarat', 'chemical plant, Gate 5', 22.31, 73.18), from('Mumbai, Maharashtra', 'chemical store, Plot 30', 19.08, 72.88)],
  [from('Mundra, Gujarat', 'port shed, Gate 4', 22.84, 69.72), from('Jodhpur, Rajasthan', 'fertiliser depot, Plot 6', 26.24, 73.02)],
  // Food and household goods
  [from('Navi Mumbai, Maharashtra', 'warehouse, Dock 8', 19.03, 73.03), from('Pune, Maharashtra', 'goods depot, Dock 2', 18.52, 73.86)],
  [from('Nashik, Maharashtra', 'farm market, Shed 7', 20.00, 73.79), from('Mumbai, Maharashtra', 'wholesale market, Gate 3', 19.08, 72.88)],
  [from('Navi Mumbai, Maharashtra', 'cold store, Dock 1', 19.03, 73.03), from('Hyderabad, Telangana', 'goods depot, Dock 6', 17.39, 78.49)],
  // Building material
  [from('Ballari, Karnataka', 'mineral yard, Gate 3', 15.14, 76.92), from('Krishnapatnam, Andhra Pradesh', 'port yard, Gate 1', 14.25, 80.12)],
  [from('Bengaluru, Karnataka', 'tile store, Shed 5', 12.97, 77.59), from('Chennai, Tamil Nadu', 'building depot, Plot 17', 13.08, 80.27)],
  [from('Hubballi, Karnataka', 'stone yard, Gate 2', 15.36, 75.12), from('Mangaluru, Karnataka', 'port yard, Gate 4', 12.91, 74.86)],
  // Textiles and machines
  [from('Coimbatore, Tamil Nadu', 'spinning mill, Gate 1', 11.02, 76.96), from('Chennai, Tamil Nadu', 'export warehouse, Dock 9', 13.08, 80.27)],
  [from('Salem, Tamil Nadu', 'factory, Gate 6', 11.66, 78.15), from('Kochi, Kerala', 'port warehouse, Dock 4', 9.93, 76.27)],
  [from('Thoothukudi, Tamil Nadu', 'port shed, Gate 2', 8.76, 78.13), from('Coimbatore, Tamil Nadu', 'cotton store, Shed 3', 11.02, 76.96)],
  // Port cargo
  [from('Visakhapatnam, Andhra Pradesh', 'port yard, Gate 6', 17.69, 83.22), from('Hyderabad, Telangana', 'industrial store, Plot 25', 17.39, 78.49)],
  [from('Vijayawada, Andhra Pradesh', 'rice mill, Gate 1', 16.51, 80.65), from('Chennai, Tamil Nadu', 'port shed, Gate 8', 13.08, 80.27)],
  [from('Krishnapatnam, Andhra Pradesh', 'port yard, Gate 2', 14.25, 80.12), from('Bengaluru, Karnataka', 'edible oil depot, Plot 11', 12.97, 77.59)],
  // Tea, jute and mixed goods
  [from('Guwahati, Assam', 'tea warehouse, Dock 2', 26.14, 91.74), from('Siliguri, West Bengal', 'tea auction store, Shed 1', 26.73, 88.40)],
  [from('Kolkata, West Bengal', 'jute mill, Gate 2', 22.57, 88.36), from('Patna, Bihar', 'goods depot, Dock 7', 25.59, 85.14)],
  [from('Haldia, West Bengal', 'port yard, Gate 3', 22.06, 88.07), from('Durgapur, West Bengal', 'industrial store, Plot 4', 23.52, 87.31)],
];
export const routeKey = ([a, b]: [Place, Place]) => `${a[2]},${a[3]}>${b[2]},${b[3]}`;
const FILE = new URL('./demo-roads.json', import.meta.url);
export const roads = (): Record<string, TruckRoute> => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {});

/** Drops the points that bend the line by less than about 100 m. */
function simplify(points: Spot[], keep = 0.001): Spot[] {
  const kept = new Uint8Array(points.length);
  kept[0] = kept[points.length - 1] = 1;
  const parts = [[0, points.length - 1]];
  while (parts.length) {
    const [a, b] = parts.pop() as [number, number];
    const p = points[a]!, q = points[b]!, dx = q.lng - p.lng, dy = q.lat - p.lat;
    let far = 0, at = 0;
    for (let i = a + 1; i < b; i++) {
      const x = points[i]!.lng - p.lng, y = points[i]!.lat - p.lat;
      const along = Math.max(0, Math.min(1, (x * dx + y * dy) / (dx * dx + dy * dy || 1)));
      const off = Math.hypot(x - along * dx, y - along * dy);
      if (off > far) { far = off; at = i; }
    }
    if (far > keep) { kept[at] = 1; parts.push([a, at], [at, b]); }
  }
  return points.filter((_, i) => kept[i]);
}
/** The reverse of decodePath. */
function encode(points: Spot[]): string {
  let out = '', lat = 0, lng = 0;
  const write = (step: number) => {
    let value = step < 0 ? ~(step << 1) : step << 1;
    while (value >= 32) { out += String.fromCharCode(((value & 31) | 32) + 63); value >>>= 5; }
    out += String.fromCharCode(value + 63);
  };
  for (const p of points) {
    const y = Math.round(p.lat * 1e6), x = Math.round(p.lng * 1e6);
    write(y - lat); write(x - lng);
    lat = y; lng = x;
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const router = createValhallaRouter('https://valhalla1.openstreetmap.de');
  const old = roads(), saved: Record<string, TruckRoute> = {};
  for (const route of ROUTES) {
    const [a, b] = route, name = routeKey(route);
    try {
      const road = old[name] ?? await router({ lat: a[2], lng: a[3] }, { lat: b[2], lng: b[3] });
      if (!road) throw new Error('no road');
      if (!old[name]) {
        road.path = encode(simplify(decodePath(road.path)));
        await new Promise((r) => setTimeout(r, 1200)); // The public service asks for about one request a second.
      }
      saved[name] = road;
      console.log(a[0], '>', b[0], road.km, 'km', decodePath(road.path).length, 'points');
    } catch (e) { console.warn('FAILED', a[0], '>', b[0], (e as Error).message); }
    writeFileSync(FILE, `${JSON.stringify(saved, null, 1)}\n`);
  }
}
