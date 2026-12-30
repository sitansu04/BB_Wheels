import { randomInt } from 'node:crypto';
import { HttpError } from '../middleware/errors.ts';
import { accountModel } from '../models/account.model.ts';
import { profileModel } from '../models/profile.model.ts';
import { errorCode, type Db, type Row } from '../models/query.ts';
import { hashPassword, passwordMatches } from '../utils/secret.ts';
import type { SendText } from './alert.service.ts';

export interface OtpOptions {
  /** Sends the code by SMS. Without it, and without a fixed code, mobile login is off. */
  sendText: SendText | null;
  /** Demo only: every phone gets this code and no SMS is sent. */
  fixedCode?: string;
}
const WAIT_SECONDS = 55;

export function signInService(db: Db, { sendText, fixedCode }: OtpOptions) {
  const accounts = accountModel(db);
  return {
    async withPassword(email: string, password: string): Promise<string> {
      const account = await accounts.byEmail(email);
      if (!await passwordMatches(password, account?.password_hash ?? null)) throw new HttpError(401, 'The email or password is wrong.', 'wrong_login');
      return accounts.startSession(account!.id);
    },
    async sendCode(phone: string) {
      if (!sendText && !fixedCode) throw new HttpError(503, 'Mobile login is not set up yet. Log in with email and password.', 'otp_off');
      const last = await accounts.lastCode(phone);
      if (last && !fixedCode && Date.now() - Date.parse(last.sent_at) < WAIT_SECONDS * 1000) throw new HttpError(429, 'Wait a minute before asking for a new code.', 'too_soon');
      const code = fixedCode ?? String(randomInt(0, 1_000_000)).padStart(6, '0');
      await accounts.saveCode(phone, code);
      if (!fixedCode) await sendText!(`+${phone}`, `${code} is your BB Wheels login code. It works for 5 minutes. Do not share it.`);
    },
    /** A new number gets a transporter account that still needs its company details. */
    async withCode(phone: string, code: string): Promise<string> {
      if (!await accounts.useCode(phone, code)) throw new HttpError(401, 'This code is wrong or has expired. Check it, or ask for a new one.', 'wrong_code');
      const known = await accounts.byPhone(phone);
      if (known) return accounts.startSession(known.id);
      return db.transaction(async (tx) => {
        const { id } = await accountModel(tx).create({ phone });
        await profileModel(tx).save({ id, role: 'vendor', full_name: 'New transporter', company_name: 'New transporter', email: '', state: '', city: '', verified: false });
        return accountModel(tx).startSession(id);
      });
    },
    /** Makes the account and its company profile together, or neither. */
    async register(password: string, profile: Row): Promise<string> {
      const password_hash = await hashPassword(password);
      return db.transaction(async (tx) => {
        const { id } = await accountModel(tx).create({ email: profile.email, password_hash }).catch((e) => {
          throw errorCode(e) === '23505' ? new HttpError(409, 'An account with this email already exists. Please log in instead.', 'already_registered') : e;
        });
        await profileModel(tx).save({ id, ...profile, verified: false });
        return accountModel(tx).startSession(id);
      });
    },
  };
}
