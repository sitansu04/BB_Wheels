import { z } from 'zod';

export interface BankAccount { accountNumber: string; ifsc: string; name: string }
export interface BankRecord {
  /** UNCLEAR: the bank could not be asked right now. */
  result: 'VALID' | 'INVALID' | 'UNCLEAR';
  code: string;
  nameAtBank: string | null;
  bankName: string | null;
  /** Whether the provider considers the name at the bank to be the name that was sent. */
  nameMatches: boolean;
}
/** Asks the bank whether an account exists and whose it is. Throws if no answer is available. */
export type BankLookup = (account: BankAccount) => Promise<BankRecord>;

const Reply = z.object({
  account_status: z.string(), account_status_code: z.string().nullish(),
  name_at_bank: z.string().nullish(), bank_name: z.string().nullish(), name_match_result: z.string().nullish(),
});
const Problem = z.object({ code: z.string() });
/** Answers that are about the account itself. Any other failure may pass, so a person looks at it. */
const ACCOUNT_PROBLEMS = ['INVALID_ACCOUNT_FAIL', 'INVALID_IFSC_FAIL', 'ACCOUNT_BLOCKED', 'NRE_ACCOUNT_FAIL', 'FRAUD_ACCOUNT'];
/** 85 out of 100 or more. Banks shorten long names, so an exact match cannot be expected. */
const SAME_NAME = ['DIRECT_MATCH', 'GOOD_PARTIAL_MATCH'];

/**
 * Cashfree Secure ID, Bank Account Verification v2. It uses the same keys as the GST lookup, and the server's
 * IP address must be whitelisted in the Cashfree dashboard.
 */
export function createCashfreeBankLookup(options: { clientId: string; clientSecret: string; production: boolean }): BankLookup {
  const host = options.production ? 'https://api.cashfree.com' : 'https://sandbox.cashfree.com';
  return async ({ accountNumber, ifsc, name }) => {
    const response = await fetch(`${host}/verification/bank-account/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client-id': options.clientId, 'x-client-secret': options.clientSecret },
      // Only these characters are allowed in a name.
      body: JSON.stringify({ bank_account: accountNumber, ifsc, name: name.replace(/[^A-Za-z0-9.\-/&]+/g, ' ').trim().slice(0, 100) }),
      signal: AbortSignal.timeout(15_000),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code = Problem.safeParse(body).data?.code.toUpperCase() ?? '';
      if (ACCOUNT_PROBLEMS.includes(code)) return { result: 'INVALID', code, nameAtBank: null, bankName: null, nameMatches: false };
      // The reply can repeat the account number, so only its code is kept.
      throw new Error(`Bank account check failed with status ${response.status}, code ${code || 'none'}`);
    }
    const reply = Reply.parse(body), code = reply.account_status_code ?? '';
    return {
      result: reply.account_status === 'VALID' ? 'VALID' : ACCOUNT_PROBLEMS.includes(code) ? 'INVALID' : 'UNCLEAR', code,
      nameAtBank: reply.name_at_bank?.trim() || null, bankName: reply.bank_name?.trim() || null, nameMatches: SAME_NAME.includes(reply.name_match_result ?? ''),
    };
  };
}
