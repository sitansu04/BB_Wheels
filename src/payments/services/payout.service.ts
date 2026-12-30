export interface Payout { id: string; amount: number; holder: string; accountNumber: string; ifsc: string }
export interface PayoutResult { status: 'PAID' | 'SENT' | 'FAILED'; reference: string | null }
/**
 * Sends money to a bank account, from the load owner's own funds. No provider is connected yet, so on a live
 * site load owners pay by bank transfer and enter the reference. Sending the same `id` twice must not pay twice.
 */
export interface PayoutProvider {
  mode: 'demo' | 'live';
  send: (payout: Payout) => Promise<PayoutResult>;
  /** The transfer as the provider sees it now, or null if it was never made. */
  find: (id: string) => Promise<PayoutResult | null>;
}
