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

// past the free tier, `onAccount` charges the wallet: only with a limit, never past it, never past MAX_OWED uncollected
{
  const s = store(), b = meter(s, { now: () => t });
  const at = async () => { const { owed, spend, used, left } = await b.state(); return [owed, spend.Publishes ?? 0, used.commits, left]; };
  const pub = (commits, onAccount = true) => b.reserve({ commits, bytes: 0, onAccount });
  assert.deepEqual(await pub(FREE), { ok: true }); // the free ones come first
  assert.deepEqual(await pub(1), { ok: false, due: 0.01, over: 'publishes' }); // no limit agreed
  await b.setLimit(0.03);
  assert.deepEqual(await pub(1, false), { ok: false, due: 0.01, over: 'publishes' }); // a token that can't pay
  assert.deepEqual(await pub(1), { ok: true, charged: 0.01 });
  assert.deepEqual(await at(), [0.01, 0.01, FREE, 0.02]);
  assert.equal((await pub(3)).ok, false); // never in part
  await b.release({ commits: 1, bytes: 0, charged: 0.01 }); // it failed: not owed, and the free count stays
  assert.deepEqual(await at(), [0, 0, FREE, 0.03]);
  assert.equal((await pub(3)).charged, 0.03); // the limit exactly, and no further
  assert.equal((await pub(1)).ok, false);
  await b.paid({ commits: 3, bytes: 0, usd: 0.03, onAccount: true });
  const { used, payments } = await b.state();
  assert.deepEqual([used.paid, used.txs, payments], [{ commits: 3, bytes: 0, usd: 0.03 }, 1, []]); // logged when collected
  // collecting pays what's owed; the month's use still counts against the limit, until next month
  assert.equal(await b.hold({ usd: 0.03, nonce: '0x1', validBefore: 1 }), true);
  assert.equal(await b.hold({ usd: 0.03, nonce: '0x2', validBefore: 1 }), false); // one at a time
  await b.settled('0x2', {}); // not the held one: nothing
  assert.equal((await b.account()).owed, 0.03);
  await b.settled('0x1', { tx: '0xt', network: 'eip155:8453' });
  await b.settled('0x1', { tx: '0xt', network: 'eip155:8453' }); // told twice: counted once
  assert.deepEqual([await at(), (await b.state()).payments.map((p) => [p.kind, p.usd])], [[0, 0.03, FREE, 0], [['usage', 0.03]]]);
  const was = t; t = new Date('2027-07-01T00:00:00Z');
  assert.equal((await b.account()).left, 0.03);
  t = was;
  await b.setLimit(500);
  assert.equal((await pub(100)).ok, true); // MAX_OWED ($1) uncollected, and no more
  assert.equal((await pub(1)).ok, false);
  for (const bad of [-1, 501, 0.001, '5', NaN]) await assert.rejects(b.setLimit(bad), (e) => e.status === 400);
}
{ // credit from when there was a prepaid balance: used first, without a limit, then nothing without one
  const s = store(), b = meter(s, { now: () => t });
  await s.put('balance', 0.02);
  await b.reserve({ commits: 1, bytes: limits().storageBytes });
  assert.equal((await b.reserve({ commits: 1, bytes: 2 * MB, onAccount: true })).charged, 0.02); // full storage costs the same way
  assert.deepEqual([(await b.account()).credit, (await b.account()).owed, (await b.account()).spent], [0, 0, 0]);
  assert.equal((await b.reserve({ commits: 1, bytes: MB, onAccount: true })).ok, false);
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
