// Each account's usage and plan, kept exact: one Durable Object per address (class Meter in worker/index.js runs this
// over its storage). /api/publish reserves a call's commits and bytes before it forwards, so two calls at once can't
// both slip under the quota; a failed forward gives them back.
//
// Plans (placeholders until measured, see ../../pricing_3.md):
//   free  1,000 commits and 50 MB a month (testnet; ~$6.40/user/month in gas on mainnet: lower it or split per network first)
//   pro   10,000 commits and 5 GB a month, $9 a month, paid up front in USDC over x402 (months at a time)
// Past the plan, a publish is paid for on its own (pay as you go): $0.01 a commit plus $0.05 a MB, at least $0.01.
//
// storage: { get(k), put(k, v) } (a Durable Object's, or a Map in tests). Keys:
//   account          { plan, paidThrough }   paidThrough: ISO date; past it, the plan is free again
//   usage:<YYYY-MM>  { commits, bytes, paid: { commits, bytes, usd }, txs }
//   payments         the last 100: [{ at, kind, usd, tx, network, commits?, bytes?, months? }]
//   balance          USD prepaid for apps besides the personal one (worker/billing.js); may dip below 0 by one bill
//   app:<name>       billing's last look at that app: { since, totals, at }
//   spend:<YYYY-MM>  { <app name>: USD } charged this month
//   stopped          [app names] paused for want of balance, to resume on a top-up

import { billOf, MARKUP } from './billing.js';

export const MB = 1024 * 1024;
export const PLANS = {
  free: { commits: 1_000, bytes: 50 * MB, publishPerDay: 100 },
  pro: { commits: 10_000, bytes: 5 * 1024 * MB, publishPerDay: 1_000, usdMonth: 9 },
};
export const PRICES = { commit: 0.01, mb: 0.05, min: 0.01 };
export const MAX_MONTHS = 12;

const monthOf = (now) => now.toISOString().slice(0, 7);
const blank = () => ({ commits: 0, bytes: 0, paid: { commits: 0, bytes: 0, usd: 0 }, txs: 0 });
const round6 = (n) => Math.round(n * 1e6) / 1e6;

/** What a publish of `commits` commits and `bytes` bytes costs past the plan, in USD, to $0.0001. */
export const priceOf = ({ commits, bytes }, prices = PRICES) => Math.round(Math.max(prices.min, commits * prices.commit + (bytes / MB) * prices.mb) * 1e4) / 1e4;

/** USD as x402 takes a price: "$0.012". */
export const usd = (n) => `$${round6(n).toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;

/** The plan in force at `now`. `comp`: a plan given without payment (testnet testers: COMP_ADDRESSES in worker/index.js). */
export const planOf = (account, now = new Date(), comp) =>
  comp || (account?.plan && account.plan !== 'free' && account.paidThrough && new Date(account.paidThrough) > now ? account.plan : 'free');

export function meter(storage, { plans = PLANS, now = () => new Date() } = {}) {
  const usageKey = () => `usage:${monthOf(now())}`;
  const usage = async () => (await storage.get(usageKey())) ?? blank();
  const log = async (entry) => {
    const all = (await storage.get('payments')) ?? [];
    await storage.put('payments', [{ at: now().toISOString(), ...entry }, ...all].slice(0, 100));
  };
  return {
    /** → { plan, paidThrough, month, used: { commits, bytes, paid }, limits, payments } */
    async state({ comp } = {}) {
      const account = (await storage.get('account')) ?? {}, plan = planOf(account, now(), comp);
      return {
        plan, paidThrough: account.paidThrough ?? null, month: monthOf(now()), used: await usage(), limits: plans[plan], payments: (await storage.get('payments')) ?? [],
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
      const balance = round6(((await storage.get('balance')) ?? 0) - charge);
      if (charge > 0) {
        await storage.put('balance', balance);
        const key = `spend:${monthOf(now())}`, spend = (await storage.get(key)) ?? {};
        await storage.put(key, { ...spend, [name]: round6((spend[name] ?? 0) + charge) });
      }
      return { charge, balance };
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
     * Counts a call's commits and bytes against the plan if they fit: → { ok: true, plan } and they're counted, or
     * { ok: false, plan, due } (USD, pay as you go) and nothing is counted.
     */
    async reserve({ commits, bytes }, { comp } = {}) {
      const account = (await storage.get('account')) ?? {}, plan = planOf(account, now(), comp), limits = plans[plan], u = await usage();
      if (u.commits + commits > limits.commits || u.bytes + bytes > limits.bytes) return { ok: false, plan, due: priceOf({ commits, bytes }) };
      await storage.put(usageKey(), { ...u, commits: u.commits + commits, bytes: u.bytes + bytes });
      return { ok: true, plan };
    },
    /** Gives back a reservation whose forward failed. */
    async release({ commits, bytes }) {
      const u = await usage();
      await storage.put(usageKey(), { ...u, commits: Math.max(0, u.commits - commits), bytes: Math.max(0, u.bytes - bytes) });
    },
    /** A publish that landed: one more transaction, for reconciling gas. */
    async landed() { const u = await usage(); await storage.put(usageKey(), { ...u, txs: u.txs + 1 }); },
    /** A pay-as-you-go publish that was paid for and landed. */
    async paid({ commits, bytes, usd: amount, tx, network }) {
      const u = await usage();
      await storage.put(usageKey(), { ...u, txs: u.txs + 1, paid: { commits: u.paid.commits + commits, bytes: u.paid.bytes + bytes, usd: round6(u.paid.usd + amount) } });
      await log({ kind: 'publish', usd: amount, tx, network, commits, bytes });
    },
    /** A paid plan, `months` from the later of now and its current end. → the account. */
    async subscribe({ plan = 'pro', months, usd: amount, tx, network }) {
      const account = (await storage.get('account')) ?? {};
      const from = account.paidThrough && new Date(account.paidThrough) > now() && account.plan === plan ? new Date(account.paidThrough) : now();
      const through = new Date(from); through.setUTCMonth(through.getUTCMonth() + months);
      const next = { plan, paidThrough: through.toISOString() };
      await storage.put('account', next);
      await log({ kind: 'plan', plan, months, usd: amount, tx, network });
      return next;
    },
  };
}
