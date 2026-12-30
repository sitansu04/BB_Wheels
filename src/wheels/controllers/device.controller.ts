import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { HttpError } from '../../middleware/errors.ts';
import type { Db, Row } from '../../models/query.ts';
import { text } from '../../utils/input.ts';
import { deviceModel, truckModel } from '../models/truck.model.ts';
import { hashKey, type machineService } from '../services/machine.service.ts';

const tag = { rfid: text('RFID tag', 60).transform((v) => v.toUpperCase()), plate: text('Number plate', 20) };
const percent = z.number().min(0).max(100);
const Event = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ENTRY'), ...tag, driver_licence: text('Driving licence number', 30) }),
  z.object({ type: z.literal('ATTENDANCE'), card: text('Card number', 60).transform((v) => v.toUpperCase()) }),
  z.object({
    type: z.literal('WEIGHT'), ...tag, tonnes: z.number().min(0.5).max(300).transform((n) => Math.round(n * 1000) / 1000), sealed: z.boolean(),
    crew_code: z.string().trim().max(60).transform((v) => v.toUpperCase()).optional(), photo: z.string().max(7_000_000).optional(),
  }),
  z.object({ type: z.literal('SAMPLE'), pass_code: text('Pass code', 20), moisture: percent, ash: percent }),
  z.object({ type: z.literal('GPS'), lat: z.number().min(6).max(37.5), lng: z.number().min(68).max(97.5), lock_open: z.boolean() }),
]);
/** What each machine is allowed to send. */
const ALLOWED: Record<string, string[]> = { GATE: ['ENTRY', 'ATTENDANCE'], WEIGHBRIDGE: ['WEIGHT'], LAB: ['SAMPLE'] };

export function deviceController(db: Db, machines: ReturnType<typeof machineService>) {
  const devices = deviceModel(db), trucks = truckModel(db);
  return {
    /** Machines sign in with their own secret key, never with a person's login. */
    async authenticate(req: Request, res: Response, next: NextFunction) {
      const key = req.headers.authorization?.match(/^Device (\S+)$/i)?.[1];
      const hash = key && hashKey(key);
      res.locals.device = hash ? await devices.byKey(hash) : null;
      res.locals.truck = hash && !res.locals.device ? await trucks.byGpsKey(hash) : null;
      if (!res.locals.device && !res.locals.truck) throw new HttpError(401, 'Unknown machine key.', 'unauthenticated');
      next();
    },
    async event(req: Request, res: Response) {
      const event = Event.parse(req.body), device = res.locals.device as Row | null, truck = res.locals.truck as Row | null;
      if (truck ? event.type !== 'GPS' : !ALLOWED[device!.kind]!.includes(event.type)) throw new HttpError(403, 'This machine cannot send that record.', 'forbidden');
      let pass: Row | null | void = null;
      switch (event.type) {
        case 'GPS': await machines.gps(truck!, event); break;
        case 'ENTRY': pass = await machines.entry(device!, event); break;
        case 'ATTENDANCE': await machines.attendance(device!, event.card); break;
        case 'WEIGHT': pass = await machines.weigh(device!, event); break;
        case 'SAMPLE': pass = await machines.sample(device!, event.pass_code, event); break;
      }
      // The gate screen can show this to the driver.
      res.json(pass ? { code: pass.code, status: pass.status, second_weighing: pass.reweigh_needed && pass.reweighed_tonnes === null } : { ok: true });
    },
  };
}
