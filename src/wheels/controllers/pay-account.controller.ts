import type { Request, Response } from 'express';
import { z } from 'zod';
import { currentUser, type CurrentUser } from '../../middleware/auth.ts';
import { HttpError } from '../../middleware/errors.ts';
import { profileModel } from '../../models/profile.model.ts';
import type { Db, Row } from '../../models/query.ts';
import { payAccountModel } from '../../payments/models/pay-account.model.ts';
import { detectType, text, uuid } from '../../utils/input.ts';
import { crewModel } from '../models/crew.model.ts';
import { documentModel } from '../models/trip-record.model.ts';
import type { PaymentClient } from '../services/payment-client.service.ts';
import { accountView, reviewAccountView } from '../views/pay-account.view.ts';

const NewAccount = z.object({ payee_id: uuid, account_number: z.unknown(), ifsc: z.unknown() });
const Refusal = z.object({ reason: text('Reason', 300) });
interface Payee { id: string; name: string; kind: 'TRANSPORTER' | 'LOADER' | 'WORKER'; group: string | null }

/** Payment details: the bank accounts that trip payments go to. The payment service checks and saves them. */
export function payAccountController(db: Db, payments: PaymentClient | null) {
  const accounts = payAccountModel(db), crews = crewModel(db), profiles = profileModel(db), files = documentModel(db);
  const service = () => {
    if (!payments) throw new HttpError(503, 'The payment service is not set up yet.', 'payments_off');
    return payments;
  };
  const caller = (res: Response) => { const user = currentUser(res); return { user_id: user.id, company: user.company_name }; };
  const proof = (id: string) => `${id}/bank_proof`;

  /** A transporter manages its own accounts. A load owner manages those of its contractors and workers. */
  async function payeesOf(user: CurrentUser): Promise<Payee[]> {
    if (user.role === 'vendor') {
      const profile = await profiles.find(user.id);
      return [{ id: user.id, name: profile?.gst_legal_name ?? user.company_name, kind: 'TRANSPORTER', group: null }];
    }
    const [groups, workers] = await Promise.all([crews.of(user.id), crews.workersOf(user.id)]);
    return groups.flatMap((c): Payee[] => (c.kind === 'MACHINE' ? [{ id: c.id, name: c.name, kind: 'LOADER', group: null }]
      : workers.filter((w) => w.crew_id === c.id).map((w) => ({ id: w.id, name: w.name, kind: 'WORKER', group: c.name }))));
  }
  const decide = (approve: boolean) => async (req: Request, res: Response) => {
    const reason = approve ? null : Refusal.parse(req.body).reason;
    await service().call('POST', `/accounts/${uuid.parse(req.params.id)}/decide`, { ...caller(res), approve, reason });
    res.status(204).end();
  };

  return {
    async show(_req: Request, res: Response) {
      const user = currentUser(res), [payees, saved] = await Promise.all([payeesOf(user), accounts.ofOwner(user.id)]);
      res.json(payees.map((p) => ({ ...p, accounts: saved.filter((a) => a.payee_id === p.id).map(accountView) })));
    },
    async add(req: Request, res: Response) {
      const input = NewAccount.parse(req.body);
      const payee = (await payeesOf(currentUser(res))).find((p) => p.id === input.payee_id);
      if (!payee) throw new HttpError(404, 'Not found. Refresh and try again.', 'not_found');
      await service().call('POST', '/accounts', { ...input, ...caller(res), payee_name: payee.name });
      res.status(204).end();
    },
    /** A cancelled cheque or passbook page, for accounts the bank check could not settle. */
    async uploadProof(req: Request, res: Response) {
      const id = uuid.parse(req.params.id), account = await accounts.find(id), { user_id, company } = caller(res);
      if (!account || account.owner_id !== user_id) throw new HttpError(404, 'Account not found. Refresh and try again.', 'not_found');
      if (account.status !== 'REVIEW') throw new HttpError(409, 'This account is not waiting for a check any more.', 'already_checked');
      const file_name = text('File name', 200).parse(req.query.name), type = Buffer.isBuffer(req.body) ? detectType(req.body) : null;
      if (!type) throw new HttpError(400, 'Upload a PDF, JPG or PNG file.', 'invalid_file');
      await files.saveFile(proof(id), req.body, type);
      await service().call('PUT', `/accounts/${id}/proof`, { user_id, company, file_name });
      res.status(204).end();
    },
    async use(req: Request, res: Response) {
      await service().call('POST', `/accounts/${uuid.parse(req.params.id)}/use`, caller(res));
      res.status(204).end();
    },
    async remove(req: Request, res: Response) {
      await service().call('DELETE', `/accounts/${uuid.parse(req.params.id)}`, caller(res));
      res.status(204).end();
    },

    // For administrators
    async inReview(_req: Request, res: Response) {
      const waiting = await service().call<Row[]>('GET', '/accounts/review');
      const owners = new Map(await Promise.all([...new Set(waiting.map((a) => a.owner_id as string))].map(async (id) => [id, (await profiles.find(id))?.company_name ?? ''] as const)));
      res.json(waiting.map((a) => reviewAccountView(a, owners.get(a.owner_id) ?? '')));
    },
    async openProof(req: Request, res: Response) {
      const account = await accounts.find(uuid.parse(req.params.id));
      if (!account?.proof_name) throw new HttpError(404, 'No proof has been uploaded yet.', 'not_found');
      res.json({ url: await files.link(proof(account.id)) });
    },
    approve: decide(true),
    reject: decide(false),
  };
}
