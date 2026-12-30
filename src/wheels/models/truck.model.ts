import { run, runOne, type Db, type Row } from '../../models/query.ts';

export const truckModel = (db: Db) => ({
  of: (carrier: string): Promise<Row[]> => run(db.from('freight_trucks').select('*').eq('carrier_id', carrier).eq('active', true).order('created_at', { ascending: true })),
  find: (id: string) => runOne(db.from('freight_trucks').select('*').eq('id', id).maybeSingle()),
  byTag: (rfid: string) => runOne(db.from('freight_trucks').select('*').eq('rfid', rfid).eq('active', true).maybeSingle()),
  byGpsKey: (hash: string) => runOne(db.from('freight_trucks').select('*').eq('gps_key_hash', hash).eq('active', true).maybeSingle()),
  create: (truck: Row): Promise<Row> => run(db.from('freight_trucks').insert(truck).select().single()),
  switchOff: (id: string, carrier: string) => runOne(db.from('freight_trucks').update({ active: false }).eq('id', id).eq('carrier_id', carrier).eq('active', true).select().maybeSingle()),
});
/** Gate readers, weighbridges and labs. */
export const deviceModel = (db: Db) => ({
  of: (shipper: string): Promise<Row[]> => run(db.from('freight_devices').select('*').eq('shipper_id', shipper).eq('active', true).order('created_at', { ascending: true })),
  byKey: (hash: string) => runOne(db.from('freight_devices').select('*').eq('key_hash', hash).eq('active', true).maybeSingle()),
  create: (device: Row): Promise<Row> => run(db.from('freight_devices').insert(device).select().single()),
  switchOff: (id: string, shipper: string) => runOne(db.from('freight_devices').update({ active: false }).eq('id', id).eq('shipper_id', shipper).eq('active', true).select().maybeSingle()),
});
