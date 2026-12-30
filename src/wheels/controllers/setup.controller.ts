import type { Request, Response } from 'express';
import { z } from 'zod';
import { currentUser } from '../../middleware/auth.ts';
import { HttpError } from '../../middleware/errors.ts';
import { errorCode, type Db, type Row } from '../../models/query.ts';
import { text, uuid } from '../../utils/input.ts';
import { crewModel } from '../models/crew.model.ts';
import { logModel, passModel } from '../models/pass.model.ts';
import { deviceModel, truckModel } from '../models/truck.model.ts';
import { hashKey, newKey, plate } from '../services/machine.service.ts';
import { crewView, deviceView, truckView, workerView } from '../views/control.view.ts';

const tonnes = (label: string) => z.coerce.number({ error: `${label} must be a number.` }).min(0.5, `${label} must be at least 0.5 tonnes.`).max(200, `${label} can be up to 200 tonnes.`);
const code = (label: string) => text(label, 60).transform((v) => v.toUpperCase());
const NewTruck = z.object({
  // Normal plates such as OD 05 AB 1234, and the BH series such as 22 BH 1234 AA.
  number: text('Truck number', 20).transform(plate).refine((n) => /^([A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}|\d{2}BH\d{4}[A-Z]{1,2})$/.test(n), 'Enter the truck number as on the plate, for example OD 05 AB 1234.'),
  rfid: code('RFID tag'), driver_name: text('Driver name', 100),
  driver_licence: text('Driving licence number', 30).transform(plate).refine((n) => /^[A-Z]{2}[A-Z0-9]{8,18}$/.test(n), 'Enter the driving licence number as on the card.'),
  max_load_tonnes: tonnes('Maximum load'), empty_tonnes: tonnes('Empty weight'),
});
const NewDevice = z.object({
  name: text('Machine name', 60), kind: z.enum(['GATE', 'WEIGHBRIDGE', 'LAB'], { error: 'Choose the kind of machine.' }), side: z.enum(['PICKUP', 'DROPOFF'], { error: 'Choose where the machine stands.' }),
});
const NewCrew = z.object({
  name: text('Name', 100), code: code('Code'), kind: z.enum(['MACHINE', 'GANG'], { error: 'Choose a machine or a gang.' }),
  rate_per_tonne: z.coerce.number({ error: 'Rate per tonne must be a number.' }).min(0.01, 'Rate per tonne must be at least 0.01.').max(10_000, 'Rate per tonne can be up to 10000.'),
});
const NewWorker = z.object({ name: text('Name', 100), card: code('Card number') });

/** What each company registers before trips can run. Every change is logged. */
export function setupController(db: Db) {
  const trucks = truckModel(db), devices = deviceModel(db), crews = crewModel(db), log = logModel(db);
  const note = (res: Response, action: string, details: Row) => log.add({ company_id: currentUser(res).id, actor: currentUser(res).company_name, action, details });
  const taken = (message: string) => (e: unknown): never => { throw errorCode(e) === '23505' ? new HttpError(409, message, 'already_registered') : e; };
  const gone = () => new HttpError(404, 'Not found. Refresh and try again.', 'not_found');

  return {
    async addTruck(req: Request, res: Response) {
      const input = NewTruck.parse(req.body), key = newKey();
      const truck = await trucks.create({ ...input, carrier_id: currentUser(res).id, gps_key_hash: hashKey(key) }).catch(taken('This truck number or RFID tag is already registered.'));
      await note(res, 'TRUCK_ADDED', truckView(truck));
      res.status(201).json({ ...truckView(truck), key });
    },
    async removeTruck(req: Request, res: Response) {
      const id = uuid.parse(req.params.id);
      if (await passModel(db).openOfTruck(id)) throw new HttpError(409, 'This truck has an open pass. Finish or cancel that trip first.', 'truck_busy');
      const truck = await trucks.switchOff(id, currentUser(res).id);
      if (!truck) throw gone();
      await note(res, 'TRUCK_REMOVED', { number: truck.number });
      res.status(204).end();
    },
    async addDevice(req: Request, res: Response) {
      const input = NewDevice.parse(req.body), key = newKey();
      if (input.kind === 'GATE' && input.side === 'DROPOFF') throw new HttpError(400, 'Gate readers are used only at pickup.', 'invalid_input');
      const device = await devices.create({ ...input, shipper_id: currentUser(res).id, key_hash: hashKey(key) });
      await note(res, 'MACHINE_ADDED', deviceView(device));
      res.status(201).json({ ...deviceView(device), key });
    },
    async removeDevice(req: Request, res: Response) {
      const device = await devices.switchOff(uuid.parse(req.params.id), currentUser(res).id);
      if (!device) throw gone();
      await note(res, 'MACHINE_REMOVED', { name: device.name });
      res.status(204).end();
    },
    async addCrew(req: Request, res: Response) {
      const crew = await crews.create({ ...NewCrew.parse(req.body), shipper_id: currentUser(res).id }).catch(taken('This code is already used.'));
      await note(res, 'CREW_ADDED', { name: crew.name, code: crew.code, rate_per_tonne: Number(crew.rate_per_tonne) });
      res.status(201).json(crewView(crew));
    },
    async removeCrew(req: Request, res: Response) {
      const crew = await crews.switchOff(uuid.parse(req.params.id), currentUser(res).id);
      if (!crew) throw gone();
      await note(res, 'CREW_REMOVED', { name: crew.name });
      res.status(204).end();
    },
    async addWorker(req: Request, res: Response) {
      const input = NewWorker.parse(req.body), crew = await crews.find(uuid.parse(req.params.id));
      if (!crew?.active || crew.shipper_id !== currentUser(res).id || crew.kind !== 'GANG') throw gone();
      const worker = await crews.addWorker({ ...input, crew_id: crew.id, shipper_id: crew.shipper_id }).catch(taken('This card is already used by another worker.'));
      await note(res, 'WORKER_ADDED', { name: worker.name, crew: crew.name });
      res.status(201).json(workerView(worker));
    },
    async removeWorker(req: Request, res: Response) {
      const worker = await crews.switchOffWorker(uuid.parse(req.params.id), currentUser(res).id);
      if (!worker) throw gone();
      await note(res, 'WORKER_REMOVED', { name: worker.name });
      res.status(204).end();
    },
  };
}
