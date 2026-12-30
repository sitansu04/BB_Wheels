import type { Request, Response } from 'express';
import { z } from 'zod';
import { HttpError } from '../middleware/errors.ts';
import { accountModel } from '../models/account.model.ts';
import type { Db } from '../models/query.ts';
import { indianMobile } from '../services/alert.service.ts';
import { signInService, type OtpOptions } from '../services/sign-in.service.ts';
import { findTaxIdProblem } from '../utils/gst.ts';
import { amount, text } from '../utils/input.ts';

const Registration = z.object({
  role: z.enum(['industry', 'vendor'], { error: 'Choose a load owner or transporter account.' }),
  company_name: text('Company name'),
  full_name: text('Contact person'),
  email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email address.')),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(72, 'Password is too long.'),
  phone: text('Phone number', 20),
  gstin: text('GSTIN', 20).transform((v) => v.toUpperCase()),
  pan: text('PAN', 15).transform((v) => v.toUpperCase()),
  state: text('State', 100),
  city: text('City', 100),
  business_category: text('Business category', 150),
  max_capacity_tonnes: amount('Maximum capacity').optional(), // Transporters only
  notification_push: z.boolean().default(false),
  notification_email: z.boolean().default(false),
});

const Login = z.object({ email: z.string().trim().toLowerCase(), password: z.string().max(200) }, { error: 'Enter your email and password.' });
const phone = z.string({ error: 'Enter a 10-digit Indian mobile number.' }).transform((typed, ctx) => {
  const found = indianMobile(typed);
  if (!found) { ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit Indian mobile number.' }); return z.NEVER; }
  return found.slice(1); // Kept as digits only.
});
const Code = z.object({ phone, code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.') });

export function signInController(db: Db, otp: OtpOptions) {
  const signIn = signInService(db, otp);
  return {
    async register(req: Request, res: Response) {
      const { password, ...profile } = Registration.parse(req.body);
      if (profile.role !== 'vendor') delete profile.max_capacity_tonnes;
      const problem = findTaxIdProblem(profile);
      if (problem) throw new HttpError(400, problem, 'invalid_tax_id');
      res.status(201).json({ token: await signIn.register(password, profile) });
    },
    async login(req: Request, res: Response) {
      const { email, password } = Login.parse(req.body);
      res.json({ token: await signIn.withPassword(email, password) });
    },
    async sendCode(req: Request, res: Response) {
      await signIn.sendCode(z.object({ phone }).parse(req.body).phone);
      res.status(204).end();
    },
    async loginWithCode(req: Request, res: Response) {
      const input = Code.parse(req.body);
      res.json({ token: await signIn.withCode(input.phone, input.code) });
    },
    async logout(req: Request, res: Response) {
      const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
      if (token) await accountModel(db).endSession(token);
      res.status(204).end();
    },
  };
}
