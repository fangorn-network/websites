// Run: node worker/apps.test.mjs
// /api/apps (worker/apps.js) over a pool that behaves like westmarch's: only the owner sees and changes their apps;
// the plan caps publishing; prices become x402 paid to the owner; raw x402 and u- names are refused.
import { BASE } from '@fangorn-network/westmarch/worker/mcp';
import assert from 'node:assert';
import { apps, route, routesOf, viewLimits } from './apps.js';
import { setTiers, TIERS } from '../src/tiers.js';
import { poolOf } from './pool.js';
import { fakePool } from './testing.mjs';

const A = '0x7699006DAD0cC3d9b898F5362E8f11e8d8C89930', ME = '0xabc0000000000000000000000000000000000001', YOU = '0x2222222222222222222222222222222222222222';
const a_ = A.toLowerCase(); // follow rules are stored with the publisher lowercased
const PAID_TO = '0x5911111111111111111111111111111111111111'; // what payToFor answers here
/** x402 routes → { route: price }: a public app's routes are objects carrying discovery metadata (worker/discovery.js). */
const priceTable = (routes) => Object.fromEntries(Object.entries(routes).map(([k, v]) => [k, typeof v === 'object' ? v.price : v]));
const fp = fakePool({ apps: { 'taken-sepolia': { owner: YOU, config: { network: 'baseSepolia', follow: [`${A}/x`] } } } });
const payToAsked = [];
const ctx = {
  pool: poolOf({ fetcher: fp.fetcher, token: 'admin' }),
  payToFor: async (o) => { payToAsked.push(o); return { payTo: PAID_TO }; }, x402: { network: 'eip155:8453', facilitator: 'https://facilitator.payai.network' },
  chain: { headOf: async (_n, pub, repo) => repo !== 'nothing' }, metered: true,
  account: async (o) => ({ owed: 0, credit: 0, spent: 0, ...wallets[o], usdc: wallets[o]?.usdc ?? 0, limit: wallets[o]?.limit ?? null }),
  setLimit: async (o, n) => { wallets[o] = { ...wallets[o], limit: n }; }, billNow: async (o, n) => { billed.push(n); },
};
const wallets = { [ME]: { usdc: 10, limit: 10 }, [YOU]: { usdc: 10, limit: 10 } }, billed = [];
// Payments on, no free views, two in all: every app here is paid from a wallet (the tiers: src/tiers.js).
setTiers({ free: { views: 0 }, payg: { views: 2 } });
const a = apps(ctx);

// create: the pool name, owned by the caller, at fangorn.network/apps/<name> until it has a hostname
const made = await a.create(ME, { name: 'kelp', network: 'baseSepolia', follow: `${A}/kelp`, title: 'Kelp surveys' });
assert.deepEqual([made.name, made.url, made.mcp, made.personal], ['kelp-sepolia', 'https://fangorn.network/apps/kelp-sepolia', 'https://fangorn.network/apps/kelp-sepolia/mcp', false]);
// it also follows <owner>/kelp (its agent card's repo, worker/cards.js) and relays: the personal app takes only <owner>/me
assert.deepEqual(fp.apps['kelp-sepolia'].config, { name: 'Kelp surveys', network: 'baseSepolia', follow: [`${a_}/kelp`, `${ME}/kelp`], publishPerDay: 500 });
assert.equal(fp.apps['kelp-sepolia'].owner, ME);

for (const [input, status, why] of [
  [{ name: 'kelp' }, 409, /already/], [{ name: 'taken' }, 409, /already/],
  [{ name: 'void', follow: `${A}/nothing` }, 400, /no commits/],
  [{ name: 'u-mine' }, 400, /personal/], [{ name: 'Bad' }, 400, /name/],
  [{ name: 'pub', publishPerDay: 501 }, 403, /up to 500/],
  [{ name: 'pub', network: 'base', publishPerDay: 5 }, 403, /real gas/],
  [{ name: 'pub', publishView: 'v' }, 403, /publishView/],
  [{ name: 'raw', x402: { payTo: ME, routes: {} } }, 400, /set prices/],
  [{ name: 'priced', prices: { 'GET /secret': '$1' } }, 400, /can price/], [{ name: 'priced', prices: { 'GET /search': '1 dollar' } }, 400, /price like/],
]) await assert.rejects(a.create(ME, { network: 'baseSepolia', follow: `${A}/kelp`, ...input }), (e) => e.status === status && why.test(e.message), JSON.stringify(input));

