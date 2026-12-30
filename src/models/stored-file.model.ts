import { hash, newSecret } from '../utils/secret.ts';
import { now, run, runOne, type Db } from './query.ts';

/** Uploaded documents and photos. They are never public. */
export const storedFileModel = (db: Db) => ({
  save: (id: string, body: Buffer, content_type: string) => run(db.from('stored_files').upsert({ id, body, content_type, created_at: now() }, { onConflict: 'id' })),
  /** The address of a file, which stops working after 5 minutes. */
  async link(file_id: string): Promise<string> {
    const secret = newSecret();
    await run(db.from('file_links').delete().lte('expires_at', now()));
    await run(db.from('file_links').insert({ id: hash(secret), file_id, expires_at: new Date(Date.now() + 300_000).toISOString() }));
    return `/api/files/${secret}`;
  },
  async open(secret: string): Promise<{ body: Buffer; content_type: string } | null> {
    const link = await runOne(db.from('file_links').select('file_id').eq('id', hash(secret)).gte('expires_at', now()).maybeSingle());
    const file = link && await runOne(db.from('stored_files').select('*').eq('id', link.file_id).maybeSingle());
    return file && { body: Buffer.from(file.body), content_type: file.content_type };
  },
});
