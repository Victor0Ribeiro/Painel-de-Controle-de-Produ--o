// Builds the app for Vercel using the Build Output API (https://vercel.com/docs/build-output-api):
//   .vercel/output/static              → the React app (served by Vercel's CDN)
//   .vercel/output/functions/api.func  → the Express API bundled into one serverless function
// Bundling with esbuild avoids depending on how Vercel compiles TypeScript (`.ts` imports).
import { execSync } from 'node:child_process';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { SECURITY_HEADERS } from '../server/csp.ts';

const OUT = '.vercel/output';
const FUNC = `${OUT}/functions/api.func`;
const NODE_RUNTIME = 'nodejs22.x';
// Run the API next to the database (Supabase in AWS us-west-2 = Vercel pdx1): every query is a
// network round trip, so a far-away region multiplies latency. Override with VERCEL_FUNCTION_REGION.
const REGION = process.env.VERCEL_FUNCTION_REGION ?? 'pdx1';
// Built files carry a hash in their name: a new version gets a new name, so the browser may keep
// them for a year without asking again (Vercel's default makes it re-check every file on each visit).
const IMMUTABLE = { 'Cache-Control': 'public, max-age=31536000, immutable' };

await rm(OUT, { recursive: true, force: true });

execSync('npx vite build', { stdio: 'inherit' });
await mkdir(`${OUT}/static`, { recursive: true });
await cp('dist', `${OUT}/static`, { recursive: true });

await build({
  entryPoints: ['server/vercel.ts'],
  // Code splitting: modules loaded with import() (exceljs, the local PGlite database) go to
  // separate chunks, so a cold start only loads what the API needs right away.
  outdir: FUNC,
  splitting: true,
  entryNames: 'index',
  chunkNames: 'chunks/[name]-[hash]',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Some dependencies (exceljs) still call require(); give the ESM bundle a real one.
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'info',
});

await writeFile(`${FUNC}/.vc-config.json`, JSON.stringify({
  runtime: NODE_RUNTIME,
  handler: 'index.mjs',
  launcherType: 'Nodejs',
  shouldAddHelpers: false,
  maxDuration: 30,
  regions: [REGION],
}, null, 2));

await writeFile(`${OUT}/config.json`, JSON.stringify({
  version: 3,
  routes: [
    { src: '^/(.*)$', headers: SECURITY_HEADERS, continue: true },
    { src: '^/assets/(.*)$', headers: IMMUTABLE, continue: true },
    { src: '^/api(/.*)?$', dest: '/api' },
    { handle: 'filesystem' },
    { src: '^/(.*)$', dest: '/index.html' },
  ],
}, null, 2));

console.log(`\nVercel output pronto em ${OUT}`);
