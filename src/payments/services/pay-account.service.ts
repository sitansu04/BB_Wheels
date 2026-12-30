import { inBackground } from '../../utils/background.ts';
import { HttpError } from '../../middleware/errors.ts';
import { errorCode, type Db, type Row } from '../../models/query.ts';
import type { Notify } from '../../services/alert.service.ts';
import { normalizeName } from '../../services/kyc.service.ts';
import { logModel } from '../../wheels/models/pass.model.ts';
import { payAccountModel } from '../models/pay-account.model.ts';
import { tripPaymentModel } from '../models/trip-payment.model.ts';
import type { BankLookup, BankRecord } from './bank-lookup.service.ts';

const MOST = 5;
const REJECTED: Record<string, string> = {
  INVALID_ACCOUNT_FAIL: 'The bank has no such account. Check the account number and add it again.',
  INVALID_IFSC_FAIL: 'The bank does not know this IFSC. Check it and add the account again.',
  ACCOUNT_BLOCKED: 'The bank says this account is blocked. Use another account.',
  NRE_ACCOUNT_FAIL: 'NRE accounts cannot receive these payments. Use another account.',
  FRAUD_ACCOUNT: 'This account cannot be used. Use another account.',
};

/** What the bank's answer means for an account that must belong to `name`. */
export function decideAccount(name: string, record: BankRecord): Row {
  const about = { bank_name: record.bankName, name_at_bank: record.nameAtBank };
  if (record.result === 'INVALID') return { ...about, status: 'REJECTED', note: REJECTED[record.code] ?? 'The bank did not accept this account. Check the details and add it again.' };
  if (record.result === 'VALID' && record.nameAtBank && (record.nameMatches || normalizeName(record.nameAtBank) === normalizeName(name))) {
    return { ...about, status: 'VERIFIED', note: null, checked_by: 'Bank check' };
  }
  return record.result === 'VALID'
    ? { ...about, note: 'The name at the bank is different. Upload a cancelled cheque or the first page of the passbook, and our team will check it.' }
    : { ...about, note: WAITING };
}
const WAITING = 'The bank could not be asked automatically. Upload a cancelled cheque or the first page of the passbook, and our team will check it.';

/** Adds, checks and chooses the bank accounts that trip payments go to. */
export function payAccountService(db: Db, lookup: BankLookup | null, notify: Notify, payNow: () => Promise<void>) {
  const accounts = payAccountModel(db), payments = tripPaymentModel(db), log = logModel(db);
  const gone = () => new HttpError(404, 'Account not found. Refresh and try again.', 'not_found');
  const about = (a: Row) => ({ name: a.holder, last4: a.last4 });
  const note = (a: Row, actor: string, action: string) => log.add({ company_id: a.owner_id, actor, action, details: { account: a.id, payee: a.payee_id, holder: a.holder, last4: a.last4 } });

  async function use(id: string, owner: string, actor: string) {
    const account = await accounts.use(id, owner).catch((e) => { throw errorCode(e) === 'BB409' ? new HttpError(409, 'Only a verified account can be used for payments.', 'not_verified') : errorCode(e) === 'BB404' ? gone() : e; });
    await note(account, actor, 'BANK_ACCOUNT_USED');
    await notify([owner], 'Payments to {name} now go to the account ending in {last4}. If this was not you, contact BB Wheels now.', about(account));
    // Failed payments are tried again as new transfers, now to this account.
    for (const failed of await payments.failedOf(account.payee_id)) await payments.move(failed, { status: 'WAITING', attempt: failed.attempt + 1 });
    inBackground(payNow());
  }
  /** The first verified account of a payee is used at once. */
  async function afterVerified(account: Row, actor: string) {
    if (!(await accounts.ofPayee(account.payee_id)).some((a) => a.is_primary)) await use(account.id, account.owner_id, actor);
  }

  return {
    use,
    /** `payee_name` is the registered name, looked up by the backend. The account must be in that name. */
    async add(input: { owner_id: string; payee_id: string; payee_name: string; account_number: string; ifsc: string }, company: string) {
      const { payee_name: holder, ...account } = input;
      if ((await accounts.ofPayee(account.payee_id)).length >= MOST) throw new HttpError(409, 'You can keep up to 5 accounts here. Remove one first.', 'too_many');
      const added = await accounts.add({ ...account, holder, note: WAITING }).catch((e) => { throw errorCode(e) === '23505' ? new HttpError(409, 'This account is already added.', 'already_added') : e; });
      await note(added, company, 'BANK_ACCOUNT_ADDED');
      await notify([added.owner_id], 'A bank account for {name} was added, ending in {last4}. If this was not you, contact BB Wheels now.', about(added));
      const answer = lookup && await lookup({ accountNumber: account.account_number, ifsc: account.ifsc, name: holder })
        .catch((e) => { console.error('Bank account check failed for account', added.id, e instanceof Error ? e.message : e); return null; });
      if (!answer) return;
      const { status = 'REVIEW', ...changes } = decideAccount(holder, answer);
      const checked = await accounts.decide(added.id, { ...changes, status });
      if (!checked || status === 'REVIEW') return;
      await note(checked, 'Bank check', status === 'VERIFIED' ? 'BANK_ACCOUNT_VERIFIED' : 'BANK_ACCOUNT_REJECTED');
      if (status === 'VERIFIED') await afterVerified(checked, company);
    },
    async setProof(id: string, owner: string, name: string) {
      if (!await accounts.setProof(id, owner, name)) throw gone();
    },
    async remove(id: string, owner: string, company: string) {
      const account = await accounts.find(id);
      if (!account || account.owner_id !== owner) throw gone();
      if (account.is_primary && (await accounts.ofPayee(account.payee_id)).some((a) => a.id !== id && a.status === 'VERIFIED')) {
        throw new HttpError(409, 'Payments go to this account. Choose another account for payments first.', 'in_use');
      }
      await accounts.remove(id, owner);
      await note(account, company, 'BANK_ACCOUNT_REMOVED');
      await notify([owner], 'The bank account for {name} ending in {last4} was removed. If this was not you, contact BB Wheels now.', about(account));
    },
    inReview: accounts.inReview,
    /** An administrator compared the account with the uploaded proof. */
    async decide(id: string, admin: string, approve: boolean, reason: string | null) {
      const account = await accounts.find(id);
      if (!account || account.status !== 'REVIEW') throw new HttpError(409, 'This account is not waiting for a check any more.', 'already_checked');
      if (approve && !account.proof_name) throw new HttpError(409, 'No proof has been uploaded yet.', 'proof_missing');
      const checked = await accounts.decide(id, { status: approve ? 'VERIFIED' : 'REJECTED', note: approve ? null : reason, checked_by: admin });
      if (!checked) throw new HttpError(409, 'This account is not waiting for a check any more.', 'already_checked');
      await note(checked, admin, approve ? 'BANK_ACCOUNT_VERIFIED' : 'BANK_ACCOUNT_REJECTED');
      await notify([checked.owner_id], approve ? 'The bank account for {name} ending in {last4} is verified.' : 'The bank account for {name} ending in {last4} was not accepted: {reason}', { ...about(checked), reason: reason ?? '' });
      if (approve) await afterVerified(checked, admin);
    },
  };
}