// follow rules beyond one repo: a publisher's everything, a name from anyone, prefixes. Only a single named repo has to
// exist already; rules are taken as given (they're for repos to come too).
const ruled = await a.create(YOU, { name: 'rules', network: 'baseSepolia', follow: [`${A}/*`, '*/kelp-surveys', 'nothing', `${A}/lb-*`, 'eonet-*', 'kelp-surveys', `${YOU}/brand-new`] }); // their own repo may be new: it starts with its first publish
assert.deepEqual(ruled.config.follow, [`${a_}/*`, 'kelp-surveys', 'nothing', `${a_}/lb-*`, 'eonet-*', `${YOU}/brand-new`, `${YOU}/rules`]);
for (const [follow, why] of [
  ['*', /every repo/], ['*/*', /every repo/], ['ab*', /at least 3/], ['0x12/kelp', /0x address/], [`${A}/a b`, /repo name/], ['/^x/', /0x address/],
]) await assert.rejects(a.create(YOU, { name: 'bad-rule', network: 'baseSepolia', follow: [follow] }), (e) => e.status === 400 && why.test(e.message), follow);
await a.remove(YOU, 'rules-sepolia');
// an owner's own everything already covers the card repo; publishPerDay 0 is kept (no relaying), not defaulted
{
  const c = (await a.create(YOU, { name: 'mine', network: 'baseSepolia', follow: [`${YOU}/*`], publishPerDay: 0 })).config;
  assert.deepEqual([c.follow, c.publishPerDay], [[`${YOU}/*`], undefined]);
}
await a.remove(YOU, 'mine-sepolia');
// ...and goes to the pool as every repo of theirs but `me` (private data, read only through the personal app)
{
  await a.create(YOU, { name: 'all', network: 'baseSepolia', follow: [`${YOU}/*`] });
  const [rule] = fp.apps['all-sepolia'].config.follow, re = new RegExp(rule.slice(1, -1));
  assert.deepEqual([re.test(`${YOU}/recipes`), re.test(`${YOU}/me`), re.test(`${YOU}/meals`), re.test(`${a_}/recipes`)], [true, false, true, false]);
  assert.deepEqual((await a.get(YOU, 'all-sepolia')).config.follow, [`${YOU}/*`]);
  assert.deepEqual((await a.update(YOU, 'all-sepolia', { title: 'All' })).config.follow, [`${YOU}/*`], 'an update reads it back as written');
  await a.remove(YOU, 'all-sepolia');
}
for (const follow of [`${YOU}/me`, 'me', `${A}/me`]) {
  await assert.rejects(a.create(YOU, { name: 'peek', network: 'baseSepolia', follow: [follow] }), (e) => e.status === 400 && /private data/.test(e.message), follow);
}
// private: sealed by the pool, no card, fixed once made; with prices it sells its reads
{
  const cards = [];
  const pa = apps({ ...ctx, bindCard: async (s) => { cards.push(s.name); return { repo: 'r' }; } });
  const p = await pa.create(YOU, { name: 'diary', network: 'baseSepolia', follow: [`${YOU}/diary`], private: true });
  assert.deepEqual([p.private, fp.apps['diary-sepolia'].config.private, p.card, cards], [true, true, undefined, []]);
  await assert.rejects(pa.update(YOU, 'diary-sepolia', { private: false }), (e) => e.status === 400 && /stays/.test(e.message));
  assert.equal((await pa.update(YOU, 'diary-sepolia', { title: 'Diary' })).config.private, true, 'other changes keep it private');
  await pa.remove(YOU, 'diary-sepolia');
  const sold = await pa.create(YOU, { name: 'diary', network: 'baseSepolia', follow: [`${YOU}/diary`], private: true, prices: { 'POST /mcp/*': '$1' } });
  assert.deepEqual([sold.private, fp.apps['diary-sepolia'].config.x402.routes, cards], [true, { 'POST /mcp/*': '$1' }, []], 'private and paid: sealed, priced, still unlisted');
  await pa.remove(YOU, 'diary-sepolia');
  for (const [input, why] of [[{ publishView: 'v' }, /view/], [{ private: 'yes' }, /true or false/]]) {
    await assert.rejects(pa.create(YOU, { name: 'diary', network: 'baseSepolia', follow: [`${YOU}/diary`], private: true, ...input }), (e) => e.status === 400 && why.test(e.message), JSON.stringify(input));
  }
}

