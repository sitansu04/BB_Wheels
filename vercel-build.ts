// Packs the API into one file, in the folder that Vercel publishes (its "Build Output API").
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';

const OUT = '.vercel/output', FUNCTION = `${OUT}/functions/index.func`;
rmSync(OUT, { recursive: true, force: true });
mkdirSync(FUNCTION, { recursive: true });
await build({
  entryPoints: ['src/handler.ts'], outfile: `${FUNCTION}/index.mjs`, bundle: true, platform: 'node', target: 'node22', format: 'esm', sourcemap: 'inline', sourcesContent: false,
  // PGlite is only for a computer without a database server. pg-native is an optional part that is not used.
  external: ['@electric-sql/pglite', 'pg-native'],
  banner: { js: "import { createRequire as bbwRequire } from 'node:module'; const require = bbwRequire(import.meta.url);" },
});
writeFileSync(`${FUNCTION}/package.json`, JSON.stringify({ type: 'module' }));
// sin1 is Singapore, the same place as the suggested database.
writeFileSync(`${FUNCTION}/.vc-config.json`, JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true, maxDuration: 60, regions: ['sin1'] }));
writeFileSync(`${OUT}/config.json`, JSON.stringify({ version: 3, routes: [{ src: '/.*', dest: '/index' }] }));
console.log('The API is packed for Vercel.');
