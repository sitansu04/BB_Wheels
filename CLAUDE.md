# BB Wheels backend
Express 5 API and payment service in TypeScript, on Postgres. The website is a separate repo, `BB_Wheels_Frontend`, and calls this API with a `Bearer` key. See `README.md` to run and deploy.

- MVC: `routes/` → `controllers/` → `services/` and `models/` → `views/`. Only models touch tables, and views decide what each user sees.
- `src/handler.ts` answers every request, on Vercel and locally (`src/local.ts`). `vercel-build.ts` packs it into `.vercel/output`.
- `setup.ts` runs before each deploy. It applies `schema.sql` and adds sample data only to an empty demo database. Keep `schema.sql` safe to run again.
- Vercel can run several copies and stop them after a reply. Keep nothing important in memory, and use `inBackground` for work after a reply. Request bodies are limited to 4.5 MB.
- Book, cancel, release and pay only through the database functions, so a load is never overbooked and a trip never paid twice.
- Passwords, session keys, codes and file links are stored only as hashes.
- Weights come only from machines. `freight_log` cannot be changed.
- Never log typed addresses, driver positions or keys.
- A fee counts as paid only after asking Cashfree. Freight money never goes through BB Wheels.
- `DEMO=0` turns off sample data, the fixed code 123456 and every pretend service.
