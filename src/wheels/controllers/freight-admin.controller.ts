import type { Request, Response } from 'express';
import { z } from 'zod';
import type { Db } from '../../models/query.ts';
import { feeOrderModel } from '../../payments/models/fee-order.model.ts';
import { offerModel } from '../models/offer.model.ts';
import { settingsModel } from '../models/settings.model.ts';

const Settings = z.object({
  allow_edit: z.boolean(), allow_offers: z.boolean(), release_days: z.number().int().min(1).max(30),
  fee_per_tonne: z.number('Enter the fee per tonne.').min(0, 'The fee cannot be negative.').max(1000, 'The fee can be up to ₹1,000 per tonne.').multipleOf(0.01, 'Use at most 2 decimal places.'),
  pay_days: z.number().int().min(0).max(7, 'Clean trips must be paid within 7 days.').optional(),
  reweigh_percent: z.number().int().min(0).max(100).optional(),
});

/** Rules an administrator sets for BB Wheels. */
export function freightAdminController(db: Db) {
  const settings = settingsModel(db);
  return {
    async settings(_req: Request, res: Response) { res.json(await settings.get()); },
    async saveSettings(req: Request, res: Response) {
      const input = Settings.parse(req.body);
      await settings.update(input);
      // Otherwise old offers would come back to life when offers are switched on again.
      if (!input.allow_offers) await offerModel(db).closeAll();
      res.json(await settings.get());
    },
    /** What the BB Wheels fee has brought in, before GST. */
    async fees(_req: Request, res: Response) {
      const { collected, unpaid } = await feeOrderModel(db).totals();
      res.json({ collected: Number(collected), unpaid: Number(unpaid) });
    },
  };
}
