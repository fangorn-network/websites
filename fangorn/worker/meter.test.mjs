// Run: node worker/meter.test.mjs
import assert from 'node:assert';
import { meter, priceOf, usd, MB, limits } from './meter.js';
import { setTiers, tiersOf, TIERS } from '../src/tiers.js';

const store = () => { const m = new Map(); return { get: async (k) => structuredClone(m.get(k)), put: async (k, v) => { m.set(k, structuredClone(v)); } }; };
let t = new Date('2026-11-29T12:00:00Z');
const m = meter(store(), { now: () => t });

assert.equal(priceOf({ commits: 1, bytes: 0 }), 0.01);
assert.equal(priceOf({ commits: 3, bytes: 2 * MB }), 0.04);
assert.equal(priceOf({ commits: 0, bytes: 1 }), 0.01); // the minimum
assert.equal(usd(0.13), '$0.13');
assert.equal(usd(0.0123456), '$0.012346');

// free: the tier's publishes a month; one past it doesn't fit and isn't counted
const FREE = limits().publishesPerMonth;
assert.deepEqual(await m.reserve({ commits: FREE - 1, bytes: 10 * MB }), { ok: true });
assert.deepEqual(await m.reserve({ commits: 2, bytes: 0 }), { ok: false, due: 0.02, over: 'publishes' });
assert.deepEqual(await m.reserve({ commits: 1, bytes: 0 }), { ok: true });
assert.equal((await m.reserve({ commits: 1, bytes: 0 })).ok, false);
await m.release({ commits: 1, bytes: 0 });
assert.deepEqual([(await m.state()).used.commits, (await m.state()).used.stored], [FREE - 1, 10 * MB]);
assert.deepEqual((await m.state()).limits, { publishesPerMonth: TIERS.free.publishesPerMonth, storageBytes: TIERS.free.storageBytes });
// storage: the tier's bytes, in all
assert.equal((await m.reserve({ commits: 1, bytes: limits().storageBytes })).over, 'storage');
// the next day they haven't; the next month the publishes start again; what's stored stays
t = new Date('2026-11-30T00:00:01Z');
assert.equal((await m.reserve({ commits: 2, bytes: 0 })).over, 'publishes');
t = new Date('2026-12-01T00:00:01Z');
assert.deepEqual([(await m.state()).used.commits, (await m.state()).used.stored], [0, 10 * MB]);
assert.equal((await m.reserve({ commits: FREE, bytes: 0 })).ok, true);
t = new Date('2026-11-29T12:00:00Z');

await m.paid({ commits: 2, bytes: 0, usd: 0.02, tx: '0xp', network: 'eip155:8453' });
let s = await m.state();
assert.deepEqual(s.used.paid, { commits: 2, bytes: 0, usd: 0.02 });
assert.equal(s.payments[0].tx, '0xp');

// a new month starts from nothing
t = new Date('2027-06-01T00:00:00Z');
s = await m.state();
assert.deepEqual([s.used.commits, s.month], [0, '2027-06']);