// publishing within the plan, and prices: x402 to the owner on Base
const sold = await a.create(ME, { name: 'sold', network: 'baseSepolia', follow: `${A}/kelp`, publishPerDay: 50, instructions: 'Kelp surveys. Search e.g. "kelp near Monterey".', prices: { 'GET /search': '$0.001', 'POST /mcp/*': '$0.01' } });
{
  const { routes, ...rest } = fp.apps['sold-sepolia'].config.x402;
  assert.deepEqual(rest, { payTo: PAID_TO, network: 'eip155:8453', facilitator: 'https://facilitator.payai.network' });
  assert.deepEqual(priceTable(routes), { 'GET /search': '$0.001', 'POST /mcp/*': '$0.01' });
  // discovery metadata: the app's own title and description, the x402 bazaar extension, no facilitator named
  const m = routes['POST /mcp/*'], g = routes['GET /search'];
  assert.equal(m.serviceName, 'sold');
  assert.equal(m.description, 'Kelp surveys. Search e.g. "kelp near Monterey".');
  assert.deepEqual(m.extensions.bazaar.info.input, { type: 'mcp', toolName: 'search', description: BASE.search.description, transport: 'streamable-http', inputSchema: m.extensions.bazaar.info.input.inputSchema, example: { query: 'kelp near Monterey' } });
  assert.deepEqual(m.extensions.bazaar.info.input.inputSchema, BASE.search.inputSchema);
  assert.deepEqual(Object.keys(g.extensions.bazaar.schema.properties.input.properties.queryParams.properties).sort(), ['k', 'keywords', 'mode', 'q', 'type']);
  assert.deepEqual(g.extensions.bazaar.info.input, { type: 'http', method: 'GET', queryParams: { q: 'kelp near Monterey' } });
}
assert.deepEqual(payToAsked, [YOU, ME]); // YOU: the private app sold above
assert.equal(sold.config.publishPerDay, 50);
await assert.rejects(a.create(ME, { name: 'third', network: 'baseSepolia', follow: `${A}/kelp` }), /2 views already/);
// publishing on mainnet isn't open to anyone yet
await assert.rejects(a.create(YOU, { name: 'main', network: 'base', follow: `${A}/kelp`, publishPerDay: 500 }), (e) => e.status === 403 && /not open yet/.test(e.message));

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
assert.deepEqual(priceTable(fp.apps['sold-sepolia'].config.x402.routes), { 'GET /search': '$0.001', 'POST /mcp/*': '$0.01' });
assert.equal(fp.apps['sold-sepolia'].config.x402.routes['GET /search'].serviceName, 'Sold out', 'a new title reaches the discovery metadata');
u = await a.update(ME, 'sold-sepolia', { prices: null });
assert.equal(fp.apps['sold-sepolia'].config.x402, undefined);
// the account page's Access: one price on search, MCP tool calls and the full download, and {} back to public
const paid = { 'GET /search': '$0.02', 'POST /mcp/*': '$0.02', 'GET /view.json': '$0.02' };
await a.update(ME, 'sold-sepolia', { prices: paid });
assert.deepEqual(priceTable(fp.apps['sold-sepolia'].config.x402.routes), paid);
assert.equal(fp.apps['sold-sepolia'].config.x402.routes['GET /view.json'].extensions.bazaar.info.input.method, 'GET');
await a.update(ME, 'sold-sepolia', { prices: {} });
assert.equal(fp.apps['sold-sepolia'].config.x402, undefined);

// the CLI's PUT: create-or-update by pool name; the network must match the name
await route(a, 'PUT', '/api/apps/kelp-sepolia', ME, { network: 'baseSepolia', follow: [`${A}/kelp`, `${A}/kelp2`] });
assert.deepEqual(fp.apps['kelp-sepolia'].config.follow, [`${a_}/kelp`, `${a_}/kelp2`, `${ME}/kelp`]);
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
await assert.rejects(a.remove(ME, 'u-abc0000000-sepolia'), (e) => e.status === 400 && /personal app stays/.test(e.message));

assert.equal(routesOf({}), null);
console.log('apps ok');

