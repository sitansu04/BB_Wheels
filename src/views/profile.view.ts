import type { Row } from '../models/query.ts';

export type KycStatus = 'not_submitted' | 'under_review' | 'changes_needed' | 'approved';
export function kycStatus(p: Row): KycStatus {
  if (p.verified) return 'approved';
  if (p.kyc_rejection_reason) return 'changes_needed';
  return p.kyc_submitted_at ? 'under_review' : 'not_submitted';
}
export const profileForAdmin = (p: Row) => ({ ...p, kyc_status: kycStatus(p) });
/** The signed-in user, without tax numbers or review notes. */
export const currentUserView = ({ gstin, kyc_submitted_at, kyc_rejection_reason, ...user }: Row) => ({
  ...user, kyc_status: kycStatus({ verified: user.verified, kyc_submitted_at, kyc_rejection_reason }),
  needs_details: user.role !== 'admin' && !gstin,
});
export const kycView = (status: KycStatus, details: Row, documents: Row[]) =>
  ({ status, details, documents: documents.map(({ kind, file_name, uploaded_at }) => ({ kind, file_name, uploaded_at })) });
