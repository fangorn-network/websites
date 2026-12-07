// What an account would pay a month, from the tiers (src/tiers.js) and what a view costs to run (worker/billing.js
// ratesOf): the landing page's estimator. An estimate, not a quote: real bills are per publish and per view's measured use.
//
// ponytail: simplifications, all on the side of a round number someone can reason about:
//   - a month is 30 days, and every day searches the same;
//   - uploads are priced per MB once the free storage is used (it's a total, not a monthly allowance), so `storage`
//     is what a month costs after that, and `freeMonths` how long the free storage lasts at this rate;
//   - records are indexed evenly across views, and a search reads an index of ratesOf's size (10,000 records).

import { tiers as current, MB } from './tiers.js';
import { ratesOf } from '../worker/billing.js';

export const DAYS = 30;
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const cents = (n) => Math.round(n * 100) / 100;

/**
 * usage: { publishesPerMonth, mbPerMonth, views, searchesPerDay (a view) }. → { publishes, storage, views, total (USD a
 * month, storage included), freeMonths (how long the free storage lasts, null when nothing is uploaded), paidViews,
 * overViews (asked for more views than the tier allows), free (true when it all fits the free tier for now) }.
 */
export function estimate(usage, t = current(), rates = ratesOf(t.payg.viewMarkup)) {
  const perMonth = num(usage.publishesPerMonth), mb = num(usage.mbPerMonth), views = Math.floor(num(usage.views)), searches = num(usage.searchesPerDay);
  const publishes = Math.max(0, perMonth - t.free.publishesPerMonth) * t.payg.publish;
  const storage = mb * t.payg.mb;
  const freeMonths = mb > 0 ? t.free.storageBytes / MB / mb : null;
  const most = Math.max(t.free.views, t.payg.views), paidViews = Math.max(0, Math.min(views, most) - t.free.views);
  const records = views > 0 ? perMonth / views : 0; // each view's share of what's published
  const perView = rates.idleMonth + (searches * DAYS / 1000) * rates.per1kSearches + (records / 1000) * rates.per1kRecords;
  const viewsUsd = paidViews * perView;
  return {
    publishes: cents(publishes), storage: cents(storage), views: cents(viewsUsd), total: cents(publishes + storage + viewsUsd),
    freeMonths, paidViews, overViews: views > most, free: publishes === 0 && viewsUsd === 0 && (freeMonths === null || freeMonths >= 1),
  };
}
