import { notificationModel } from '../models/notification.model.ts';
import { profileModel } from '../models/profile.model.ts';
import type { Db } from '../models/query.ts';
import { inBackground } from '../utils/background.ts';

/** Sends one SMS or WhatsApp message. The phone is like +919876543210. */
export type SendText = (phone: string, message: string) => Promise<void>;
/** Tells people something happened: always inside the app, and by text if that is set up. Never throws. */
export type Notify = (userIds: string[], template: string, params: Record<string, string | number>) => Promise<void>;

/** Twilio. A sender that starts with "whatsapp:" sends WhatsApp messages instead of SMS. */
export function createTwilioSender(options: { accountSid: string; authToken: string; from: string }): SendText {
  const prefix = options.from.startsWith('whatsapp:') ? 'whatsapp:' : '';
  return async (phone, message) => {
    const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(options.accountSid)}/Messages.json`, {
      method: 'POST',
      headers: { authorization: `Basic ${Buffer.from(`${options.accountSid}:${options.authToken}`).toString('base64')}` },
      body: new URLSearchParams({ To: prefix + phone, From: options.from, Body: message }),
      signal: AbortSignal.timeout(10_000),
    });
    // The reply repeats the phone number, so only the status is reported.
    if (!response.ok) throw new Error(`The text service answered with status ${response.status}`);
  };
}

/** Indian mobile numbers as people type them, or null if it is not one. */
export function indianMobile(phone: string | null): string | null {
  const digits = (phone ?? '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '');
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

export function createNotifier(db: Db, sendText: SendText | null): Notify {
  const notifications = notificationModel(db), profiles = profileModel(db);
  return async (userIds, template, params) => {
    const message = template.replace(/\{(\w+)\}/g, (_all, key: string) => {
      const value = params[key] ?? '';
      return typeof value === 'number' ? value.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : value;
    });
    await Promise.all(userIds.map(async (user_id) => {
      try {
        await notifications.create({ user_id, title: 'BB Wheels', message, template, params, type: 'freight', link: '/' });
        if (!sendText) return;
        const phone = indianMobile(await profiles.phone(user_id));
        // Not waited for, so a slow text service never slows down a booking.
        if (phone) inBackground(sendText(phone, `BB Wheels: ${message}`));
      } catch (e) {
        console.error('Alert failed for', user_id, e);
      }
    }));
  };
}
