import type { NextFunction, Request, Response } from 'express';
import { accountModel } from '../models/account.model.ts';
import { profileModel } from '../models/profile.model.ts';
import type { Db } from '../models/query.ts';
import { currentUserView, type KycStatus } from '../views/profile.view.ts';
import { HttpError } from './errors.ts';

export type Role = 'industry' | 'vendor' | 'admin';

export interface CurrentUser {
  id: string;
  role: Role;
  full_name: string;
  company_name: string;
  email: string;
  state: string;
  verified: boolean;
  kyc_status: KycStatus;
  /** True after a first sign-in by mobile OTP, until the company details are filled in. */
  needs_details: boolean;
}

/** Checks the session key and loads the caller's profile. */
export function authenticate(db: Db) {
  const accounts = accountModel(db), profiles = profileModel(db);
  return async (req: Request, res: Response, next: NextFunction) => {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
    if (!token) throw new HttpError(401, 'Please sign in.', 'unauthenticated');
    const account = await accounts.bySession(token);
    if (!account) {
      throw new HttpError(401, 'Your session has expired. Please sign in again.', 'unauthenticated');
    }
    const profile = await profiles.forLogin(account.id);
    if (!profile) throw new HttpError(403, 'No organization profile exists for this account.', 'no_profile');
    res.locals.user = currentUserView(profile) as unknown as CurrentUser;
    // Confirmed through an OTP. Empty for accounts that sign in with an email.
    res.locals.confirmedPhone = account.phone;
    next();
  };
}

export function currentUser(res: Response): CurrentUser {
  return res.locals.user as CurrentUser;
}

export function requireRole(...roles: Role[]) {
  return (_req: Request, res: Response, next: NextFunction) => {
    if (!roles.includes(currentUser(res).role)) {
      throw new HttpError(403, 'Your account type cannot do this.', 'forbidden');
    }
    next();
  };
}

export function requireApproved(_req: Request, res: Response, next: NextFunction) {
  if (!currentUser(res).verified) {
    throw new HttpError(
      403,
      'Complete your business verification first. You can do this once BB Wheels approves your documents.',
      'not_approved',
    );
  }
  next();
}
