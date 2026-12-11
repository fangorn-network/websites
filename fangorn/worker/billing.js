// Paying for apps by use. Free is the personal app (u-<address>, worker/gateway.js) and each owner's first
// free.views other apps (src/tiers.js). Every app past those runs on its owner's balance, prepaid in USDC (POST
// /api/balance, x402), and is charged for what it actually used.
//
// What an app used comes from the pool: each app's status carries `usage`, running totals measured where Cloudflare
// bills (westmarch src/pool/app.js): requests, alarm runs, wall-clock ms, texts embedded by Workers AI, SQLite rows
// read and written, and the database's size. Every BILL_EVERY the site's cron (worker/index.js scheduled) asks the pool
// for every app, and each owner's Meter charges the change since it last looked, at Cloudflare's list prices × MARKUP.
// Storage is charged for the time since the last look, at its current size. At $0 or less the app is paused; it
// resumes once the balance is topped up past the tier's minBalance.
//
// Not counted yet: paid RPC (apps read the chain from a public RPC today, at no cost), and gas for relayed publishes
// through an app (those are metered per publisher at /api/publish). Both go here when they cost something.

import { TIERS, tiers } from '../src/tiers.js';

// Cloudflare list prices (USD), as if the account's included allowances were used up.
export const UNIT = {
  request: 0.15e-6 + 0.30e-6,         // a Durable Object request, plus the pool Worker's request in front of it
  run: 0.15e-6,                       // an alarm: a Durable Object request
  gbSecond: 12.5e-6,                  // Durable Object duration, per GB-second, at 128 MB
  embed: (0.33 / 1000) * 0.011,       // Workers AI EmbeddingGemma: ~0.33 neurons a text, $0.011 per 1,000 neurons
  rowRead: 0.001e-6,                  // SQLite-backed Durable Object storage: rows read
  rowWritten: 1e-6,                   //   … rows written
  gbMonth: 0.20,                      //   … stored, per GB-month
};
export const DO_GB = 0.128;
export const MARKUP = TIERS.payg.viewMarkup; // the default: the tiers in force (src/tiers.js) and BILLING_MARKUP override it
export const TOP_UPS = [5, 20, 50];   // USD, what the page offers; /api/balance takes MIN_TOP_UP..MAX_TOP_UP
export const MIN_TOP_UP = 1;
export const MAX_TOP_UP = 500;

/**
 * Which of one owner's named apps are free: the first `n` (the tier's free.views), oldest first by when each was made
 * (its usage's `since`), then by name. → a Set of names. worker/apps.js asks the same thing before it wants a balance.
 */
export function freeOf(apps, n = tiers().free.views) {
  const made = (a) => String(a.usage?.since ?? '');
  return new Set([...apps].sort((a, b) => made(a).localeCompare(made(b)) || a.name.localeCompare(b.name)).slice(0, n).map((a) => a.name));
}

const COUNTERS = ['requests', 'runs', 'embeds', 'rowsRead', 'rowsWritten', 'requestMs', 'runMs'];
const MONTH_MS = 30 * 86_400_000;
const round6 = (n) => Math.round(n * 1e6) / 1e6;

/** Our cost (USD) of `d`: counters used since the last look, and `dbBytes` held for `ms`. */
export function costOf(d, ms = 0) {
  const seconds = ((d.requestMs ?? 0) + (d.runMs ?? 0)) / 1000;
  return (d.requests ?? 0) * UNIT.request
    + (d.runs ?? 0) * UNIT.run
    + seconds * DO_GB * UNIT.gbSecond
    + (d.embeds ?? 0) * UNIT.embed
    + (d.rowsRead ?? 0) * UNIT.rowRead
    + (d.rowsWritten ?? 0) * UNIT.rowWritten
    + ((d.dbBytes ?? 0) / 1e9) * UNIT.gbMonth * (ms / MONTH_MS);
}

/**
 * The bill for one app since its last look. `last`: what was stored then ({ since, totals, at }) or nothing; `usage`:
 * the pool's now. A different `since` means the app was made again: its totals start from zero.
 * → { charge (USD, with markup), delta, next (to store) }
 */
export function billOf(last, usage, now = Date.now(), markup = MARKUP) {
  const fresh = !last || last.since !== usage.since;
  const before = fresh ? {} : last.totals;
  const delta = Object.fromEntries(COUNTERS.map((k) => [k, Math.max(0, (usage[k] ?? 0) - (before[k] ?? 0))]));
  const held = last?.at && !fresh ? Math.max(0, now - last.at) : 0;
  const charge = round6(costOf({ ...delta, dbBytes: usage.dbBytes ?? 0 }, held) * markup);
  return { charge, delta, next: { since: usage.since, totals: Object.fromEntries(COUNTERS.map((k) => [k, usage[k] ?? 0])), at: now } };
}

/** What a typical app costs, in words for the page: idle a month, per 1,000 records indexed, per 1,000 searches. */
export function ratesOf(markup = MARKUP, { runMs = 400, records = 10_000 } = {}) {
  const idle = costOf({ runs: 43_200, runMs: 43_200 * runMs }) * markup;
  const perRecord = costOf({ embeds: 1, rowsWritten: 5 }) * markup;
  const perSearch = costOf({ requests: 1, requestMs: 150, embeds: 1, rowsRead: records }) * markup;
  return { idleMonth: idle, per1kRecords: perRecord * 1000, per1kSearches: perSearch * 1000, searchIndex: records, markup };
}

/**
 * One billing pass. ctx: { pool (worker/pool.js), meterOf(address) → Meter stub, markup?, log? }.
 * Every pooled app with an owner is charged, except personal ones and each owner's free ones (freeOf); an app whose
 * owner is at $0 or less is paused. → [{ name, owner, charge, balance, paused? }]
 */
export async function billAll(ctx) {
  const named = (await ctx.pool.list()).filter((a) => a.owner && a.runtime !== 'dedicated' && !a.name.startsWith('u-'));
  const byOwner = Map.groupBy(named, (a) => a.owner.toLowerCase());
  const free = new Set([...byOwner.values()].flatMap((theirs) => [...freeOf(theirs)]));
  const out = [];
  for (const a of named.filter((x) => x.usage && !free.has(x.name))) {
    try {
      const r = await ctx.meterOf(a.owner).billApp(a.name, a.usage, { markup: ctx.markup });
      let paused;
      if (r.balance <= 0 && !a.paused) {
        await ctx.pool.action(a.name, 'pause', a.owner);
        await ctx.meterOf(a.owner).stopped(a.name, true);
        paused = true;
      }
      out.push({ name: a.name, owner: a.owner, charge: r.charge, balance: r.balance, ...(paused && { paused }) });
    } catch (e) {
      ctx.log?.(`billing ${a.name}: ${e?.message ?? e}`);
    }
  }
  return out;
}
