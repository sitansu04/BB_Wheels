import { HttpError } from '../../middleware/errors.ts';
import { inBackground } from '../../utils/background.ts';

export interface PaymentStatus { fees: boolean; payouts: boolean }
/** How the backend talks to the payment service. */
export interface PaymentClient {
  status: () => Promise<PaymentStatus>;
  /** Asks it to pay checked trips now. Never fails: the service also looks by itself every minute. */
  settle: () => void;
  call: <T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: object) => Promise<T>;
}

export function createPaymentClient(baseUrl: string, serviceKey: string): PaymentClient {
  const url = baseUrl.replace(/\/$/, '');
  const call = async <T>(method: string, path: string, body?: object): Promise<T> => {
    let response: Response;
    try {
      response = await fetch(url + path, {
        method, headers: { authorization: `Bearer ${serviceKey}`, 'content-type': 'application/json' },
        body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      console.error('Payment service did not answer:', e instanceof Error ? e.message : e);
      throw new HttpError(503, 'The payment service is not available right now. Please try again in a few minutes.', 'payments_down');
    }
    if (response.status === 204) return undefined as T;
    const data = await response.json().catch(() => null) as { error?: string; code?: string } | null;
    if (response.ok) return data as T;
    // A 401 on a call from the backend means the shared key is wrong. That must not sign the user out.
    if (response.status === 401) { console.error('The payment service refused PAYMENTS_SERVICE_KEY.'); throw new HttpError(503, 'The payment service is not available right now. Please try again in a few minutes.', 'payments_down'); }
    throw new HttpError(response.status, data?.error ?? 'Something went wrong. Please try again.', data?.code ?? 'error');
  };
  let known: { at: number; status: Promise<PaymentStatus> } | null = null;
  return {
    call,
    status: () => {
      if (!known || Date.now() - known.at > 15_000) {
        known = { at: Date.now(), status: call<PaymentStatus>('GET', '/status').catch(() => ({ fees: false, payouts: false })) };
      }
      return known.status;
    },
    settle: () => { inBackground(call('POST', '/settle', {})); },
  };
}
