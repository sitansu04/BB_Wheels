import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export interface GatewayOrder {
  /** Only "PAID" means the money arrived. */
  status: 'ACTIVE' | 'PAID' | 'ENDED';
  amount: number;
  /** Opens the checkout page for this order. */
  sessionId: string;
}
export interface NewOrder {
  id: string;
  /** In rupees. */
  amount: number;
  customer: { id: string; name: string; phone: string };
  returnUrl: string;
}
/** Collects the BB Wheels fee. Freight itself never goes through it. */
export interface PaymentGateway {
  /** Tells the website which checkout page to open. */
  mode: 'sandbox' | 'production' | 'demo';
  create: (order: NewOrder) => Promise<GatewayOrder>;
  /** The order as the gateway sees it now, or null if it does not exist. */
  find: (id: string) => Promise<GatewayOrder | null>;
  /** The order a webhook is about, or null if the webhook was not really sent by the gateway. */
  readWebhook: (body: Buffer, header: (name: string) => string | undefined) => { orderId: string | null } | null;
}

const Order = z.object({ order_id: z.string(), order_amount: z.number(), order_currency: z.string(), order_status: z.string(), payment_session_id: z.string() });
const Webhook = z.object({ data: z.object({ order: z.object({ order_id: z.string() }) }) });

/** Cashfree Payment Gateway. Its keys are separate from the Cashfree Secure ID keys used for GST lookups. */
export function createCashfreeGateway(options: { appId: string; secretKey: string; production: boolean }): PaymentGateway {
  const url = `${options.production ? 'https://api.cashfree.com' : 'https://sandbox.cashfree.com'}/pg/orders`;
  const headers = { 'content-type': 'application/json', 'x-api-version': '2025-01-01', 'x-client-id': options.appId, 'x-client-secret': options.secretKey };
  const read = async (response: Response, id: string): Promise<GatewayOrder> => {
    const order = Order.parse(await response.json());
    if (order.order_id !== id || order.order_currency !== 'INR') throw new Error('Cashfree answered for a different order.');
    const status = order.order_status === 'PAID' ? 'PAID' : order.order_status === 'ACTIVE' ? 'ACTIVE' : 'ENDED';
    return { status, amount: order.order_amount, sessionId: order.payment_session_id };
  };
  const failed = async (response: Response) => new Error(`Cashfree answered with status ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return {
    mode: options.production ? 'production' : 'sandbox',
    create: async ({ id, amount, customer, returnUrl }) => {
      const response = await fetch(url, {
        method: 'POST',
        // Asking again with the same key returns the first order instead of making a second one.
        headers: { ...headers, 'x-idempotency-key': id },
        body: JSON.stringify({
          order_id: id, order_amount: amount, order_currency: 'INR', order_note: 'BB Wheels fee',
          customer_details: { customer_id: customer.id, customer_name: customer.name.slice(0, 100), customer_phone: customer.phone },
          order_meta: { return_url: returnUrl },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw await failed(response);
      return read(response, id);
    },
    find: async (id) => {
      const response = await fetch(`${url}/${encodeURIComponent(id)}`, { headers, signal: AbortSignal.timeout(15_000) });
      if (response.status === 404) return null;
      if (!response.ok) throw await failed(response);
      return read(response, id);
    },
    readWebhook: (body, header) => {
      const expected = createHmac('sha256', options.secretKey).update(header('x-webhook-timestamp') ?? '').update(body).digest();
      const given = Buffer.from(header('x-webhook-signature') ?? '', 'base64');
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      try { return { orderId: Webhook.parse(JSON.parse(body.toString('utf8'))).data.order.order_id }; } catch { return { orderId: null }; }
    },
  };
}
