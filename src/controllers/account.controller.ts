import type { Request, Response } from 'express';
import { currentUser } from '../middleware/auth.ts';
import { notificationModel } from '../models/notification.model.ts';
import type { Db } from '../models/query.ts';

export function accountController(db: Db) {
  const notifications = notificationModel(db);
  return {
    me(_req: Request, res: Response) { res.json(currentUser(res)); },
    async notifications(_req: Request, res: Response) { res.json(await notifications.latest(currentUser(res).id)); },
    async readNotifications(_req: Request, res: Response) {
      await notifications.markRead(currentUser(res).id);
      res.status(204).end();
    },
  };
}
