// Run: node worker/buy.test.mjs
// The MCP `buy` tool (worker/buy.js): a store app sells GET /file/* over x402 (westmarch's paywall, the one every app
// runs, with a fake facilitator); the buyer's own wallet signs exactly the price asked, the seller is paid, and the file
// comes back once as a 24-hour download link. Over max_usd it pays nothing; a failed payment charges nothing.
import assert from 'node:assert';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { buy, purchases, askOf } from './buy.js';
import { priced } from './x402.js';
import { fakeFacilitator } from './testing.mjs';
import { routesOf } from './apps.js';
import { pricesOf, PAID_ROUTES } from './agentApps.js';

const NET = 'eip155:84532', SELLER = '0x' + '5e'.repeat(20), PUB = '0x' + 'ab'.repeat(20);
let song = new TextEncoder().encode('ID3 pretend this is an mp3');

// GET /file/* can be priced, and a per-call price covers it.
assert.ok(PAID_ROUTES.includes('GET /file/*'));
assert.deepEqual(Object.keys(routesOf(pricesOf(1.5))), PAID_ROUTES);

// A KV with what buy.js uses.
const kv = () => {
  const m = new Map();
  return { m, put: async (k, v, o) => m.set(k, { v, o }), getWithMetadata: async (k) => { const e = m.get(k); return e ? { value: e.v.buffer.slice(e.v.byteOffset, e.v.byteOffset + e.v.byteLength), metadata: e.o.metadata } : { value: null, metadata: null }; } };
};

// A store: one private app selling one sealed song at $1.50, through the real paywall.
const fac = fakeFacilitator(NET);
let failSettle = false;
const wall = priced('GET /file/*', { payTo: SELLER, network: NET, facilitator: 'https://fac', facilitatorClient: fac });
const asked = [];
const pool = {
  routes: async (publisher, repo) => (publisher === PUB && repo === 'artist-songs-sealed' ? [{ name: 'public-shop' }, { name: 'artist-store' }] : []),
  app: async (name, path, init = {}) => {
    asked.push({ name, path, paid: Boolean(init.headers?.['PAYMENT-SIGNATURE'] ?? init.headers?.['payment-signature']) });
    if (name === 'public-shop') return new Response(JSON.stringify({ error: 'sealed: not this app\'s' }), { status: 404 });
    const req = new Request(`https://${name}.pool${path}`, { method: 'GET', headers: init.headers });
    if (!path.startsWith(`/file/${PUB}/artist-songs-sealed/`)) return new Response('{}', { status: 404 });
    return wall.charge(req, '$1.5', async () => (failSettle ? new Response('{"error":"boom"}', { status: 500 }) : new Response(song, {
      headers: { 'content-type': 'audio/mpeg', 'content-disposition': `attachment; filename="Orange Hum"; filename*=UTF-8''Orange%20Hum` },
    })));
  },
};
const account = privateKeyToAccount(generatePrivateKey());
const store = kv();
const ctx = { pool, signer: async () => account, keep: purchases(store).keep, site: 'https://fangorn.test', network: NET };
const grant = { kind: 'global', address: account.address, wallet: 'w1', scopes: ['me', 'publish', 'apps'] };
const args = { publisher: PUB, repo: 'artist-songs-sealed', id: 'orange-hum', max_usd: 1.5 };

// Over max_usd: refused before anything is signed.
await assert.rejects(buy(ctx, grant, { ...args, max_usd: 1 }), (e) => e.status === 402 && /costs \$1\.5/.test(e.message));
assert.equal(fac.verified.length, 0);

// Bought: the buyer's wallet pays the seller exactly $1.50, settled once, and the file is a link.
const out = await buy(ctx, grant, args);
assert.equal(fac.settled.length, 1);
assert.equal(fac.settled[0].payTo, SELLER);
assert.equal(fac.settled[0].amount, '1500000');
assert.deepEqual([out.title, out.mime, out.bytes, out.price_usd], ['Orange Hum', 'audio/mpeg', song.length, 1.5]);
assert.equal(out.receipt?.transaction, '0xpaid');
assert.equal(out.receipt?.payer, account.address);
assert.match(out.download_url, /^https:\/\/fangorn\.test\/api\/purchases\/[0-9a-f]{48}$/);
// it skipped the shop window (404) and paid the store, once
assert.deepEqual(asked.map((a) => [a.name, a.paid]), [['public-shop', false], ['artist-store', false], ['public-shop', false], ['artist-store', false], ['artist-store', true]]);

// The link serves the file as an attachment; a made-up key doesn't.
const res = await purchases(store).serve(out.download_url.split('/').pop());
assert.equal(res.headers.get('content-type'), 'audio/mpeg');
assert.match(res.headers.get('content-disposition'), /attachment; filename="Orange Hum"/);
assert.deepEqual(new Uint8Array(await res.arrayBuffer()), song);
assert.equal(await purchases(store).serve('0'.repeat(48)), null);
assert.equal(await purchases(store).serve('../x'), null);
assert.equal([...store.m.values()][0].o.expirationTtl, 24 * 60 * 60);

// The store fails after verifying: never settled, nothing charged, and the agent is told so.
failSettle = true;
await assert.rejects(buy(ctx, grant, args), (e) => e.status === 402 && /Nothing was charged/.test(e.message));
assert.equal(fac.settled.length, 1);
failSettle = false;

// Wrong network, nothing that sells it, bad arguments.
await assert.rejects(buy({ ...ctx, network: 'eip155:8453' }, grant, args), (e) => e.status === 502 && /wants payment on eip155:84532/.test(e.message));
await assert.rejects(buy(ctx, grant, { ...args, repo: 'nope' }), (e) => e.status === 404);
await assert.rejects(buy(ctx, grant, { ...args, max_usd: 0 }), (e) => e.status === 400);
await assert.rejects(buy(ctx, grant, { ...args, publisher: 'artist' }), (e) => e.status === 400);
await assert.rejects(buy(ctx, { ...grant, wallet: undefined }, args), (e) => e.status === 403);

// askOf ignores a 402 that isn't x402 v2.
assert.equal(askOf(new Response('{}', { status: 402 }), {}), null);

// Exact decoded limit through paid delivery and the temporary link.
song = new Uint8Array(25 * 1024 * 1024).fill(0xab);
song[song.length - 1] = 0xcd;
const large = await buy(ctx, grant, args);
const download = await purchases(store).serve(large.download_url.split('/').pop());
assert.equal(large.bytes, song.length);
assert.ok(Buffer.from(await download.arrayBuffer()).equals(song));

console.log('buy: ok');
