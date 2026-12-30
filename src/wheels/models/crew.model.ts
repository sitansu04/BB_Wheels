import { errorCode, run, runOne, type Db, type Row } from '../../models/query.ts';

/** Who loads the trucks: a contractor's machine, or a gang of workers. */
export const crewModel = (db: Db) => ({
  of: (shipper: string): Promise<Row[]> => run(db.from('freight_crews').select('*').eq('shipper_id', shipper).eq('active', true).order('created_at', { ascending: true })),
  find: (id: string) => runOne(db.from('freight_crews').select('*').eq('id', id).maybeSingle()),
  byCode: (shipper: string, code: string) => runOne(db.from('freight_crews').select('*').eq('shipper_id', shipper).eq('code', code).eq('active', true).maybeSingle()),
  create: (crew: Row): Promise<Row> => run(db.from('freight_crews').insert(crew).select().single()),
  switchOff: (id: string, shipper: string) => runOne(db.from('freight_crews').update({ active: false }).eq('id', id).eq('shipper_id', shipper).eq('active', true).select().maybeSingle()),

  workersOf: (shipper: string): Promise<Row[]> => run(db.from('freight_workers').select('*').eq('shipper_id', shipper).eq('active', true).order('created_at', { ascending: true })),
  workerByCard: (shipper: string, card: string) => runOne(db.from('freight_workers').select('*').eq('shipper_id', shipper).eq('card', card).eq('active', true).maybeSingle()),
  addWorker: (worker: Row): Promise<Row> => run(db.from('freight_workers').insert(worker).select().single()),
  switchOffWorker: (id: string, shipper: string) => runOne(db.from('freight_workers').update({ active: false }).eq('id', id).eq('shipper_id', shipper).eq('active', true).select().maybeSingle()),

  /** Only the first card reading of a day counts. Returns false for later ones. */
  async markPresent(worker: Row, day: string): Promise<boolean> {
    try {
      await run(db.from('freight_attendance').insert({ id: `${worker.id}/${day}`, worker_id: worker.id, crew_id: worker.crew_id, day }));
      return true;
    } catch (e) {
      if (errorCode(e) === '23505') return false;
      throw e;
    }
  },
  /** Workers whose card was read that day, before `until`. */
  async present(crewId: string, day: string, until: string): Promise<Row[]> {
    const [cards, workers] = await Promise.all([
      run(db.from('freight_attendance').select('*').eq('crew_id', crewId).eq('day', day)) as Promise<Row[]>,
      run(db.from('freight_workers').select('*').eq('crew_id', crewId).order('created_at', { ascending: true })) as Promise<Row[]>,
    ]);
    const here = new Set(cards.filter((c) => Date.parse(c.at) <= Date.parse(until)).map((c) => c.worker_id));
    return workers.filter((w) => here.has(w.id));
  },
});
