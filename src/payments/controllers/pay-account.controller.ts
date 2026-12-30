import type { Request, Response } from 'express';
import { z } from 'zod';
import type { payAccountService } from '../services/pay-account.service.ts';

const Caller = z.object({ user_id: z.uuid(), company: z.string() });
const NewAccount = Caller.extend({
  payee_id: z.uuid(), payee_name: z.string().trim().min(1).max(200),
  account_number: z.string({ error: 'Account number is required.' }).trim().regex(/^\d{9,18}$/, 'The account number must have 9 to 18 digits.'),
  ifsc: z.string({ error: 'IFSC is required.' }).trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid IFSC, for example SBIN0001234.'),
});
const Proof = Caller.extend({ file_name: z.string().max(200) });
const Decision = Caller.extend({ approve: z.boolean(), reason: z.string().max(500).nullable().default(null) });
const idOf = (req: Request) => z.uuid('Not found.').parse(req.params.id);

/** Called only by the backend, which has checked who is asking. */
export function payAccountController(accounts: ReturnType<typeof payAccountService>) {
  return {
    async add(req: Request, res: Response) {
      const { user_id, company, ...account } = NewAccount.parse(req.body);
      await accounts.add({ ...account, owner_id: user_id }, company);
      res.status(204).end();
    },
    async setProof(req: Request, res: Response) {
      const { user_id, file_name } = Proof.parse(req.body);
      await accounts.setProof(idOf(req), user_id, file_name);
      res.status(204).end();
    },
    async use(req: Request, res: Response) {
      const { user_id, company } = Caller.parse(req.body);
      await accounts.use(idOf(req), user_id, company);
      res.status(204).end();
    },
    async remove(req: Request, res: Response) {
      const { user_id, company } = Caller.parse(req.body);
      await accounts.remove(idOf(req), user_id, company);
      res.status(204).end();
    },
    async inReview(_req: Request, res: Response) { res.json(await accounts.inReview()); },
    async decide(req: Request, res: Response) {
      const { company, approve, reason } = Decision.parse(req.body);
      await accounts.decide(idOf(req), company, approve, reason);
      res.status(204).end();
    },
  };
}
