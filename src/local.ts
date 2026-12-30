import { createServer } from 'node:http';
import handler from './handler.ts';

/** Runs the API on this computer, the same way as Vercel does. */
const PORT = Number(process.env.PORT ?? 4001);
createServer(handler).listen(PORT, 'localhost', () => console.log(`BB Wheels API: http://localhost:${PORT}`));
