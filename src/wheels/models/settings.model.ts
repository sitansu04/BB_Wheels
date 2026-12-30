import { run, type Db, type Row } from '../../models/query.ts';

export interface FreightSettings {
  allow_edit: boolean; allow_offers: boolean; release_days: number; fee_per_tonne: number;
  /** Clean trips are paid this many days after delivery. */
  pay_days: number;
  /** The share of loaded trucks picked for a surprise second weighing. */
  reweigh_percent: number;
}
/** Rules an administrator sets for everyone. Always one row. */
export const settingsModel = (db: Db) => ({
  async get(): Promise<FreightSettings> {
    const s = await run(db.from('freight_settings').select('*').eq('id', true).single()) as Row;
    return {
      allow_edit: s.allow_edit, allow_offers: s.allow_offers, release_days: s.release_days, fee_per_tonne: Number(s.fee_per_tonne),
      pay_days: s.pay_days, reweigh_percent: s.reweigh_percent,
    };
  },
  update: (settings: Partial<FreightSettings>) => run(db.from('freight_settings').update(settings).eq('id', true)),
});
