// Each account's usage, kept exact: one Durable Object per address (class Meter in worker/index.js runs this
// over its storage). /api/publish reserves a call's commits and bytes before it forwards, so two calls at once can't
// both slip under the quota; a failed forward gives them back.
//
// Limits come from the tiers (src/tiers.js): free is `publishesPerMonth` publishes a month (UTC) and `storageBytes`
// uploaded in all. Past either, a publish costs the tiers' payg prices: from the person's wallet, or paid for on its own (x402).
//
// storage: { get(k), put(k, v) } (a Durable Object's, or a Map in tests). Keys:
//   usage:<YYYY-MM>  { commits, bytes, paid: { commits, bytes, usd }, txs }   the month's totals; commits: the free
//                    publishes counted that month, the monthly limit
//   stored           bytes uploaded free, in all: the storage limit (unset: this month's, from before it was kept)
//   payments         the last 100: [{ at, kind, usd, tx, network, commits?, bytes?, months? }]
//   balance          USD, below 0: what they owe for use past the free tier, until worker/wallet.js collects it from their
//                    wallet. Above 0 only for someone who topped up when Fangorn kept a prepaid balance: used up first,
//                    and never added to
//   limit            USD a month they agreed may be taken from their wallet (unset: never agreed, so nothing is)
//   wallet:<YYYY-MM> USD of that month's use that is the wallet's to pay, counted against `limit`
//   hold             a payment sent and not yet known to have settled: { usd, nonce, validBefore }
//   unfunded         true when the wallet had too little USDC the last time
//   app:<name>       billing's last look at that app: { since, totals, at }
//   spend:<YYYY-MM>  { <app name> | Publishes: USD } used this month
//   stopped          [app names] paused for want of USDC or by the limit, to resume by themselves

import { billOf, MARKUP } from './billing.js';
import { tiers, MB } from '../src/tiers.js';

export { MB };
/** USD a publish may leave owed: past it, publishes wait for a collection (or are paid on their own). */
export const MAX_OWED = 1;
/** The most a monthly limit can be, USD. */
export const MAX_LIMIT = 500;
/** A monthly limit as given, in whole cents, or throws. */
export function limitOf(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > MAX_LIMIT || Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) throw Object.assign(new Error(`a monthly limit is dollars, 0 to ${MAX_LIMIT}, in cents`), { status: 400 });
  return Math.round(n * 100) / 100;
}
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
  const walletKey = () => `wallet:${monthOf(now())}`;
  /**
   * What they owe and may still use: { owed, credit (left from an old top-up), limit (or null), spent (this month,
   * against it), left (USD they may still use: credit, then the limit's rest), unfunded, hold, stopped }.
   */
  const account = async () => {
    const balance = round6((await storage.get('balance')) ?? 0), limit = (await storage.get('limit')) ?? null;
    const spent = (await storage.get(walletKey())) ?? 0, credit = Math.max(0, balance);
    return {
      owed: Math.max(0, -balance), credit, limit, spent, left: round6(credit + Math.max(0, (limit ?? 0) - spent)),
      unfunded: Boolean(await storage.get('unfunded')), hold: (await storage.get('hold')) ?? null, stopped: (await storage.get('stopped')) ?? [],
    };
  };
  /** Charges `amount` USD (negative: gives it back) as this month's spend on `name`: old credit first, then owed. */
  const take = async (name, amount) => {
    const before = (await storage.get('balance')) ?? 0, after = round6(before - amount);
    await storage.put('balance', after);
    const owes = Math.max(0, -after) - Math.max(0, -before);
    await storage.put(walletKey(), Math.max(0, round6(((await storage.get(walletKey())) ?? 0) + owes)));
    const key = `spend:${monthOf(now())}`, spend = (await storage.get(key)) ?? {};
    await storage.put(key, { ...spend, [name]: round6((spend[name] ?? 0) + amount) });
  };
  return {
    /** → { month, used: { commits, bytes, paid (the month's), stored (bytes in all) }, limits, payments } */
    async state() {
      return {
        month: monthOf(now()), used: { ...await usage(), stored: await stored() }, limits: limits(), payments: (await storage.get('payments')) ?? [],
        ...await account(), spend: (await storage.get(`spend:${monthOf(now())}`)) ?? {},
      };
    },
    account,
    /** The most their wallet may pay a month (USD). Setting one is their agreement to be charged. */
    async setLimit(n) { await storage.put('limit', limitOf(n)); },
    async setUnfunded(on) { await storage.put('unfunded', Boolean(on)); },
    /**
     * Records a payment about to be sent. → false when there is one already (that one is resolved first), or when that
     * much isn't owed any more: another pass collected it since this one looked.
     */
    async hold({ usd: amount, nonce, validBefore }) {
      if (await storage.get('hold') || (await account()).owed < amount) return false;
      await storage.put('hold', { usd: amount, nonce, validBefore });
      return true;
    },
    /** The held payment never settled. */
    async unhold(nonce) { if ((await storage.get('hold'))?.nonce === nonce) await storage.put('hold', null); },
    /** The held payment settled: it's no longer owed. */
    async settled(nonce, { tx, network }) {
      const held = await storage.get('hold');
      if (held?.nonce !== nonce) return;
      await storage.put('hold', null);
      await storage.put('balance', round6(((await storage.get('balance')) ?? 0) + held.usd));
      await storage.put('unfunded', false);
      await log({ kind: 'usage', usd: held.usd, tx, network });
    },
    /**
     * Charges an app for its usage since the last look (worker/billing.js billOf), never past what they may still use
     * (`left`): the rest isn't charged later either. → { charge }
     */
    async billApp(name, usage, { markup = MARKUP } = {}) {
      const { charge: used, next } = billOf(await storage.get(`app:${name}`), usage, now().getTime(), markup);
      await storage.put(`app:${name}`, next);
      const charge = Math.min(used, (await account()).left);
      if (charge > 0) await take(name, charge);
      return { charge };
    },
    /** Marks an app paused for want of USDC or by the limit (or not). */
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
     * `onAccount`: past the free tier, charge what's due to their wallet (old credit first), when their limit has room
     * for all of it and they don't already owe too much: → { ok: true, charged: USD }.
     */
    async reserve({ commits, bytes, onAccount = false }) {
      const max = limits();
      const over = (await usage()).commits + commits > max.publishesPerMonth ? 'publishes' : (await stored()) + bytes > max.storageBytes ? 'storage' : null;
      if (over) {
        const due = priceOf({ commits, bytes });
        const a = await account();
        if (!onAccount || a.unfunded || a.left < due || round6(a.owed - a.credit + due) > MAX_OWED) return { ok: false, due, over };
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
    /** A pay-as-you-go publish that was paid for and landed. `onAccount`: from their wallet, logged when it's collected. */
    async paid({ commits, bytes, usd: amount, tx, network, onAccount = false }) {
      const u = await usage();
      await storage.put(usageKey(), { ...u, txs: u.txs + 1, paid: { commits: u.paid.commits + commits, bytes: u.paid.bytes + bytes, usd: round6(u.paid.usd + amount) } });
      if (!onAccount) await log({ kind: 'publish', usd: amount, tx, network, commits, bytes });
    },
  };
}
