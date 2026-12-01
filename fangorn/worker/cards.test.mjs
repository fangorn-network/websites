// Run: node worker/cards.test.mjs
// Agent cards for pooled apps (worker/cards.js): the card names the owner's card repo the way the registry checks it,
// bindCard commits `@card` pointing at the served card, and /api/apps binds one for each new app without failing on it.
import assert from 'node:assert';
import { CARD_RECORD, FANGORN_REPO_EXTENSION, SupportedNetworks } from '@fangorn-network/sdk';
import { cardFor, cardPathOf, cardRepoOf, bindCard, CARD_PATH } from './cards.js';
import { apps, route } from './apps.js';
import { poolOf } from './pool.js';
import { fakePool } from './testing.mjs';

const ME = '0xAbC0000000000000000000000000000000000001', A = '0x7699006dad0cc3d9b898f5362e8f11e8d8c89930';
const SITE = 'https://sepolia.fangorn.network', network = SupportedNetworks.baseSepolia;

// the path, the repo
assert.equal(cardPathOf('/apps/kelp-sepolia/.well-known/agent-card.json'), 'kelp-sepolia');
assert.equal(cardPathOf('/apps/kelp-sepolia/mcp'), null);
assert.equal(cardRepoOf('kelp-sepolia'), 'kelp');

// the card: the registry keeps it only if publisher, repo, chainId and dataRegistry match (westmarch repos.js cardOf)
const s = { name: 'kelp-sepolia', owner: ME, config: { name: 'Kelp surveys', network: 'baseSepolia', follow: [`${A}/kelp`, 'tides', `${A}/*`, 'reef*'] } };
const card = cardFor(s, { site: SITE, network });
assert.equal(card.name, 'Kelp surveys');
assert.equal(card.url, `${SITE}/apps/kelp-sepolia`);
assert.deepEqual(card.additionalInterfaces, [{ url: `${SITE}/apps/kelp-sepolia/mcp`, transport: 'MCP' }]);
assert.match(card.description, /0x7699.*\/kelp, tides repos from anyone, everything 0x7699.* publishes, repos named reef\* from anyone/);
assert.deepEqual(card.skills[0].tags, ['kelp', 'tides', 'reef']);
const ext = card.capabilities.extensions.find((e) => e.uri === FANGORN_REPO_EXTENSION).params;
assert.deepEqual(ext, { chainId: network.caip2, dataRegistry: network.dataRegistryContractAddress, publisher: ME.toLowerCase(), repo: 'kelp' });
assert.equal(cardFor({ ...s, config: { ...s.config, instructions: 'Kelp forest surveys, by site and date.' } }, { site: SITE, network }).description, 'Kelp forest surveys, by site and date.');
// a paid app's card says what it costs
const priced = cardFor({ ...s, config: { ...s.config, instructions: 'Kelp.', x402: { payTo: A, routes: { 'GET /search': '$0.01', 'POST /mcp/*': { price: '$0.01' } } } } }, { site: SITE, network });
assert.equal(priced.description, 'Kelp. Paid over x402 (USDC): GET /search $0.01, POST /mcp/* $0.01; connecting and listing tools are free.');
// none for a personal app, an app on Base, or one without an owner
assert.equal(cardFor({ ...s, name: 'u-abc-sepolia' }, { site: SITE, network }), null);
assert.equal(cardFor({ ...s, config: { ...s.config, network: 'base' } }, { site: SITE, network }), null);
assert.equal(cardFor({ ...s, owner: null }, { site: SITE, network }), null);

// bindCard: one @card record in the card repo, pointing at the served card
const sent = [];
const ok = (body) => async (b) => { sent.push(b); return new Response(JSON.stringify(body), { status: 200 }); };
assert.deepEqual(await bindCard(s, { site: SITE, publish: ok({ txHash: '0xtx' }) }), { repo: 'kelp', url: `${SITE}/apps/kelp-sepolia${CARD_PATH}`, txHash: '0xtx' });
assert.deepEqual(sent[0], { app: 'kelp-sepolia', repo: 'kelp', record: { id: CARD_RECORD, type: 'card', payload: { url: `${SITE}/apps/kelp-sepolia${CARD_PATH}` } } });
await assert.rejects(bindCard(s, { site: SITE, publish: async () => new Response(JSON.stringify({ error: 'paused' }), { status: 409 }) }), /kelp-sepolia's agent card: paused/);
assert.equal(await bindCard({ ...s, config: { ...s.config, network: 'base' } }, { site: SITE, publish: ok({}) }), null);

// /api/apps: a new app comes back with its card; a card that fails is reported, and the app is made anyway
const fp = fakePool();
let failing = false;
const bound = [];
const a = apps({
  pool: poolOf({ fetcher: fp.fetcher, token: 'admin' }), plan: async () => 'free', balance: async () => 10, freeApps: true, site: SITE,
  bindCard: async (st) => { bound.push(st.name); if (failing) throw new Error('relay down'); return bindCard(st, { site: SITE, publish: ok({ txHash: '0x1' }) }); },
});
const made = await a.create(ME, { name: 'kelp', network: 'baseSepolia', follow: `${A}/kelp` });
assert.deepEqual(made.card, { repo: 'kelp', url: `${SITE}/apps/kelp-sepolia${CARD_PATH}`, txHash: '0x1' });
failing = true;
const made2 = await a.create(ME, { name: 'tides', network: 'baseSepolia', follow: 'tides' });
assert.equal(made2.name, 'tides-sepolia');
assert.match(made2.cardError, /relay down/);
assert.ok(fp.apps['tides-sepolia'], 'the app is made even when its card is not');
// …and POST /api/apps/<name>/card binds it again
failing = false;
assert.deepEqual((await route(a, 'POST', '/api/apps/tides-sepolia/card', ME)).card.repo, 'tides');
// an app made before apps followed their card repo gets it (and relaying) first, so it can commit its card
fp.apps['old-sepolia'] = { owner: ME.toLowerCase(), config: { network: 'baseSepolia', follow: ['tides'] } };
await route(a, 'POST', '/api/apps/old-sepolia/card', ME.toLowerCase());
assert.deepEqual(fp.apps['old-sepolia'].config.follow, ['tides', `${ME.toLowerCase()}/old`]);
assert.equal(fp.apps['old-sepolia'].config.publishPerDay, 100);
// an update binds nothing
bound.length = 0;
await a.update(ME, 'kelp-sepolia', { title: 'Kelp' });
assert.deepEqual(bound, []);

console.log('cards ok');
