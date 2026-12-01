// Run: node worker/apps.test.mjs
// /api/apps (worker/apps.js) over a pool that behaves like westmarch's: only the owner sees and changes their apps;
// the plan caps publishing; prices become x402 paid to the owner's split; raw x402 and u- names are refused.
import assert from 'node:assert';
import { apps, route, routesOf } from './apps.js';
import { poolOf } from './pool.js';
import { fakePool } from './testing.mjs';

const A = '0x7699006DAD0cC3d9b898F5362E8f11e8d8C89930', ME = '0xabc0000000000000000000000000000000000001', YOU = '0x2222222222222222222222222222222222222222';
const SPLIT = '0x5911111111111111111111111111111111111111';
const fp = fakePool({ apps: { 'taken-sepolia': { owner: YOU, config: { network: 'baseSepolia', follow: [`${A}/x`] } } } });
const plans = { [ME]: 'free', [YOU]: 'pro' };
const splitsAsked = [];
const ctx = {
  pool: poolOf({ fetcher: fp.fetcher, token: 'admin' }), plan: async (o) => plans[o] ?? 'free',
  payToFor: async (o) => { splitsAsked.push(o); return { payTo: SPLIT }; }, x402: { network: 'eip155:8453', facilitator: 'https://facilitator.payai.network' },
  chain: { headOf: async (_n, pub, repo) => repo !== 'nothing' }, perOwner: 2,
};
const a = apps(ctx);

// create: the pool name, owned by the caller, at fangorn.network/apps/<name> until it has a hostname
const made = await a.create(ME, { name: 'kelp', network: 'baseSepolia', follow: `${A}/kelp`, title: 'Kelp surveys' });
assert.deepEqual([made.name, made.url, made.mcp, made.personal], ['kelp-sepolia', 'https://fangorn.network/apps/kelp-sepolia', 'https://fangorn.network/apps/kelp-sepolia/mcp', false]);
assert.deepEqual(fp.apps['kelp-sepolia'].config, { name: 'Kelp surveys', network: 'baseSepolia', follow: [`${A}/kelp`] });
assert.equal(fp.apps['kelp-sepolia'].owner, ME);

for (const [input, status, why] of [
  [{ name: 'kelp' }, 409, /already/], [{ name: 'taken' }, 409, /already/],
  [{ name: 'void', follow: `${A}/nothing` }, 400, /no commits/],
  [{ name: 'u-mine' }, 400, /personal/], [{ name: 'Bad' }, 400, /name/],
  [{ name: 'pub', publishPerDay: 101 }, 403, /up to 100 on the free plan/],
  [{ name: 'pub', network: 'base', publishPerDay: 5 }, 403, /real gas/],
  [{ name: 'pub', publishView: 'v' }, 403, /publishView/],
  [{ name: 'raw', x402: { payTo: ME, routes: {} } }, 400, /set prices/],
  [{ name: 'priced', prices: { 'GET /secret': '$1' } }, 400, /can price/], [{ name: 'priced', prices: { 'GET /search': '1 dollar' } }, 400, /price like/],
]) await assert.rejects(a.create(ME, { network: 'baseSepolia', follow: `${A}/kelp`, ...input }), (e) => e.status === status && why.test(e.message), JSON.stringify(input));

// publishing within the plan, and prices: x402 to the owner's split on Base
const sold = await a.create(ME, { name: 'sold', network: 'baseSepolia', follow: `${A}/kelp`, publishPerDay: 50, prices: { 'GET /search': '$0.001', 'POST /mcp/*': '$0.01' } });
assert.deepEqual(fp.apps['sold-sepolia'].config.x402, { payTo: SPLIT, network: 'eip155:8453', facilitator: 'https://facilitator.payai.network', routes: { 'GET /search': '$0.001', 'POST /mcp/*': '$0.01' } });
assert.deepEqual(splitsAsked, [ME]);
assert.equal(sold.config.publishPerDay, 50);
await assert.rejects(a.create(ME, { name: 'third', network: 'baseSepolia', follow: `${A}/kelp` }), /2 apps already/);
// a pro owner may publish on mainnet
assert.equal((await a.create(YOU, { name: 'main', network: 'base', follow: `${A}/kelp`, publishPerDay: 500 })).name, 'main');

