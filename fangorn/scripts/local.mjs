// pnpm run local: the site (vite, http://localhost:5173) and its Worker (wrangler dev, :8787) together, end to end.
// The Worker runs with LOCAL_MOCKS: the caller taken from the signed-in wallet (x-local-address), so no Privy secrets
// are needed. Without BILLING=metered it's the free tier: one app besides the personal one, no payments. KV and the meter are wrangler's local ones.
//
//   pnpm run local         an in-memory pool (worker/mockpool.js). Publishes don't reach the chain.
//   pnpm run local:pool    the real westmarch pool, under wrangler dev on :8788, on real Base Sepolia: apps made at
//                          #/deploy are real Durable Objects that follow real repos, index them (Workers AI runs on
//                          the logged-in Cloudflare account) and answer at http://127.0.0.1:8787/apps/<name>/…
//                          The pool's state, ADMIN_TOKEN and MASTER_KEY live in .wrangler/local-pool/ and survive
//                          restarts (delete the directory to start over). Its source: WESTMARCH_DIR, else the
//                          installed @fangorn-network/westmarch. FUNDER_KEY (a Base Sepolia key with ETH) in the
//                          environment funds apps that publish; without it, apps are read-only in practice.
//                          CLOUDFLARE_ACCOUNT_ID picks the account Workers AI bills, when the login has several.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

const dir = new URL('..', import.meta.url).pathname;
const withPool = process.argv.includes('--pool');
mkdirSync(`${dir}dist`, { recursive: true }); // wrangler wants its assets directory to exist; vite serves the site

const procs = [];
const run = (name, cmd, args, env = {}) => {
  // Its own process group, so stopping it stops what npx starts under it too.
  const p = spawn(cmd, args, { cwd: dir, stdio: 'inherit', env: { ...process.env, ...env }, detached: true });
  p.on('error', (e) => {
    console.error(e.code === 'ENOENT' ? `${name}: "${cmd}" not found` : `${name}: ${e.message}`);
    stop(1);
  });
  p.on('exit', (code) => stop(code ?? 0));
  procs.push(p);
};
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const p of procs) { try { process.kill(-p.pid, 'SIGTERM'); } catch { /* gone */ } }
  process.exit(code);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

// The version ops deploys with (ops/infra/lib.mjs WRANGLER): an older one can't run the portal's compatibility date.
const WRANGLER = ['-y', 'wrangler@4.169.1'];
const PORTAL = 'http://127.0.0.1:8787', POOL = 'http://127.0.0.1:8788';
const portalVars = ['--var', 'LOCAL_MOCKS:1'];

if (withPool) {
  const state = join(dir, '.wrangler', 'local-pool');
  mkdirSync(state, { recursive: true });
  // Secrets made once and kept: MASTER_KEY seals each app's gas key, so a new one would orphan every app.
  const secretsFile = join(state, 'secrets.json');
  const secrets = existsSync(secretsFile) ? JSON.parse(readFileSync(secretsFile, 'utf8'))
    : { ADMIN_TOKEN: randomBytes(24).toString('hex'), MASTER_KEY: randomBytes(32).toString('hex') };
  writeFileSync(secretsFile, JSON.stringify(secrets, null, 2), { mode: 0o600 });

  const westmarch = process.env.WESTMARCH_DIR ? resolve(process.env.WESTMARCH_DIR)
    : dirname(createRequire(import.meta.url).resolve('@fangorn-network/westmarch/package.json'));
  // As ops/pool/wrangler.json, without hostnames (no POOL_ZONE: apps are served by path) and with this portal as the
  // one its apps ask for grants and signatures.
  const config = {
    name: 'westmarch-pool', // the portal's POOL service binding finds it by this name, through wrangler's dev registry
    main: join(westmarch, 'src/pool/index.js'),
    compatibility_date: '2025-09-15',
    compatibility_flags: ['nodejs_compat'],
    ai: { binding: 'AI' },
    durable_objects: { bindings: [{ name: 'APPS', class_name: 'App' }, { name: 'DIRECTORY', class_name: 'Directory' }, { name: 'EMBEDS', class_name: 'Embeds' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['App', 'Directory', 'Embeds'] }],
    alias: { '@huggingface/transformers': join(westmarch, 'src/embed/no-model.js') },
    vars: { FANGORN_URL: PORTAL, ENVIRONMENT: 'local', APPS_PER_OWNER: '4' },
  };
  writeFileSync(join(state, 'wrangler.json'), JSON.stringify(config, null, 2));
  const devVars = { ADMIN_TOKEN: secrets.ADMIN_TOKEN, MASTER_KEY: secrets.MASTER_KEY, ...(process.env.FUNDER_KEY && { FUNDER_KEY: process.env.FUNDER_KEY }) };
  writeFileSync(join(state, '.dev.vars'), Object.entries(devVars).map(([k, v]) => `${k}='${v}'`).join('\n'), { mode: 0o600 });

  if (!process.env.CLOUDFLARE_ACCOUNT_ID) console.warn('pool: set CLOUDFLARE_ACCOUNT_ID if your login has more than one account (Workers AI runs on it)');
  run('pool', 'npx', [...WRANGLER, 'dev', '--config', join(state, 'wrangler.json'), '--ip', '127.0.0.1', '--port', '8788', '--inspector-port', '9788',
    '--persist-to', join(state, 'state'), '--show-interactive-dev-session=false']);
  // The portal: the real pool through POOL. Its admin token on the command line is fine here: it's this machine's own.
  portalVars.push('--var', `POOL_ADMIN_TOKEN:${secrets.ADMIN_TOKEN}`);
  console.log(`\nreal pool: ${POOL} (admin token in ${secretsFile})${process.env.FUNDER_KEY ? '' : ' · no FUNDER_KEY: apps can\'t pay gas to publish'}\n`);
}

// --infer-origin-from-routes=false: the Worker sees localhost, not the fangorn.network route, so the local-only paths
// (x-local-address, the mock pool) stay on, and app URLs point here.
run('worker', 'npx', [...WRANGLER, 'dev', '--port', '8787', '--infer-origin-from-routes=false', ...portalVars]);
run('site', 'vite', [], { FANGORN_API: PORTAL, VITE_LOCAL_MOCKS: '1' });
