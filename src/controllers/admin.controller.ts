import type { Request, Response } from 'express';
import { z } from 'zod';
import { currentUser } from '../middleware/auth.ts';
import { HttpError } from '../middleware/errors.ts';
import { kycDocumentModel } from '../models/kyc-document.model.ts';
import { profileModel } from '../models/profile.model.ts';
import { now, type Db } from '../models/query.ts';
import { findTaxIdProblem } from '../utils/gst.ts';
import { text } from '../utils/input.ts';
import { profileForAdmin } from '../views/profile.view.ts';

const Approval = z.object({
  gst_legal_name: text('Legal name shown on the GST portal'),
  gst_active: z.literal(true, { error: 'Confirm that the GST portal shows this registration as Active.' }),
  submitted_at: text('Submission time', 50),
});
const Rejection = z.object({ reason: text('Reason', 1000) });

/** The caller must already be checked as an admin. */
export function adminController(db: Db) {
  const profiles = profileModel(db), files = kycDocumentModel(db);

  async function organization(id: unknown) {
    const profile = await profiles.find(String(id));
    if (!profile) throw new HttpError(404, 'Organization not found.', 'not_found');
    if (profile.role === 'admin') throw new HttpError(400, 'Administrator accounts do not need approval.', 'forbidden');
    return profile;
  }

  return {
    async profiles(_req: Request, res: Response) { res.json((await profiles.all()).map(profileForAdmin)); },
    /** Everything a reviewer needs, with document links that stop working after 5 minutes. */
    async kycReview(req: Request, res: Response) {
      const profile = await organization(req.params.id);
      const documents = await Promise.all((await files.of(profile.id)).map(async (doc) => ({ ...doc, url: await files.link(doc.id) })));
      res.json({ profile, documents });
    },
    async approveKyc(req: Request, res: Response) {
      const input = Approval.parse(req.body);
      const profile = await organization(req.params.id);
      const problem = findTaxIdProblem({ gstin: profile.gstin ?? '', pan: profile.pan ?? '', state: profile.state });
      if (problem) throw new HttpError(409, `Cannot approve: ${problem}`, 'invalid_tax_id');
      // Matching the submission time means changes made after the reviewer opened it are never approved unseen.
      const approved = await profiles.updateSubmitted(profile.id, input.submitted_at, {
        verified: true, verified_at: now(), verified_by: currentUser(res).id, gst_legal_name: input.gst_legal_name,
        kyc_rejection_reason: null, kyc_note: null, kyc_manual_only: false,
      });
      if (!approved) throw new HttpError(409, 'These details have changed or are not submitted. Reopen the review.', 'stale_review');
      res.json(approved);
    },
    /** Asks for changes, or withdraws an earlier approval. */
    async rejectKyc(req: Request, res: Response) {
      const { reason } = Rejection.parse(req.body);
      const profile = await organization(req.params.id);
      res.json(await profiles.update(profile.id, {
        verified: false, verified_at: null, verified_by: null, kyc_submitted_at: null,
        kyc_manual_only: true, kyc_note: null, kyc_rejection_reason: reason,
      }));
    },
  };
}
