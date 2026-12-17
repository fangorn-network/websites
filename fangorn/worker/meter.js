// Each account's usage, kept exact: one Durable Object per address (class Meter in worker/index.js runs this
// over its storage). /api/publish reserves a call's commits and bytes before it forwards, so two calls at once can't
// both slip under the quota; a failed forward gives them back.
//
// Limits come from the tiers (src/tiers.js): free is `publishesPerMonth` publishes a month (UTC) and `storageBytes`
// uploaded in all. Past either, a publish costs the tiers' payg prices: from the balance, or paid for on its own (x402).
//
// storage: { get(k), put(k, v) } (a Durable Object's, or a Map in tests). Keys:
//   usage:<YYYY-MM>  { commits, bytes, paid: { commits, bytes, usd }, txs }   the month's totals; commits: the free
//                    publishes counted that month, the monthly limit
//   stored           bytes uploaded free, in all: the storage limit (unset: this month's, from before it was kept)
//   payments         the last 100: [{ at, kind, usd, tx, network, commits?, bytes?, months? }]
//   balance          USD prepaid, for publishes past the free tier and apps past the free ones (worker/billing.js); an app's
//                    bill may take it below 0, a publish never does
//   app:<name>       billing's last look at that app: { since, totals, at }
//   spend:<YYYY-MM>  { <app name> | Publishes: USD } taken from the balance this month
//   stopped          [app names] paused for want of balance, to resume on a top-up

import { billOf, MARKUP } from './billing.js';
import { tiers, MB } from '../src/tiers.js';

export { MB };
/** The free tier's limits now: { publishesPerMonth, storageBytes }. */
export const limits = () => ({ publishesPerMonth: tiers().free.publishesPerMonth, storageBytes: tiers().free.storageBytes });

const monthOf = (now) => now.toISOString().slice(0, 7);
const blank = () => ({ commits: 0, bytes: 0, paid: { commits: 0, bytes: 0, usd: 0 }, txs: 0 });
const PUBLISHES = 'Publishes'; // their line in spend: app names are lowercase, so it can't be one
const round6 = (n) => Math.round(n * 1e6) / 1e6;

/** What a publish of `commits` commits and `bytes` bytes costs past the free tier, in USD, to $0.0001. */
export const priceOf = ({ commits, bytes }, prices = tiers().payg) => Math.round(Math.max(prices.min, commits * prices.publish + (bytes / MB) * prices.mb) * 1e4) / 1e4;

/** USD as x402 takes a price: "$0.012". */
export const usd = (n) => `$${round6(n).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;

export function meter(storage, { now = () => new Date() } = {}) {
  const usageKey = () => `usage:${monthOf(now())}`;
  const usage = async () => (await storage.get(usageKey())) ?? blank();
  const stored = async () => (await storage.get('stored')) ?? (await usage()).bytes;
  const count = async (commits, bytes) => {
    const u = await usage(), all = await stored();
    await storage.put(usageKey(), { ...u, commits: Math.max(0, u.commits + commits), bytes: Math.max(0, u.bytes + bytes) });
    await storage.put('stored', Math.max(0, all + bytes));
  };
  const log = async (entry) => {
    const all = (await storage.get('payments')) ?? [];
    await storage.put('payments', [{ at: now().toISOString(), ...entry }, ...all].slice(0, 100));
  };
  /** Takes `amount` USD from the balance (negative: gives it back), as this month's spend on `name`. → the balance */
  const take = async (name, amount) => {
    const balance = round6(((await storage.get('balance')) ?? 0) - amount);
    await storage.put('balance', balance);
    const key = `spend:${monthOf(now())}`, spend = (await storage.get(key)) ?? {};
    await storage.put(key, { ...spend, [name]: round6((spend[name] ?? 0) + amount) });
    return balance;
  };
  return {
    /** → { month, used: { commits, bytes, paid (the month's), stored (bytes in all) }, limits, payments } */
    async state() {
      return {
        month: monthOf(now()), used: { ...await usage(), stored: await stored() }, limits: limits(), payments: (await storage.get('payments')) ?? [],
        balance: round6((await storage.get('balance')) ?? 0), spend: (await storage.get(`spend:${monthOf(now())}`)) ?? {}, stopped: (await storage.get('stopped')) ?? [],
      };
    },
    /** Adds a settled top-up to the balance. → { balance, stopped }: the apps paused for want of balance, to resume. */
    async topUp({ usd: amount, tx, network }) {
      const balance = round6(((await storage.get('balance')) ?? 0) + amount);
      await storage.put('balance', balance);
      await log({ kind: 'topup', usd: amount, tx, network });
      return { balance, stopped: (await storage.get('stopped')) ?? [] };
    },
    async balance() { return round6((await storage.get('balance')) ?? 0); },
    /** Charges an app for its usage since the last look (worker/billing.js billOf). → { charge, balance } */
    async billApp(name, usage, { markup = MARKUP } = {}) {
      const { charge, next } = billOf(await storage.get(`app:${name}`), usage, now().getTime(), markup);
      await storage.put(`app:${name}`, next);
      return { charge, balance: charge > 0 ? await take(name, charge) : await this.balance() };
    },
    /** Marks an app paused for want of balance (or not). */
    async stopped(name, on) {
      const list = new Set((await storage.get('stopped')) ?? []);
      if (on) list.add(name); else list.delete(name);
      await storage.put('stopped', [...list]);
    },
    /** An app removed: its last look goes (its final bill was taken first). */
    async forget(name) { await storage.delete(`app:${name}`); await this.stopped(name, false); },
    /**
     * Counts a call's commits and bytes against the free tier if they fit: → { ok: true } and they're counted, or
     * { ok: false, due, over } (USD, pay as you go; over: 'publishes' | 'storage') and nothing is counted.
     * `prepaid`: past the free tier, take what's due from the balance if it's all there: → { ok: true, charged: USD }.
     */
    async reserve({ commits, bytes, prepaid = false }) {
      const max = limits();
      const over = (await usage()).commits + commits > max.publishesPerMonth ? 'publishes' : (await stored()) + bytes > max.storageBytes ? 'storage' : null;
      if (over) {
        const due = priceOf({ commits, bytes });
        if (!prepaid || await this.balance() < due) return { ok: false, due, over };
        await take(PUBLISHES, due);
        return { ok: true, charged: due };
      }
      await count(commits, bytes);
      return { ok: true };
    },
    /** Gives back a reservation whose forward failed: what it counted, or what it `charged`. */
    async release({ commits, bytes, charged }) { await (charged ? take(PUBLISHES, -charged) : count(-commits, -bytes)); },
    /** A publish that landed: one more transaction, for reconciling gas. */
    async landed() { const u = await usage(); await storage.put(usageKey(), { ...u, txs: u.txs + 1 }); },
    /** A pay-as-you-go publish that was paid for and landed. `prepaid`: from the balance, whose top-up is the payment. */
    async paid({ commits, bytes, usd: amount, tx, network, prepaid = false }) {
      const u = await usage();
      await storage.put(usageKey(), { ...u, txs: u.txs + 1, paid: { commits: u.paid.commits + commits, bytes: u.paid.bytes + bytes, usd: round6(u.paid.usd + amount) } });
      if (!prepaid) await log({ kind: 'publish', usd: amount, tx, network, commits, bytes });
    },
  };
}
