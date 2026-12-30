import type { Request, Response } from 'express';
import { z } from 'zod';
import { currentUser } from '../middleware/auth.ts';
import { HttpError } from '../middleware/errors.ts';
import { kycDocumentModel } from '../models/kyc-document.model.ts';
import { profileModel } from '../models/profile.model.ts';
import type { Db, Row } from '../models/query.ts';
import type { GstLookup } from '../services/gst-lookup.service.ts';
import { runKyc } from '../services/kyc.service.ts';
import { findTaxIdProblem, readGstin } from '../utils/gst.ts';
import { amount, detectType, text } from '../utils/input.ts';
import { kycView } from '../views/profile.view.ts';

const taxNumber = (label: string) => text(label, 20).transform((v) => v.toUpperCase());
const Kind = z.enum(['gst_certificate', 'pan_card', 'authorization_letter'], { error: 'Unknown document type.' });
const Details = z.object({
  company_name: text('Company name'), gstin: taxNumber('GSTIN'), pan: taxNumber('PAN'),
  state: text('State', 100), city: text('City', 100),
});
const FirstDetails = Details.extend({ full_name: text('Contact person'), max_capacity_tonnes: amount('Maximum capacity') });

function checkTaxIds(details: { gstin: string; pan: string; state: string }) {
  const problem = findTaxIdProblem(details);
  if (problem) throw new HttpError(400, problem, 'invalid_tax_id');
}

export function kycController(db: Db, gstLookup: GstLookup | null) {
  const profiles = profileModel(db), files = kycDocumentModel(db);

  /** Any change takes the application out of review until it is submitted again. */
  async function updateUnapproved(id: string, changes: Row) {
    const profile = await profiles.updateUnapproved(id, changes);
    if (!profile) throw new HttpError(409, 'Your business has just been approved.', 'already_approved');
    return profile;
  }

  return {
    /** Instant feedback while someone types. Uses no outside service. */
    checkGstin(req: Request, res: Response) {
      const { gstin } = z.object({ gstin: taxNumber('GSTIN') }).parse(req.body);
      res.json(readGstin(gstin));
    },
    async show(_req: Request, res: Response) {
      const user = currentUser(res);
      const [details, documents] = await Promise.all([profiles.forKyc(user.id), files.of(user.id)]);
      res.json(kycView(user.kyc_status, details, documents));
    },
    async saveDetails(req: Request, res: Response) {
      const details = Details.parse(req.body);
      checkTaxIds(details);
      await updateUnapproved(currentUser(res).id, { ...details, kyc_submitted_at: null });
      res.status(204).end();
    },
    /** A transporter who signed in by mobile OTP fills these in once. Later changes go through saveDetails. */
    async saveFirstDetails(req: Request, res: Response) {
      const user = currentUser(res);
      if (!user.needs_details) throw new HttpError(409, 'Your details are already saved.', 'already_saved');
      const details = FirstDetails.parse(req.body);
      checkTaxIds(details);
      // The phone comes from the OTP sign-in, never from the form.
      const phone = res.locals.confirmedPhone as string | null;
      await updateUnapproved(user.id, { ...details, business_category: 'Logistics', ...(phone && { phone: `+${phone.replace(/^\+/, '')}` }) });
      res.status(204).end();
    },
    async uploadDocument(req: Request, res: Response) {
      const kind = Kind.parse(req.params.kind);
      const fileName = text('File name', 200).parse(req.query.name);
      const contentType = Buffer.isBuffer(req.body) ? detectType(req.body) : null;
      if (!contentType) throw new HttpError(400, 'Upload a PDF, JPG or PNG file.', 'invalid_file');
      const userId = currentUser(res).id;
      await updateUnapproved(userId, { kyc_submitted_at: null });
      await files.save(userId, kind, fileName, req.body, contentType);
      res.status(204).end();
    },
    async submit(_req: Request, res: Response) {
      const userId = currentUser(res).id;
      const [profile, documents] = await Promise.all([profiles.forKyc(userId), files.of(userId)]);
      checkTaxIds({ gstin: profile.gstin ?? '', pan: profile.pan ?? '', state: profile.state });
      const kinds = documents.map((d) => d.kind);
      if (!kinds.includes('gst_certificate') || !kinds.includes('pan_card')) {
        throw new HttpError(400, 'Upload your GST certificate and PAN card first.', 'documents_missing');
      }
      const submitted = await updateUnapproved(userId, { kyc_submitted_at: new Date().toISOString(), kyc_rejection_reason: null, kyc_note: null });
      await runKyc(db, gstLookup, submitted);
      res.status(204).end();
    },
  };
}
