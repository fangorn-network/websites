// Run: node worker/billing.test.mjs
// Apps besides the personal one, billed by use (worker/billing.js): the change in the pool's usage totals since the
// last look, at Cloudflare's prices × the markup, from the owner's balance; at $0 the app is paused.
import assert from 'node:assert';
import { billOf, costOf, ratesOf, billAll, freeOf, UNIT, DO_GB, MARKUP } from './billing.js';
import { setTiers } from '../src/tiers.js';
import { meter } from './meter.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);
const since = '2026-12-01T00:00:00.000Z';
const usage = (o = {}) => ({ since, requests: 0, runs: 0, embeds: 0, embedChars: 0, rowsRead: 0, rowsWritten: 0, requestMs: 0, runMs: 0, dbBytes: 0, ...o });

// costOf: each unit at its price; storage by the time held
close(costOf({ requests: 1e6 }), 0.45);
close(costOf({ runs: 1e6 }), 0.15);
close(costOf({ runMs: 1000 }), DO_GB * UNIT.gbSecond);
close(costOf({ rowsWritten: 1e6 }), 1);
close(costOf({ dbBytes: 1e9 }, 30 * 86_400_000), 0.2);

// billOf: the first look charges everything so far, then only the change; storage only between looks
const t0 = Date.parse('2026-12-01T01:00:00Z');
const first = billOf(undefined, usage({ runs: 60, runMs: 24_000, embeds: 100, rowsWritten: 500, dbBytes: 5e6 }), t0);
close(first.charge, Math.round(costOf({ runs: 60, runMs: 24_000, embeds: 100, rowsWritten: 500 }) * MARKUP * 1e6) / 1e6);
const second = billOf(first.next, usage({ runs: 70, runMs: 28_000, embeds: 100, rowsWritten: 500, dbBytes: 5e6 }), t0 + 600_000);
assert.deepEqual([second.delta.runs, second.delta.runMs, second.delta.embeds], [10, 4000, 0]);
close(second.charge, Math.round(costOf({ runs: 10, runMs: 4000, dbBytes: 5e6 }, 600_000) * MARKUP * 1e6) / 1e6);
// made again (a new `since`): its totals start from zero, not negative
const again = billOf(second.next, { ...usage({ runs: 3 }), since: '2026-12-02T00:00:00.000Z' }, t0 + 1_200_000);
assert.equal(again.delta.runs, 3);
// totals that went down (shouldn't happen) never pay back
assert.equal(billOf(second.next, usage({ runs: 1 }), t0 + 1_800_000).delta.runs, 0);

// the rates the page shows: an idle app a month is cents, not dollars
const r = ratesOf();
assert.ok(r.idleMonth > 0.05 && r.idleMonth < 1, `idle ${r.idleMonth}`);
assert.ok(r.per1kRecords > 0 && r.per1kSearches > 0);
console.log('billing math ok');

// the meter: top up, bill, spend by month, stopped apps
const store = () => { const m = new Map(); return { get: async (k) => structuredClone(m.get(k)), put: async (k, v) => { m.set(k, structuredClone(v)); }, delete: async (k) => { m.delete(k); } }; };
let now = new Date('2026-12-01T01:00:00Z');
const m = meter(store(), { now: () => now });
assert.deepEqual(await m.topUp({ usd: 5, tx: '0xt', network: 'eip155:84532' }), { balance: 5, stopped: [] });
const b1 = await m.billApp('kelp-sepolia', usage({ runs: 600, runMs: 240_000 }));
assert.ok(b1.charge > 0 && b1.balance < 5);
const b2 = await m.billApp('kelp-sepolia', usage({ runs: 600, runMs: 240_000 })); // nothing new, no storage
assert.equal(b2.charge, 0);
const st = await m.state();
close(st.balance, b1.balance, 1e-6);
close(st.spend['kelp-sepolia'], b1.charge, 1e-6);
assert.equal(st.payments[0].kind, 'topup');
await m.stopped('kelp-sepolia', true);
assert.deepEqual((await m.state()).stopped, ['kelp-sepolia']);
await m.forget('kelp-sepolia');
assert.deepEqual((await m.state()).stopped, []);
console.log('billing meter ok');

// billAll: personal and dedicated apps aren't billed; an owner at $0 or less has their app paused
{
  const OWNER = '0xabc0000000000000000000000000000000000001';
  const meters = new Map(), meterOf = (a) => { if (!meters.has(a)) meters.set(a, meter(store(), { now: () => now })); return meters.get(a); };
  const actions = [];
  const pool = {
    list: async () => [
      { name: 'u-abc0000000-sepolia', owner: OWNER, runtime: 'pool', usage: usage({ runs: 1e6 }) },
      { name: 'watch', owner: OWNER, runtime: 'dedicated' },
      { name: 'kelp-sepolia', owner: OWNER, runtime: 'pool', paused: false, usage: usage({ runs: 100, runMs: 40_000 }) },
      { name: 'orphan-sepolia', runtime: 'pool', usage: usage({ runs: 5 }) },
    ],
    action: async (name, action, owner) => { actions.push([name, action, owner]); },
  };
  await meterOf(OWNER).topUp({ usd: 0.00001 });
  setTiers({ free: { views: 0 } }); // no free views: every named app is billed
  const out = await billAll({ pool, meterOf });
  assert.deepEqual(out.map((o) => o.name), ['kelp-sepolia']);
  assert.ok(out[0].balance <= 0 && out[0].paused);
  assert.deepEqual(actions, [['kelp-sepolia', 'pause', OWNER]]);
  assert.deepEqual((await meterOf(OWNER).state()).stopped, ['kelp-sepolia']);
  // with free views (the tier's free.views), an owner's oldest apps aren't billed: only the ones past them
  setTiers({ free: { views: 1 } });
  const two = [
    { name: 'newer-sepolia', owner: OWNER, runtime: 'pool', usage: { ...usage({ runs: 100 }), since: '2026-12-02T00:00:00.000Z' } },
    { name: 'older-sepolia', owner: OWNER, runtime: 'pool', usage: usage({ runs: 100 }) },
    { name: 'u-abc0000000-sepolia', owner: OWNER, runtime: 'pool', usage: usage({ runs: 1e6 }) },
  ];
  assert.deepEqual([...freeOf(two.slice(0, 2))], ['older-sepolia']);
  await meterOf(OWNER).topUp({ usd: 5 });
  assert.deepEqual((await billAll({ pool: { ...pool, list: async () => two }, meterOf })).map((o) => o.name), ['newer-sepolia']);
  setTiers(null);
  console.log('billing pass ok');
}
