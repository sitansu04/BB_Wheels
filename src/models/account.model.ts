import { hash, newSecret } from '../utils/secret.ts';
import { now, run, runOne, type Db, type Row } from './query.ts';

const SESSION_DAYS = 30, CODE_MINUTES = 5, TRIES = 5;
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

/** Sign-in accounts, sessions and one-time codes. */
export const accountModel = (db: Db) => ({
  byEmail: (email: string) => runOne(db.from('accounts').select('*').eq('email', email).maybeSingle()),
  byPhone: (phone: string) => runOne(db.from('accounts').select('*').eq('phone', phone).maybeSingle()),
  create: (account: { email?: string; phone?: string; password_hash?: string }): Promise<Row> => run(db.from('accounts').insert(account).select().single()),

  /** Returns the key for the browser. Only its hash is kept. */
  async startSession(account_id: string): Promise<string> {
    const token = newSecret();
    await run(db.from('sessions').delete().eq('account_id', account_id).lte('expires_at', now()));
    await run(db.from('sessions').insert({ id: hash(token), account_id, expires_at: later(SESSION_DAYS * 24 * 60) }));
    return token;
  },
  async bySession(token: string): Promise<Row | null> {
    const session = await runOne(db.from('sessions').select('account_id').eq('id', hash(token)).gte('expires_at', now()).maybeSingle());
    return session && runOne(db.from('accounts').select('id, phone').eq('id', session.account_id).maybeSingle());
  },
  endSession: (token: string) => run(db.from('sessions').delete().eq('id', hash(token))),

  lastCode: (phone: string) => runOne(db.from('login_codes').select('sent_at').eq('phone', phone).maybeSingle()),
  saveCode: (phone: string, code: string) =>
    run(db.from('login_codes').upsert({ phone, code_hash: hash(`${phone}:${code}`), tries: 0, sent_at: now(), expires_at: later(CODE_MINUTES) }, { onConflict: 'phone' })),
  /** Each code works once, for a few minutes and a few tries. */
  async useCode(phone: string, code: string): Promise<boolean> {
    // The try is counted before the code is compared, so guesses sent at the same moment all count.
    const { rows: [saved] } = await db.sql.query('UPDATE public.login_codes SET tries = tries + 1 WHERE phone = $1 AND tries < $2 AND expires_at > NOW() RETURNING code_hash', [phone, TRIES]);
    if (saved?.code_hash !== hash(`${phone}:${code}`)) return false;
    return (await run(db.from('login_codes').delete().eq('phone', phone).eq('code_hash', saved.code_hash).select()) as Row[]).length === 1;
  },
});