// past the free tier, `prepaid` takes what's due from the balance, only when it's all there
{
  const b = meter(store(), { now: () => t });
  const at = async () => { const { balance, spend, used } = await b.state(); return [balance, spend.Publishes ?? 0, used.commits]; };
  await b.topUp({ usd: 0.03, tx: '0xt', network: 'eip155:8453' });
  assert.deepEqual(await b.reserve({ commits: FREE, bytes: 0, prepaid: true }), { ok: true }); // the free ones come first
  assert.deepEqual(await at(), [0.03, 0, FREE]);
  assert.deepEqual(await b.reserve({ commits: 1, bytes: 0 }), { ok: false, due: 0.01, over: 'publishes' }); // not prepaid: as before
  assert.deepEqual(await b.reserve({ commits: 1, bytes: 0, prepaid: true }), { ok: true, charged: 0.01 });
  assert.deepEqual(await at(), [0.02, 0.01, FREE]);
  assert.deepEqual(await b.reserve({ commits: 3, bytes: 0, prepaid: true }), { ok: false, due: 0.03, over: 'publishes' }); // never in part
  assert.deepEqual(await at(), [0.02, 0.01, FREE]);
  await b.release({ commits: 1, bytes: 0, charged: 0.01 }); // it failed: the money comes back, the free count stays
  assert.deepEqual(await at(), [0.03, 0, FREE]);
  assert.equal((await b.reserve({ commits: 3, bytes: 0, prepaid: true })).charged, 0.03); // down to exactly $0, and no further
  assert.equal((await b.reserve({ commits: 1, bytes: 0, prepaid: true })).ok, false);
  assert.deepEqual(await at(), [0, 0.03, FREE]);
  await b.paid({ commits: 3, bytes: 0, usd: 0.03, prepaid: true });
  const { used, payments } = await b.state();
  assert.deepEqual([used.paid, used.txs], [{ commits: 3, bytes: 0, usd: 0.03 }, 1]);
  assert.deepEqual(payments.map((p) => p.kind), ['topup']); // the top-up was the payment
}
{ // full storage costs the same way
  const b = meter(store(), { now: () => t });
  await b.topUp({ usd: 1, tx: '0xt', network: 'eip155:8453' });
  await b.reserve({ commits: 1, bytes: limits().storageBytes });
  assert.equal((await b.reserve({ commits: 1, bytes: 2 * MB, prepaid: true })).charged, 0.02);
}

// the tiers set the limits and the prices: an environment's TIERS overrides the file's
{
  setTiers('{"free":{"publishesPerMonth":2,"storageBytes":1000},"payg":{"publish":0.5}}');
  const m2 = meter(store(), { now: () => t });
  assert.equal((await m2.reserve({ commits: 2, bytes: 1000 })).ok, true);
  assert.deepEqual(await m2.reserve({ commits: 1, bytes: 0 }), { ok: false, due: 0.5, over: 'publishes' });
  setTiers(null);
  assert.equal(limits().publishesPerMonth, TIERS.free.publishesPerMonth);
  for (const bad of ['{"free":{"veiws":3}}', '{"pro":{}}', '{"free":{"views":-1}}', '{"free":{"views":"3"}}', '[]']) assert.throws(() => tiersOf(bad), /TIERS/, bad);
  assert.equal(tiersOf({ free: { views: 5 } }).free.publishesPerMonth, TIERS.free.publishesPerMonth);
}

// the landing page's estimator (src/estimate.js): inside the free tier it's $0; past it, each part at the tiers' prices
{
  const { estimate } = await import('../src/estimate.js');
  const rates = { idleMonth: 0.5, per1kSearches: 1, per1kRecords: 2 };
  const inside = estimate({ publishesPerMonth: 300, mbPerMonth: 50, views: 3, searchesPerDay: 100 }, TIERS, rates);
  assert.deepEqual([inside.total, inside.free, inside.paidViews, Math.round(inside.freeMonths)], [0.25, true, 0, 20]); // only uploads, and not for 20 months
  const past = estimate({ publishesPerMonth: 2000, mbPerMonth: 2048, views: 5, searchesPerDay: 100 }, TIERS, rates);
  // 1,500 past 500, $0.01; 2,048 MB at $0.005; 2 views: $0.50 idle + 3k searches + 400 records each
  assert.deepEqual([past.publishes, past.storage, past.views, past.free, past.overViews], [15, 10.24, 8.6, false, false]);
  assert.equal(past.total, 33.84);
  assert.deepEqual([estimate({ views: 99 }, TIERS, rates).paidViews, estimate({ views: 99 }, TIERS, rates).overViews], [TIERS.payg.views - TIERS.free.views, true]);
  assert.equal(estimate({ publishesPerMonth: 'x', mbPerMonth: -3, views: '', searchesPerDay: null }, TIERS, rates).total, 0); // junk in the boxes is nothing
  assert.ok(estimate({ views: 4 }).views > 0 && estimate({ views: 4 }).views < 1, 'an idle paid view is cents a month');
}
console.log('meter ok');
