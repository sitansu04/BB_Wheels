import { run, runOne, type Db, type Row } from '../../models/query.ts';

const newest = { ascending: false };
export const loadModel = (db: Db) => ({
  open: (today: string): Promise<Row[]> => run(db.from('freight_loads').select('*').eq('is_open', true).gte('ready_date', today).order('created_at', newest)),
  allOpen: (): Promise<Row[]> => run(db.from('freight_loads').select('*').eq('is_open', true)),
  ofShipper: (id: string): Promise<Row[]> => run(db.from('freight_loads').select('*').eq('shipper_id', id).order('created_at', newest)),
  find: (id: string) => runOne(db.from('freight_loads').select('*').eq('id', id).maybeSingle()),
  create: (load: Row): Promise<Row> => run(db.from('freight_loads').insert(load).select().single()),
  /** Edits a load, or removes it when `fields` is null. The database refuses once there is a booking. */
  change: (id: string, shipper: string, fields: object | null): Promise<Row> =>
    run(db.rpc('change_freight', { p_load_id: id, p_shipper_id: shipper, p_fields: fields }).single()) as Promise<Row>,
  /** Null if the load was changed since `version`. */
  setReadyDate: (id: string, version: number, ready_date: string) =>
    runOne(db.from('freight_loads').update({ ready_date, version: version + 1 }).eq('id', id).eq('version', version).select().maybeSingle()),

  /** Matching the version drops a route worked out for places that have since been edited. */
  async saveRoad(load: Row, road: { km: number; minutes: number; path: string }): Promise<boolean> {
    const saved = await runOne(db.from('freight_loads').update({ road_km: road.km, road_minutes: road.minutes }).eq('id', load.id).eq('version', load.version).select('id').maybeSingle());
    if (saved) await run(db.from('freight_paths').upsert({ load_id: load.id, path: road.path }, { onConflict: 'load_id' }));
    return saved !== null;
  },
  path: async (id: string): Promise<string | null> => (await runOne(db.from('freight_paths').select('path').eq('load_id', id).maybeSingle()))?.path ?? null,
});
