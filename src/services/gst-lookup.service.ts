import { z } from 'zod';

export interface GstRecord {
  found: boolean;
  /** Registration status as reported, e.g. "Active", "Cancelled", "Suspended". */
  status: string;
  names: string[];
}

/** Looks a GSTIN up in the live GST records. Throws if no clear answer is available. */
export type GstLookup = (gstin: string) => Promise<GstRecord>;

const Reply = z.object({
  valid: z.boolean(),
  GSTIN: z.string().nullish(),
  gst_in_status: z.string().nullish(),
  legal_name_of_business: z.string().nullish(),
  trade_name_of_business: z.string().nullish(),
});

/** Cashfree Secure ID. The server's IP address must be whitelisted in the Cashfree dashboard. */
export function createCashfreeLookup(options: { clientId: string; clientSecret: string; production: boolean }): GstLookup {
  const host = options.production ? 'https://api.cashfree.com' : 'https://sandbox.cashfree.com';
  return async (gstin) => {
    const response = await fetch(`${host}/verification/gstin`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-client-id': options.clientId,
        'x-client-secret': options.clientSecret,
      },
      body: JSON.stringify({ GSTIN: gstin }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`GST lookup failed with status ${response.status}: ${(await response.text()).slice(0, 300)}`);
    const reply = Reply.parse(await response.json());
    if (!reply.valid) return { found: false, status: '', names: [] };
    if (reply.GSTIN?.toUpperCase() !== gstin) throw new Error('GST lookup answered for a different GSTIN.');
    return {
      found: true,
      status: reply.gst_in_status?.trim() ?? '',
      names: [reply.legal_name_of_business, reply.trade_name_of_business].filter((n): n is string => Boolean(n?.trim())),
    };
  };
}