// list: mine only; someone else's app is a 404 to me
assert.deepEqual((await a.list(ME)).map((x) => x.name).sort(), ['kelp-sepolia', 'sold-sepolia']);
await assert.rejects(a.get(ME, 'taken-sepolia'), (e) => e.status === 404);
await assert.rejects(a.update(ME, 'taken-sepolia', { paused: true }), (e) => e.status === 404);
await assert.rejects(a.remove(ME, 'taken-sepolia'), (e) => e.status === 404);

// update: pause, prices kept across an edit, title
let u = await a.update(ME, 'sold-sepolia', { paused: true });
assert.equal(u.config.paused, true);
u = await a.update(ME, 'sold-sepolia', { title: 'Sold out' });
assert.equal(fp.apps['sold-sepolia'].config.name, 'Sold out');
assert.deepEqual(fp.apps['sold-sepolia'].config.x402.routes, { 'GET /search': '$0.001', 'POST /mcp/*': '$0.01' });
u = await a.update(ME, 'sold-sepolia', { prices: null });
assert.equal(fp.apps['sold-sepolia'].config.x402, undefined);

// the CLI's PUT: create-or-update by pool name; the network must match the name
await route(a, 'PUT', '/api/apps/kelp-sepolia', ME, { network: 'baseSepolia', follow: [`${A}/kelp`, `${A}/kelp2`] });
assert.deepEqual(fp.apps['kelp-sepolia'].config.follow, [`${A}/kelp`, `${A}/kelp2`]);
await assert.rejects(route(a, 'PUT', '/api/apps/kelp-sepolia', ME, { network: 'base', follow: [`${A}/kelp`] }), /on baseSepolia/);
await assert.rejects(route(a, 'PUT', '/api/apps/u-abc-sepolia', ME, { network: 'baseSepolia', follow: [`${A}/kelp`] }), /personal/);

// actions, and remove
assert.equal((await route(a, 'POST', '/api/apps/kelp-sepolia/run', ME)).name, 'kelp-sepolia');
assert.deepEqual(fp.runs, ['kelp-sepolia']);
assert.deepEqual(await route(a, 'DELETE', '/api/apps/kelp-sepolia', ME), { removed: 'kelp-sepolia' });
assert.deepEqual((await route(a, 'GET', '/api/apps', ME)).apps.map((x) => x.name), ['sold-sepolia']);
await assert.rejects(route(a, 'GET', '/api/nope', ME), (e) => e.status === 404);

// a personal app: listed, pause and resume only
fp.apps['u-abc0000000-sepolia'] = { owner: ME, config: { network: 'baseSepolia', follow: [`${ME}/*`], publishPerDay: 100 } };
assert.equal((await a.list(ME)).find((x) => x.personal).name, 'u-abc0000000-sepolia');
await a.update(ME, 'u-abc0000000-sepolia', { paused: true });
await assert.rejects(a.update(ME, 'u-abc0000000-sepolia', { follow: [`${A}/x`] }), /personal app/);

assert.equal(routesOf({}), null);
console.log('apps ok');

// named apps are on Pro: free gets the personal app only (unless appsPerPlan says otherwise)
{
  const strict = apps({ ...ctx, perOwner: undefined });
  await assert.rejects(strict.create(ME, { name: 'freebie', network: 'baseSepolia', follow: `${A}/kelp` }), (e) => e.status === 403 && e.body?.upgrade === true);
  const loose = apps({ ...ctx, perOwner: undefined, appsPerPlan: { free: 5 } });
  assert.equal((await loose.create(ME, { name: 'freebie', network: 'baseSepolia', follow: `${A}/kelp` })).name, 'freebie-sepolia');
  console.log('apps per plan ok');
}
