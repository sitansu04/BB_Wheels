// Gets the database ready before each build: makes missing tables, and adds the sample data to an empty demo database.
import { mkdirSync, readFileSync } from 'node:fs';
import { addSampleData, prepareDemo } from './demo/sample-data.ts';
import { DEMO, databaseUrl, LOCAL_DATA } from './src/config/env.ts';
import { connectLocal, connectServer, type Sql } from './src/db/sql.ts';

const SCHEMA = readFileSync(new URL('./database/schema.sql', import.meta.url), 'utf8');

/** Copies every table in a few big steps, because thousands of small ones are slow over the internet. */
async function copyAll(from: Sql, to: Sql) {
  const { rows: columns } = await from.query<{ name: string; column: string; generated: boolean }>(`
    SELECT c.table_name AS name, c.column_name AS column, c.is_generated = 'ALWAYS' AS generated FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public' ORDER BY c.table_name, c.ordinal_position`);
  const { rows: links } = await from.query<{ child: string; parent: string }>(`
    SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent FROM pg_constraint WHERE contype = 'f' AND conrelid <> confrelid`);
  const plain = (name: string) => name.replace(/^public\./, '').replaceAll('"', '');
  const waiting = new Set(columns.map((c) => c.name));
  await to.transaction(async (tx) => {
    while (waiting.size) {
      // Tables whose parents are already copied.
      const ready = [...waiting].filter((name) => !links.some((l) => plain(l.child) === name && waiting.has(plain(l.parent))));
      if (!ready.length) throw new Error('The tables depend on each other in a circle.');
      for (const name of ready) {
        waiting.delete(name);
        const list = columns.filter((c) => c.name === name && !c.generated).map((c) => `"${c.column}"`).join(', ');
        const { rows } = await from.query<{ row: string }>(`SELECT to_jsonb(t)::text AS row FROM public."${name}" t`);
        for (let i = 0; i < rows.length; i += 500) {
          await tx.query(`INSERT INTO public."${name}" (${list}) OVERRIDING SYSTEM VALUE SELECT ${list} FROM jsonb_populate_recordset(NULL::public."${name}", $1::jsonb) ON CONFLICT DO NOTHING`,
            [`[${rows.slice(i, i + 500).map((r) => r.row).join(',')}]`]);
        }
      }
    }
    await tx.exec(`SELECT setval(pg_get_serial_sequence('public.freight_log', 'id'), COALESCE((SELECT MAX(id) FROM public.freight_log), 0) + 1, false)`);
  });
}

const url = databaseUrl();
if (!url && process.env.VERCEL) {
  console.warn('\nDATABASE_URL is missing, so the site has no database yet.\nIn Vercel, open Storage, connect a Neon database to this project, then deploy again.\n');
} else {
  if (!url) mkdirSync(LOCAL_DATA, { recursive: true });
  const sql = url ? connectServer(url) : await connectLocal(LOCAL_DATA);
  await sql.exec(SCHEMA);
  if (DEMO && await prepareDemo(sql)) {
    console.log('Adding the sample companies, loads and trucks...');
    if (url) {
      // Made on this computer first, then copied.
      const draft = await connectLocal();
      await draft.exec(SCHEMA);
      await prepareDemo(draft);
      await addSampleData(draft);
      await copyAll(draft, sql);
      await draft.close();
    } else await addSampleData(sql);
  }
  await sql.close();
  console.log('The database is ready.');
}
