import { profileModel } from '../models/profile.model.ts';
import type { Db } from '../models/query.ts';
import type { GstLookup, GstRecord } from './gst-lookup.service.ts';

export type Decision =
  | { result: 'approve'; legalName: string }
  | { result: 'changes'; reason: string }
  | { result: 'review'; note: string };

/** Makes "Tata Steel Pvt. Ltd." and "TATA STEEL PRIVATE LIMITED" compare as equal. */
export function normalizeName(name: string): string {
  return name.toUpperCase().replaceAll('&', ' AND ').replace(/\bM\/S\b/g, ' ').replaceAll('.', '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
    .replace(/\bPVT\b/g, 'PRIVATE').replace(/\bLTD\b/g, 'LIMITED').replace(/\bCO\b/g, 'COMPANY')
    .replace(/^THE /, '');
}

export function decide(companyName: string, record: GstRecord): Decision {
  if (!record.found) return { result: 'changes', reason: 'This GSTIN was not found in the GST records. Check the number and submit again.' };
  if (!record.status || record.names.length === 0) return { result: 'review', note: 'The GST lookup returned an incomplete record.' };
  if (record.status.toLowerCase() !== 'active') {
    return { result: 'changes', reason: `The GST records show this registration as "${record.status}". Only active registrations can be approved.` };
  }
  const wanted = normalizeName(companyName);
  if (!wanted || !record.names.some((name) => normalizeName(name) === wanted)) {
    return { result: 'changes', reason: 'The company name does not match the GST records. Enter it exactly as printed on your GST certificate.' };
  }
  return { result: 'approve', legalName: record.names[0]! };
}

async function check(db: Db, lookup: GstLookup | null, profile: any): Promise<Decision> {
  if (profile.kyc_manual_only) return { result: 'review', note: 'An administrator rejected or withdrew this account before, so a person must decide.' };
  if (!lookup) return { result: 'review', note: 'Automatic GST lookup is not set up.' };

  const others = await profileModel(db).approvedWithGstin(profile.gstin);
  if (others.length > 0) return { result: 'review', note: 'Another approved account already uses this GSTIN.' };
  try {
    return decide(profile.company_name, await lookup(profile.gstin));
  } catch (error) {
    console.error('GST lookup failed:', error);
    return { result: 'review', note: 'The GST lookup service did not answer.' };
  }
}

/** Runs the automatic check on a submitted application and stores the outcome. */
export async function runKyc(db: Db, lookup: GstLookup | null, profile: any): Promise<void> {
  const decision = await check(db, lookup, profile);
  const now = new Date().toISOString();
  const changes =
    decision.result === 'approve'
      ? { verified: true, verified_at: now, gst_legal_name: decision.legalName, gst_checked_at: now, kyc_note: 'Approved automatically from the GST records.' }
      : decision.result === 'changes'
        ? { kyc_submitted_at: null, kyc_rejection_reason: decision.reason, gst_checked_at: now, kyc_note: null }
        : { kyc_note: decision.note };
  // Only applies if nothing was edited while the lookup was running.
  await profileModel(db).updateUnapprovedSubmitted(profile.id, profile.kyc_submitted_at, changes);
}

/** Looks up every approved company again and withdraws approval if GST is no longer active. */
export async function recheckApproved(db: Db, lookup: GstLookup) {
  const profiles = profileModel(db);
  const summary = { checked: 0, withdrawn: 0, unclear: 0 };
  for (const profile of await profiles.approved()) {
    if (profile.role === 'admin') continue;
    summary.checked++;
    try {
      const record = await lookup(profile.gstin);
      if (!record.found || !record.status) { summary.unclear++; continue; }
      const now = new Date().toISOString();
      const active = record.status.toLowerCase() === 'active';
      await profiles.updateForGstin(profile.id, profile.gstin, active ? { gst_checked_at: now } : {
        verified: false, verified_at: null, verified_by: null, kyc_submitted_at: null, gst_checked_at: now, updated_at: now,
        kyc_rejection_reason: `The GST records now show your registration as "${record.status}".`,
      });
      if (!active) summary.withdrawn++;
    } catch (error) {
      summary.unclear++;
      console.error('Could not re-check', profile.id, error);
    }
  }
  return summary;
}
