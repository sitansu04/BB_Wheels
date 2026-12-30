import { now, run, type Db, type Row } from './query.ts';
import { storedFileModel } from './stored-file.model.ts';

/** Verification documents. The files are in the stored_files table. */
export const kycDocumentModel = (db: Db) => ({
  of: (profileId: string): Promise<Row[]> => run(db.from('kyc_documents').select('*').eq('profile_id', profileId)),
  async save(profile_id: string, kind: string, file_name: string, body: Buffer, content_type: string) {
    const id = `${profile_id}/${kind}`;
    await storedFileModel(db).save(`kyc/${id}`, body, content_type);
    await run(db.from('kyc_documents').upsert({ id, profile_id, kind, file_name, content_type, uploaded_at: now() }, { onConflict: 'id' }));
  },
  /** A link that stops working after 5 minutes. */
  link: (id: string) => storedFileModel(db).link(`kyc/${id}`),
});
