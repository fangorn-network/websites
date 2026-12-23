// Run: node worker/gateway.test.mjs
// /api/publish (worker/gateway.js): a Fangorn token publishes through whichever app takes the repo, or into `me` through
// the caller's personal app, made on first use; metered against the plan; past it, paid per publish over x402.
import assert from 'node:assert';
import { publish, mcpPublish, shapeOf, personalName, ensurePersonal, addPrivateRepo, removePrivateRepo, privateReposOf } from './gateway.js';
import { setTiers } from '../src/tiers.js';
import { grants } from './grants.js';
import { meter, limits } from './meter.js';
import { priced } from './x402.js';
import { poolOf } from './pool.js';
import { kv, storage, fakePool, fakeFacilitator, payFor } from './testing.mjs';

const ME = '0xAbC0000000000000000000000000000000000001', NET = 'eip155:84532';
const store = grants(kv());
const token = await store.issueGlobal({ address: ME, wallet: 'w1', user: 'u1' });
const appToken = await store.issue({ address: ME, wallet: 'w1', user: 'u1' }, 'https://x.fangorn.network', ['me']);
const meters = new Map(), meterOf = (a) => { if (!meters.has(a)) meters.set(a, meter(storage())); return meters.get(a); };
const fac = fakeFacilitator(NET);
const x402 = priced('POST /api/publish', { payTo: '0x000000000000000000000000000000000000dEaD', network: NET, facilitatorClient: fac });

