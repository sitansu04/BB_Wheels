import { now, run, runOne, type Db, type Row } from './query.ts';

const FOR_LOGIN = 'id, role, full_name, company_name, email, state, verified, gstin, kyc_submitted_at, kyc_rejection_reason';
const FOR_ORDER = 'id, role, full_name, company_name, gstin, pan, phone, email, state, city, pin_code';

/** Companies and administrators. */
export const profileModel = (db: Db) => ({
  forLogin: (id: string) => runOne(db.from('profiles').select(FOR_LOGIN).eq('id', id).maybeSingle()),
  forOrder: async (id: string | null) => (id ? runOne(db.from('profiles').select(FOR_ORDER).eq('id', id).maybeSingle()) : null),
  find: (id: string) => runOne(db.from('profiles').select('*').eq('id', id).maybeSingle()),
  all: (): Promise<Row[]> => run(db.from('profiles').select('*').order('created_at', { ascending: false })),
  approved: (): Promise<Row[]> => run(db.from('profiles').select('id, role, gstin').eq('verified', true)),
  approvedWithGstin: (gstin: string): Promise<Row[]> => run(db.from('profiles').select('id').eq('gstin', gstin).eq('verified', true)),
  forKyc: (id: string): Promise<Row> => run(db.from('profiles').select('company_name, gstin, pan, state, city, kyc_rejection_reason, kyc_submitted_at').eq('id', id).single()),
  phone: async (id: string): Promise<string | null> => (await run(db.from('profiles').select('phone').eq('id', id).single()) as Row).phone,
  capacity: async (id: string): Promise<number | null> => {
    const { max_capacity_tonnes: max } = await run(db.from('profiles').select('max_capacity_tonnes').eq('id', id).single()) as Row;
    return max === null ? null : Number(max);
  },
  save: (profile: Row) => run(db.from('profiles').upsert({ ...profile, updated_at: now() }, { onConflict: 'id' })),
  setCapacity: (id: string, tonnes: number) => run(db.from('profiles').update({ max_capacity_tonnes: tonnes }).eq('id', id)),
  update: (id: string, changes: Row): Promise<Row> => run(db.from('profiles').update({ ...changes, updated_at: now() }).eq('id', id).select().single()),
  /** Null if the company has been approved in the meantime. */
  updateUnapproved: (id: string, changes: Row) =>
    runOne(db.from('profiles').update({ ...changes, updated_at: now() }).eq('id', id).eq('verified', false).select().maybeSingle()),
  /** Only if nothing was submitted again since `submittedAt`. */
  updateSubmitted: (id: string, submittedAt: string, changes: Row) =>
    runOne(db.from('profiles').update({ ...changes, updated_at: now() }).eq('id', id).eq('kyc_submitted_at', submittedAt).select().maybeSingle()),
  updateUnapprovedSubmitted: (id: string, submittedAt: string, changes: Row) =>
    run(db.from('profiles').update({ ...changes, updated_at: now() }).eq('id', id).eq('verified', false).eq('kyc_submitted_at', submittedAt)),
  updateForGstin: (id: string, gstin: string, changes: Row) => run(db.from('profiles').update(changes).eq('id', id).eq('gstin', gstin)),
  remove: (id: string) => run(db.from('profiles').delete().eq('id', id)),
});
