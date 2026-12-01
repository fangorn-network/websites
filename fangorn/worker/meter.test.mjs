// Run: node worker/meter.test.mjs
import assert from 'node:assert';
import { meter, priceOf, usd, planOf, MB, PLANS } from './meter.js';

const store = () => { const m = new Map(); return { get: async (k) => structuredClone(m.get(k)), put: async (k, v) => { m.set(k, structuredClone(v)); } }; };
let t = new Date('2026-11-29T12:00:00Z');
const m = meter(store(), { now: () => t });

assert.equal(priceOf({ commits: 1, bytes: 0 }), 0.01);
assert.equal(priceOf({ commits: 3, bytes: 2 * MB }), 0.13);
assert.equal(priceOf({ commits: 0, bytes: 1 }), 0.01); // the minimum
assert.equal(usd(0.13), '$0.13');
assert.equal(usd(0.0123456), '$0.012346');
assert.equal(planOf({ plan: 'pro', paidThrough: '2026-11-01' }, t), 'free');

// free: PLANS.free.commits a month; one past it doesn't fit and isn't counted
const FREE = PLANS.free.commits;
assert.deepEqual(await m.reserve({ commits: FREE - 1, bytes: 10 * MB }), { ok: true, plan: 'free' });
assert.deepEqual(await m.reserve({ commits: 2, bytes: 0 }), { ok: false, plan: 'free', due: 0.02 });
assert.deepEqual(await m.reserve({ commits: 1, bytes: 0 }), { ok: true, plan: 'free' });
assert.equal((await m.reserve({ commits: 1, bytes: 0 })).ok, false);
await m.release({ commits: 1, bytes: 0 });
assert.equal((await m.state()).used.commits, FREE - 1);
// bytes: 50 MB
assert.equal((await m.reserve({ commits: 1, bytes: 41 * MB })).ok, false);

await m.paid({ commits: 2, bytes: 0, usd: 0.02, tx: '0xp', network: 'eip155:8453' });
let s = await m.state();
assert.deepEqual(s.used.paid, { commits: 2, bytes: 0, usd: 0.02 });
assert.equal(s.payments[0].tx, '0xp');

// pro, 2 months; a second purchase extends from the end
await m.subscribe({ months: 2, usd: 18, tx: '0xs1', network: 'eip155:8453' });
assert.equal((await m.state()).plan, 'pro');
assert.equal((await m.state()).paidThrough, '2027-01-29T12:00:00.000Z');
assert.equal((await m.subscribe({ months: 1, usd: 9, tx: '0xs2' })).paidThrough, '2027-03-01T12:00:00.000Z'); // Jan 29 + 1 month, as Date counts it
assert.equal((await m.reserve({ commits: 500, bytes: 0 })).ok, true);

// a new month starts from nothing; past paidThrough it's free again
t = new Date('2027-06-01T00:00:00Z');
s = await m.state();
assert.deepEqual([s.plan, s.used.commits, s.month], ['free', 0, '2027-06']);

// a comped account is pro without paying, for state and reserve alike
assert.equal(planOf({}, t, 'pro'), 'pro');
assert.equal((await m.state({ comp: 'pro' })).plan, 'pro');
assert.deepEqual(await m.reserve({ commits: 500, bytes: 0 }, { comp: 'pro' }), { ok: true, plan: 'pro' });
assert.equal((await m.state()).plan, 'free');
console.log('meter ok');
