import { now, run, runOne, type Db, type Row } from '../../models/query.ts';

const VISIBLE = 'id, payee_id, owner_id, holder, last4, ifsc, bank_name, status, note, proof_name, is_primary, created_at';

/** Bank accounts of transporters, loading contractors and workers. A payee can have several, and one verified account gets the payments. */
export const payAccountModel = (db: Db) => ({
  /** Without the full account number. */
  ofOwner: (ownerId: string): Promise<Row[]> => run(db.from('pay_accounts').select(VISIBLE).eq('owner_id', ownerId).order('created_at', { ascending: true })),
  ofPayee: (payeeId: string): Promise<Row[]> => run(db.from('pay_accounts').select(VISIBLE).eq('payee_id', payeeId)),
  find: (id: string) => runOne(db.from('pay_accounts').select(VISIBLE).eq('id', id).maybeSingle()),

  // Used only by the payment service.
  /** The account that gets the payments, with its full number. */
  payable: (payeeId: string) => runOne(db.from('pay_accounts').select('*').eq('payee_id', payeeId).eq('is_primary', true).maybeSingle()),
  /** Accounts a person must check, with their full numbers so they can be compared with the uploaded proof. */
  inReview: (): Promise<Row[]> => run(db.from('pay_accounts').select('*').eq('status', 'REVIEW').order('created_at', { ascending: true })),
  add: (account: Row): Promise<Row> => run(db.from('pay_accounts').insert(account).select().single()),
  /** Null if the account is no longer waiting for a decision. */
  decide: (id: string, changes: Row) => runOne(db.from('pay_accounts').update({ ...changes, checked_at: now() }).eq('id', id).eq('status', 'REVIEW').select().maybeSingle()),
  setProof: (id: string, owner: string, proof_name: string) =>
    runOne(db.from('pay_accounts').update({ proof_name }).eq('id', id).eq('owner_id', owner).eq('status', 'REVIEW').select().maybeSingle()),
  /** Sends the payee's future payments to this account. */
  use: (id: string, owner: string): Promise<Row> => run(db.rpc('use_pay_account', { p_account_id: id, p_owner_id: owner }).single()) as Promise<Row>,
  remove: (id: string, owner: string) => run(db.from('pay_accounts').delete().eq('id', id).eq('owner_id', owner)),
});
