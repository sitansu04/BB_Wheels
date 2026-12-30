import { run, type Db, type Row } from './query.ts';

export const notificationModel = (db: Db) => ({
  latest: (userId: string): Promise<Row[]> => run(db.from('notifications').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(50)),
  markRead: (userId: string) => run(db.from('notifications').update({ is_read: true }).eq('user_id', userId).eq('is_read', false)),
  create: (notification: Row) => run(db.from('notifications').insert(notification)),
});