// free is the personal app: any other app needs a monthly limit and USDC in the wallet (worker/wallet.js), to make or to resume
{
  const broke = '0x3333333333333333333333333333333333333333';
  setTiers({ free: { views: 0 } });
  const a2 = apps(ctx);
  const freebie = (o) => a2.create(broke, { name: 'freebie', network: 'baseSepolia', follow: `${A}/kelp`, ...o });
  const needs = (k) => (e) => e.status === 403 && e.body?.[k] === true;
  wallets[broke] = { usdc: 1.02 };
  await assert.rejects(freebie(), (e) => needs('needsLimit')(e) && /max_usd_month/.test(e.message)); // never charged without their say
  await assert.rejects(freebie({ monthlyLimit: 0.05 }), needs('needsLimit'));
  await assert.rejects(freebie({ monthlyLimit: 'lots' }), (e) => e.status === 400);
  wallets[broke] = { usdc: 0.05 };
  await assert.rejects(freebie({ monthlyLimit: 1 }), (e) => needs('needsFunds')(e) && /you have \$0\.05/.test(e.message));
  assert.equal(wallets[broke].limit, undefined); // refused: the limit isn't set either
  wallets[broke] = { usdc: 1.02 }; // no $1 minimum, no top-up: the wallet's USDC is enough
  const made2 = await freebie({ monthlyLimit: 1 });
  assert.deepEqual([made2.name, wallets[broke].limit, 'monthlyLimit' in made2.config], ['freebie-sepolia', 1, false]);
  await a2.update(broke, 'freebie-sepolia', { paused: true });
  wallets[broke] = { usdc: 0.5, limit: 1, owed: 0.45 }; // it wouldn't cover what's owed and a start
  await assert.rejects(a2.update(broke, 'freebie-sepolia', { paused: false }), needs('needsFunds'));
  await assert.rejects(a2.action(broke, 'freebie-sepolia', 'resume'), needs('needsFunds'));
  wallets[broke] = { usdc: 5, limit: 1, spent: 1 };
  await assert.rejects(a2.action(broke, 'freebie-sepolia', 'resume'), needs('needsLimit'));
  assert.equal((await a2.update(broke, 'freebie-sepolia', { paused: false, monthlyLimit: 2 })).config.paused, false);
  // removing takes the last bill first
  await a2.remove(broke, 'freebie-sepolia');
  assert.ok(billed.includes('freebie-sepolia'));
  console.log('apps per plan ok');
}

// the free tier alone (no payments taken, BILLING unset): free.views apps besides the personal one, no wallet needed
{
  const free = '0x4444444444444444444444444444444444444444';
  setTiers({ free: { views: 1 } });
  const a3 = apps({ ...ctx, metered: false, billNow: undefined });
  assert.equal((await a3.create(free, { name: 'onlyone', network: 'baseSepolia', follow: `${A}/kelp` })).name, 'onlyone-sepolia');
  await assert.rejects(a3.create(free, { name: 'second', network: 'baseSepolia', follow: `${A}/kelp` }), (e) => e.status === 409 && /free tier has one view/.test(e.message));
  await a3.update(free, 'onlyone-sepolia', { paused: true });
  assert.equal((await a3.update(free, 'onlyone-sepolia', { paused: false })).config.paused, false);
  await a3.remove(free, 'onlyone-sepolia');
  assert.equal((await a3.create(free, { name: 'second', network: 'baseSepolia', follow: `${A}/kelp` })).name, 'second-sepolia');
  console.log('free tier ok');
}

// both tiers (payments on): the first free.views apps are free, the next ones pay as they go, up to payg.views
{
  const both = '0x5555555555555555555555555555555555555555';
  setTiers({ free: { views: 1 }, payg: { views: 2 } });
  assert.deepEqual([viewLimits(true), viewLimits(false)], [{ free: 1, most: 2 }, { free: 1, most: 1 }]);
  const a4 = apps(ctx);
  assert.equal((await a4.create(both, { name: 'alpha', network: 'baseSepolia', follow: `${A}/kelp` })).name, 'alpha-sepolia'); // no USDC, no matter
  await assert.rejects(a4.create(both, { name: 'beta', network: 'baseSepolia', follow: `${A}/kelp` }), (e) => e.status === 403 && e.body?.needsLimit === true && /past the free one/.test(e.message));
  wallets[both] = { usdc: 5, limit: 1 };
  assert.equal((await a4.create(both, { name: 'beta', network: 'baseSepolia', follow: `${A}/kelp` })).name, 'beta-sepolia');
  await assert.rejects(a4.create(both, { name: 'toomany', network: 'baseSepolia', follow: `${A}/kelp` }), (e) => e.status === 409 && /2 views already/.test(e.message));
  // out of USDC: the free one still resumes, the paid one waits for some
  wallets[both] = { usdc: 0, limit: 1 };
  for (const n of ['alpha-sepolia', 'beta-sepolia']) await a4.update(both, n, { paused: true });
  assert.equal((await a4.update(both, 'alpha-sepolia', { paused: false })).config.paused, false);
  await assert.rejects(a4.update(both, 'beta-sepolia', { paused: false }), (e) => e.body?.needsFunds === true);
  setTiers(TIERS);
  console.log('tiers ok');
}