const fp = fakePool({ apps: {
  'logs-sepolia': { config: { network: 'baseSepolia', follow: ['lb-*'], publishPerDay: 5000 } },
  'watchroom': { runtime: 'dedicated', url: 'https://watchroom.fangorn.network', config: { network: 'baseSepolia', follow: [`${ME}/watchroom`], publishPerDay: 10 } },
} });
const seenDedicated = [];
const ctx = {
  grants: store, meter: meterOf, pool: poolOf({ fetcher: fp.fetcher, token: 'admin' }), x402, waitUntil: (p) => p,
  fetcher: async (url, init) => { seenDedicated.push({ url, auth: init.headers.authorization, grant: await store.of(init.headers.authorization.slice(7)) }); return new Response(JSON.stringify({ txHash: '0xd' }), { status: 200 }); },
};
const post = (body, headers = {}) => new Request('https://fangorn.network/api/publish', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const call = async (body, headers) => { const res = await publish(ctx, token, body, post(body, headers)); return { res, out: await res.clone().json() }; };
const rec = (id) => ({ id, type: 'note', payload: { text: id } });

// shape
assert.deepEqual(shapeOf({ repo: 'a', record: rec('1') }).repos, ['a']);
assert.equal(shapeOf({ commits: [{ repo: 'a', records: [rec('1')] }, { repo: 'b', records: [rec('2')] }] }).commits, 2);
assert.throws(() => shapeOf({ record: rec('1') }), /name the repo/);
// deletes are a publish with no records: one commit each
assert.deepEqual([shapeOf({ repo: 'a', deletes: ['1'] }).commits, shapeOf({ repo: 'a', replace: true }).repos], [1, ['a']]);
assert.equal(shapeOf({ commits: [{ repo: 'a', deletes: ['1'] }, { repo: 'b', records: [rec('2')] }] }).commits, 2);
assert.throws(() => shapeOf({ repo: 'a', deletes: [] }), /at least one/);
assert.throws(() => shapeOf({ repo: 'a', replace: 'yes' }), /at least one/);

// tokens: none, and an app's grant, are refused
await assert.rejects(publish(ctx, 'fgn_nope', { repo: 'a', record: rec('1') }, post({})), (e) => e.status === 401);
await assert.rejects(publish(ctx, appToken, { repo: 'me', record: rec('1') }, post({})), (e) => e.status === 403);

// 0. a repo none of their apps follows, other than `me`: refused, saying to make an app over it; no personal app made
await assert.rejects(call({ repo: 'notes', record: rec('n0') }), (e) => e.status === 404 && /make an app that follows it/.test(e.message) && e.body.needsApp[0] === 'notes');
assert.equal(fp.apps[personalName(ME)], undefined);

// 1. into `me`: the personal app is made (no hostname, owned by them, following <address>/me only), and it publishes
let { res, out } = await call({ repo: 'me', record: rec('n1') });
const personal = personalName(ME);
assert.equal(res.status, 200, JSON.stringify(out));
assert.deepEqual(out.via, { app: personal, runtime: 'pool', created: true });
assert.deepEqual(fp.apps[personal].config.follow, [`${ME.toLowerCase()}/me`]);
assert.equal(fp.apps[personal].owner, ME.toLowerCase());
assert.equal(fp.apps[personal].config.publishPerDay, limits().publishesPerMonth);
const sent = fp.published.at(-1);
assert.equal(sent.app, personal);
assert.match(sent.auth, /^Bearer fgn_d_/);           // a derived grant, not their token
assert.equal(await store.of(sent.auth.slice(7)), null); // dropped once the forward is done
assert.deepEqual(fp.runs, [personal]);                  // indexed now, not on the next alarm
assert.equal(sent.body.app, undefined);

// again: no second app
({ out } = await call({ repo: 'me', record: rec('n2') }));
assert.equal(out.via.created, undefined);

// 2. a repo an app follows (lb-*) goes to that app, not the personal one; `app` picks
({ out } = await call({ repo: 'lb-alerts', record: rec('a1') }));
assert.equal(out.via.app, 'logs-sepolia');
({ out } = await call({ app: 'logs', repo: 'lb-alerts', record: rec('a2') }));
assert.equal(out.via.app, 'logs-sepolia');
await assert.rejects(call({ app: 'logs', repo: 'me', record: rec('x') }), /doesn't take/);

// 3. a dedicated app: forwarded over HTTPS with a derived grant for exactly that repo
({ out } = await call({ app: 'watchroom', repo: 'watchroom', record: rec('w1') }));
assert.deepEqual(out.via, { app: 'watchroom', runtime: 'dedicated' });
assert.equal(seenDedicated[0].url, 'https://watchroom.fangorn.network/publish');
assert.deepEqual([seenDedicated[0].grant.kind, seenDedicated[0].grant.repos, seenDedicated[0].grant.perDay], ['derived', ['watchroom'], 1]);

// scopes: a "Your data" token publishes into `me`, and nowhere else
const dataToken = await store.issueGlobal({ address: ME, wallet: 'w1', user: 'u1' }, 'data');
assert.equal((await publish(ctx, dataToken, { repo: 'me', record: rec('d1') }, post({}))).status, 200);
await assert.rejects(publish(ctx, dataToken, { repo: 'lb-alerts', record: rec('d2') }, post({})), (e) => e.status === 403 && /"Everything"/.test(e.message));
await assert.rejects(publish(ctx, dataToken, { commits: [{ repo: 'me', records: [rec('d3')] }, { repo: 'lb-alerts', records: [rec('d4')] }] }, post({})), (e) => e.status === 403);

// audiences: a token for fangorn.network and the personal app publishes; one made for another app alone doesn't
const forSite = await store.issueGlobal({ address: ME, wallet: 'w1', user: 'u1' }, 'data', { aud: ['site', `pool:${personalName(ME)}`], name: 'laptop' });
assert.equal((await publish(ctx, forSite, { repo: 'me', record: rec('a1') }, post({}))).status, 200);
const forShop = await store.issueGlobal({ address: ME, wallet: 'w1', user: 'u1' }, 'data', { aud: ['pool:shop'], name: 'shop' });
await assert.rejects(publish(ctx, forShop, { repo: 'me', record: rec('a2') }, post({})), (e) => e.status === 401);

// a signed-in session (the account page): a grant resolved by the caller, not a token; same route, same meter
({ out } = await (async () => { const res = await publish(ctx, { kind: 'global', address: ME, wallet: 'w1', user: 'u1' }, { repo: 'me', record: rec('s1') }, post({})); return { out: await res.json() }; })());
assert.equal(out.via.app, personal);
assert.match(fp.published.at(-1).auth, /^Bearer fgn_d_/);

// ensurePersonal: the account page's call at sign-in; idempotent
const OTHER = '0xDeF0000000000000000000000000000000000002';
assert.deepEqual(await ensurePersonal(ctx, OTHER), { name: personalName(OTHER), created: true, paused: false, repos: ['me'] });
assert.equal((await ensurePersonal(ctx, OTHER)).created, false);
// one made when personal apps followed everything (<address>/*) is moved to `me`, the rest of its config kept
fp.apps[personalName(OTHER)].config = { ...fp.apps[personalName(OTHER)].config, follow: [`${OTHER.toLowerCase()}/*`], instructions: 'kept' };
await ensurePersonal(ctx, OTHER);
assert.deepEqual(fp.apps[personalName(OTHER)].config.follow, [`${OTHER.toLowerCase()}/me`]);
assert.equal(fp.apps[personalName(OTHER)].config.instructions, 'kept');
assert.equal(fp.apps[personalName(OTHER)].config.private, true);
// one made before personal apps were private is made private
fp.apps[personalName(OTHER)].config = { ...fp.apps[personalName(OTHER)].config, private: undefined };
await ensurePersonal(ctx, OTHER);
assert.equal(fp.apps[personalName(OTHER)].config.private, true);

// private repos: the personal app follows them beside `me`, up to the tier's privateRepos; publishes into one go there
{
  const o = OTHER.toLowerCase();
  await assert.rejects(addPrivateRepo(ctx, OTHER, 'Bad Name'), (e) => e.status === 400);
  assert.deepEqual(await addPrivateRepo(ctx, OTHER, 'recipes'), ['me', 'recipes']);
  assert.deepEqual(await addPrivateRepo(ctx, OTHER, 'recipes'), ['me', 'recipes']); // again: as it was
  assert.deepEqual(fp.apps[personalName(OTHER)].config.follow, [`${o}/me`, `${o}/recipes`]);
  assert.deepEqual([(await ensurePersonal(ctx, OTHER)).repos, fp.apps[personalName(OTHER)].config.follow.length], [['me', 'recipes'], 2]); // sign-in keeps them
  assert.deepEqual(privateReposOf({ follow: [`${o}/*`, `${o}/notes`, '0x1111111111111111111111111111111111111111/x'] }, OTHER), ['me', 'notes']);
  setTiers({ free: { privateRepos: 1 } });
  await assert.rejects(addPrivateRepo(ctx, OTHER, 'receipts'), (e) => e.status === 409 && /1 private repos/.test(e.message));
  setTiers(null);
  await assert.rejects(removePrivateRepo(ctx, OTHER, 'me'), (e) => e.status === 400);
  await assert.rejects(removePrivateRepo(ctx, OTHER, 'nope'), (e) => e.status === 404);
  assert.deepEqual(await removePrivateRepo(ctx, OTHER, 'recipes'), ['me']);
  // a repo one of their views already relays isn't taken over
  await assert.rejects(addPrivateRepo(ctx, ME, 'watchroom'), (e) => e.status === 409 && /already served/.test(e.message));
}

// a failed forward gives the reservation back
const used = (await meterOf(ME).state()).used.commits;
fp.apps[personal].config.publishPerDay = 100;
const failing = { ...ctx, pool: poolOf({ fetcher: fakePool({ apps: fp.apps, publish: () => new Response(JSON.stringify({ error: 'nope' }), { status: 422 }) }).fetcher, token: 'a' }) };
const bad = await publish(failing, token, { repo: 'me', record: rec('z') }, post({}));
assert.equal(bad.status, 422);
assert.equal((await meterOf(ME).state()).used.commits, used);

// 4. past the plan: 402 with x402 requirements; paid, it goes through and is recorded
await meterOf(ME).reserve({ commits: limits().publishesPerMonth - (await meterOf(ME).state()).used.commits, bytes: 0 });
({ res, out } = await call({ repo: 'me', record: rec('p1') }));
assert.equal(res.status, 402);
assert.match(out.error, /free publishes are used/);
assert.equal(out.price, '$0.01');
const { required, signature } = await payFor(res);
assert.deepEqual([required.accepts[0].amount, required.accepts[0].network], ['10000', NET]); // $0.01, 6 decimals
const before = fp.published.length;
({ res, out } = await call({ repo: 'me', record: rec('p1') }, { 'payment-signature': signature }));
assert.equal(res.status, 200, JSON.stringify(out));
assert.equal(fp.published.length, before + 1);
assert.deepEqual(out.usage, { paid: '$0.01' });
assert.ok(res.headers.get('payment-response'));
const s = await meterOf(ME).state();
assert.deepEqual([s.used.paid.commits, s.used.paid.usd], [1, 0.01]);
assert.equal(s.payments[0].tx, '0xpaid');
assert.equal(fac.settled.length, 1);

// a paid publish whose forward fails is not settled
await publish(failing, token, { repo: 'me', record: rec('q') }, post({}, { 'payment-signature': (await payFor((await call({ repo: 'me', record: rec('q') })).res)).signature }));
assert.equal(fac.settled.length, 1);

// with a monthly limit: charged to their wallet, no payment asked (so a cron with only its token keeps publishing), up to it
{
  const owed = async () => (await meterOf(ME).account()).owed, settled = fac.settled.length, collected = [];
  ctx.collect = async (a) => { collected.push(a); };
  await meterOf(ME).setLimit(0.02);
  ({ res, out } = await call({ repo: 'me', record: rec('b1') }));
  assert.equal(res.status, 200, JSON.stringify(out));
  assert.deepEqual([out.usage, await owed(), fac.settled.length, collected], [{ paid: '$0.01' }, 0.01, settled, [ME]]);
  assert.equal((await meterOf(ME).state()).used.paid.commits, 2); // the x402 one above, and this
  // a forward that fails, or throws, isn't owed
  assert.equal((await publish(failing, token, { repo: 'me', record: rec('b2') }, post({}))).status, 422);
  const down = { ...ctx, pool: { ...ctx.pool, app: async () => { throw new Error('pool down'); } } };
  await assert.rejects(publish(down, token, { repo: 'me', record: rec('b2') }, post({})), /pool down/);
  assert.equal(await owed(), 0.01);
  // a token that can't pay for things ("Your data": no `apps` scope) charges nothing
  assert.equal((await publish(ctx, dataToken, { repo: 'me', record: rec('b3') }, post({}))).status, 402);
  // nor does anything where payments are off
  await assert.rejects(publish({ ...ctx, x402: null }, token, { repo: 'me', record: rec('b3') }, post({})), (e) => e.status === 402);
  assert.equal(await owed(), 0.01);
  // the limit's last cent; then it's a 402 with a price, as before
  ({ out } = await call({ repo: 'me', record: rec('b4') }));
  assert.deepEqual([out.usage, await owed()], [{ paid: '$0.01' }, 0.02]);
  ({ res, out } = await call({ repo: 'me', record: rec('b5') }));
  assert.deepEqual([res.status, out.price], [402, '$0.01']);
  delete ctx.collect;
}

// unmetered (an app's agent card, worker/cards.js): goes through even with no x402, and counts against nothing
{
  const before = (await meterOf(ME).state()).used.commits;
  const res = await publish({ ...ctx, x402: null }, token, { app: 'logs', repo: 'lb-kelp', record: { id: '@card', type: 'card', payload: { url: 'https://x/card.json' } } }, post({}), { unmetered: true });
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal((await meterOf(ME).state()).used.commits, before);
}

// the free tier (no x402): past the allowance, a plain 402, and nothing to pay
await assert.rejects(publish({ ...ctx, x402: null }, token, { repo: 'me', record: rec('r') }, post({})), (e) => e.status === 402 && /more next month/.test(e.message));
// an app's /mcp with a Fangorn token: `publish` goes through the gateway, pinned to that app; anything else is the app's
{
  const fresh = { ...ctx, meter: () => meter(storage()) };
  const msg = (name, args, id = 7) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  assert.equal(await mcpPublish(fresh, token, msg('search', { query: 'x' }), post({}), personal), null);
  assert.equal(await mcpPublish(fresh, token, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, post({}), personal), null);
  assert.equal(await mcpPublish(fresh, token, null, post({}), personal), null);
  const out = await mcpPublish(fresh, token, msg('publish', { repo: 'me', record: rec('m1'), app: 'logs' }), post({}), personal);
  assert.equal(out.id, 7);
  assert.equal(out.result.isError, undefined, JSON.stringify(out));
  assert.equal(JSON.parse(out.result.content[0].text).via.app, personal); // the path's app, not the caller's `app`
  assert.equal(fp.published.at(-1).app, personal);
  assert.match(fp.published.at(-1).auth, /^Bearer fgn_d_/);
  // refusals come back as the tool's error, not a thrown one
  const bad = await mcpPublish(fresh, token, msg('publish', { record: rec('m2') }), post({}), personal);
  assert.equal(bad.result.isError, true);
  assert.match(bad.result.content[0].text, /name the repo/);
  const app = await mcpPublish(fresh, appToken, msg('publish', { repo: 'me', record: rec('m3') }), post({}), personal);
  assert.match(app.result.content[0].text, /app's grant/);
}
console.log('gateway ok');
