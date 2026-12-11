// Run: node worker/agentApps.test.mjs
// MCP app tools (worker/agentApps.js) over the real apps policy (worker/apps.js) and a pool that behaves like westmarch's:
// an agent makes, changes and removes the person's apps, and only theirs, within their plan.
import assert from 'node:assert';
import { runAppTool, pricesOf, APP_TOOLS, PAID_ROUTES } from './agentApps.js';
import { apps } from './apps.js';
import { poolOf } from './pool.js';
import { fakePool } from './testing.mjs';
import { setTiers } from '../src/tiers.js';

const A = '0x7699006DAD0cC3d9b898F5362E8f11e8d8C89930', ME = '0xabc0000000000000000000000000000000000001', YOU = '0x2222222222222222222222222222222222222222';
const fp = fakePool({ apps: { 'yours-sepolia': { owner: YOU, config: { network: 'baseSepolia', follow: [`${A}/x`] } } } });
const ctx = {
  pool: poolOf({ fetcher: fp.fetcher, token: 'admin' }),
  payToFor: async (o) => ({ payTo: o }), x402: { network: 'eip155:84532', facilitator: 'https://facilitator.payai.network' },
  chain: { headOf: async () => true }, balance: async () => 0, // the free tier alone: no payments
};
setTiers({ free: { views: 1 } });
const a = apps(ctx);
const run = (tool, args, owner = ME) => runAppTool(a, owner, tool, args);
const status = (s, why) => (e) => e.status === s && (!why || why.test(e.message));

// prices
assert.deepEqual(pricesOf(0.01), Object.fromEntries(PAID_ROUTES.map((r) => [r, '$0.01'])));
assert.equal(pricesOf(null), null);
for (const bad of [0, 0.0001, 101, '0.01', NaN, Infinity, undefined]) assert.throws(() => pricesOf(bad), status(400), String(bad));

// the schemas name what runAppTool reads
assert.deepEqual(APP_TOOLS.map((t) => t.name), ['create_app', 'update_app', 'remove_app']);
assert.deepEqual(APP_TOOLS[0].inputSchema.required, ['name', 'follow']);

// create: a title becomes its URL name, on testnet, with its description and price
const made = await run('create_app', { name: 'Kelp Surveys!', follow: [` ${A}/kelp `], description: '  Kelp counts off Monterey. ', price: 0.002 });
assert.equal(made.name, 'kelp-surveys-sepolia');
assert.match(made.mcp, /\/apps\/kelp-surveys-sepolia\/mcp$/);
assert.equal(made.paused, false);
const cfg = fp.apps['kelp-surveys-sepolia'].config;
assert.equal(fp.apps['kelp-surveys-sepolia'].owner, ME);
assert.equal(cfg.name, 'Kelp Surveys!');
assert.equal(cfg.network, 'baseSepolia');
assert.equal(cfg.instructions, 'Kelp counts off Monterey.');
assert.ok(cfg.follow.includes(`${A.toLowerCase()}/kelp`));
assert.deepEqual(Object.keys(cfg.x402.routes).sort(), [...PAID_ROUTES].sort());
assert.equal(cfg.x402.payTo ?? Object.values(cfg.x402.routes)[0].payTo, ME, 'sales go to the person');

// the free tier's limit holds for agents too
await assert.rejects(run('create_app', { name: 'second', follow: [`${A}/x`] }), status(409, /free tier/));

// bad arguments, before anything is asked of the pool
for (const [args, why] of [
  [{ follow: [`${A}/x`] }, /name/], [{ name: '!!!', follow: [`${A}/x`] }, /name/],
  [{ name: 'n' }, /follow/], [{ name: 'n', follow: [] }, /follow/], [{ name: 'n', follow: `${A}/x` }, /follow/], [{ name: 'n', follow: [''] }, /follow/],
  [{ name: 'n', follow: [`${A}/x`], price: '1' }, /price/], [{ name: 'n', follow: [`${A}/x`], description: 5 }, /description/],
]) await assert.rejects(run('create_app', args), status(400, why), JSON.stringify(args));

// update: only what's passed
let up = await run('update_app', { app: 'kelp-surveys-sepolia', price: null });
assert.equal(fp.apps['kelp-surveys-sepolia'].config.x402, undefined, 'null price: free');
assert.equal(fp.apps['kelp-surveys-sepolia'].config.instructions, 'Kelp counts off Monterey.', 'description kept');
up = await run('update_app', { app: 'kelp-surveys-sepolia', follow: [`${A}/kelp`, 'reef-*'], description: 'Kelp and reefs.' });
assert.ok(up.follow.includes('reef-*'));
assert.equal(fp.apps['kelp-surveys-sepolia'].config.instructions, 'Kelp and reefs.');
up = await run('update_app', { app: 'kelp-surveys-sepolia', paused: true });
assert.equal(up.paused, true);
up = await run('update_app', { app: 'kelp-surveys-sepolia', paused: false });
assert.equal(up.paused, false);
for (const [args, why] of [
  [{ app: 'kelp-surveys-sepolia' }, /nothing to change/], [{ app: 'kelp-surveys-sepolia', paused: 'yes' }, /paused/],
  [{ app: 'Kelp Surveys' }, /app/], [{}, /app/], [{ app: '../x' }, /app/],
]) await assert.rejects(run('update_app', args), status(400, why), JSON.stringify(args));

// someone else's app: no such app, to change or remove
await assert.rejects(run('update_app', { app: 'yours-sepolia', paused: true }), (e) => e.status === 404);
await assert.rejects(run('remove_app', { app: 'yours-sepolia' }), (e) => e.status === 404);
assert.ok(fp.apps['yours-sepolia']);
// the personal app stays
fp.apps['u-abc0000000-sepolia'] = { owner: ME, config: { network: 'baseSepolia', follow: [`${ME}/me`], private: true } };
await assert.rejects(run('remove_app', { app: 'u-abc0000000-sepolia' }), status(400, /personal/));

// remove
assert.deepEqual(await run('remove_app', { app: 'kelp-surveys-sepolia' }), { removed: 'kelp-surveys-sepolia' });
assert.equal(fp.apps['kelp-surveys-sepolia'], undefined);
await assert.rejects(run('nope', {}), status(404));

console.log('agentApps ok');
