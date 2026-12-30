import type { Request, Response } from 'express';
import { HttpError } from '../middleware/errors.ts';
import type { Db } from '../models/query.ts';
import { storedFileModel } from '../models/stored-file.model.ts';

/** Opens a file from a private link. The link itself is the permission, and it lasts 5 minutes. */
export const fileController = (db: Db) => ({
  async open(req: Request, res: Response) {
    const file = await storedFileModel(db).open(String(req.params.secret));
    if (!file) throw new HttpError(404, 'This link has expired. Open the file again from the app.', 'link_expired');
    res.set({ 'content-type': file.content_type, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline', 'referrer-policy': 'no-referrer' });
    res.end(file.body);
  },
});
