import type { Row } from '../../models/query.ts';

export type DriverStatus = 'WAITING' | 'ON_THE_WAY' | 'ENDED';
/** For the load owner and the transporter of the trip. */
export const driverView = (d: Row) => ({ id: d.id, pass_id: d.pass_id, name: d.driver_name, truck_number: d.truck_number, lat: d.lat, lng: d.lng, accuracy_m: d.accuracy_m, seen_at: d.seen_at });
/** For the driver's phone. Whoever has the link sees this, so it has towns only and no addresses or prices. */
export const driverTripView = (d: Row, booking: Row, status: DriverStatus) => ({
  status, name: d.driver_name, truck_number: d.truck_number, material: booking.material, pickup: booking.pickup, dropoff: booking.dropoff,
  transporter: booking.carrier_name, load_owner: booking.shipper_name, seen_at: d.seen_at,
});
