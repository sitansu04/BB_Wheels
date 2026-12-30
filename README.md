# BB Wheels backend

The API and payment service of BB Wheels: one big load, shared by many transporters. The website is in the `BB_Wheels_Frontend` repo.

Built with Node.js, Express and Postgres.

## Run it on your computer
Needs Node.js 22 or newer.
```
npm install
npm run poc
```
Open http://localhost:4001. It should say `"database":"connected"`. The sample data is kept in `.data/`. To start again with fresh data, stop the program and run `npm run poc:reset`.

## Deploy on Vercel
1. In Vercel, choose **Add New > Project** and import this repo. Leave the settings as they are and deploy.
2. In the project, open **Storage**, create a **Neon** database in **Singapore**, and connect it to this project.
3. Optional: under **Settings > Environment Variables**, set `DEMO_PASSWORD` to your own password. Do this before step 4, because it is used when the sample accounts are made.
4. Open **Deployments** and choose **Redeploy** on the last one. This makes the tables and adds the sample data.
5. Open the project's address. It should say `"database":"connected"`. The website project needs this address.

Anyone with the address can use the demo, so do not enter real company, bank or personal details.

## Demo accounts
Password: `demo1234`, or your `DEMO_PASSWORD`.

| Who | Email |
|---|---|
| Load owners | `loader1@demo.test` to `loader10@demo.test` |
| Transporters | `transporter1@demo.test` to `transporter10@demo.test` |
| Administrator | `admin@demo.test` |

Mobile login: any Indian number with the code `123456`. No SMS is sent.

## Folders
| Folder | What is in it |
|---|---|
| `src/routes`, `controllers`, `services`, `models`, `views` | Accounts and business verification |
| `src/wheels` | Loads, bookings, trucks, passes and tracking |
| `src/payments` | The payment service, with its own keys |
| `src/db` | The connection to Postgres |
| `database/schema.sql` | Tables and database functions. Safe to run again |
| `demo` | Sample data and the pretend bank, GST and machines |
| `test` | Tests |

## Checks
`npm test` and `npm run typecheck`. The tests use a database in memory.

All settings are listed in `.env.example`.
