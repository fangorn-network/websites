// The pricing tiers, in one place. Change a number here and the Worker enforces it and the site shows it (the landing
// page's pricing, the account page's usage). An environment overrides any of it without a code change: the TIERS var,
// JSON merged over these, e.g. TIERS='{"free":{"views":5,"publishesPerMonth":200}}' (worker/index.js sets it per request).
//
//   free   what everyone gets, at no charge: their private personal app (below), `views` more views, `publishesPerMonth`
//          publishes relayed a month across every repo, `storageBytes` uploaded in all.
//   payg   pay as you go, past the free tier, where payments are on (BILLING=metered): each publish past the month's
//          allowance or the storage, and views past the free ones (billed for what they use at Cloudflare's list prices ×
//          viewMarkup, worker/billing.js), are paid from the USDC in the person's wallet, up to a monthly limit they set
//          (worker/wallet.js). A publish can also be paid on its own (x402).
//
// The personal app is everyone's, free, and limited: private, and it holds only `me` and up to `privateRepos` more
// private repos of its owner's (worker/gateway.js). It counts against the same publishes and storage.

export const MB = 1024 * 1024;
export const GB = 1024 * MB;

export const TIERS = {
  free: {
    views: 3,               // views (apps) besides the personal one
    publishesPerMonth: 500, // publishes relayed a month (UTC), across every repo; also the most one view relays in a day
    storageBytes: 1 * GB,   // everything uploaded through the relay, in total
    privateRepos: 5,        // private repos in the personal app, besides `me`
  },
  payg: {
    publish: 0.01,          // USD a publish, past the free tier
    mb: 0.005,              // USD a MB uploaded, past the free tier
    min: 0.01,              // the least one paid publish costs
    views: 20,              // the most views one account runs, free ones included
    viewMarkup: 3,          // what a paid view's use is billed at, over Cloudflare's list prices (BILLING_MARKUP overrides)
    minBalance: 0.1,        // USD in the person's wallet it takes to make a paid view, or resume one: about an idle month
  },
};

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** TIERS with `override` (an object, or its JSON) merged over it. Only keys TIERS has, and only numbers ≥ 0: else throws. */
export function tiersOf(override) {
  if (override == null || override === '') return TIERS;
  const o = typeof override === 'string' ? JSON.parse(override) : override;
  if (!isObject(o)) throw new Error('TIERS: an object like { "free": { "views": 5 } }');
  const out = {};
  for (const [tier, base] of Object.entries(TIERS)) {
    const given = o[tier] ?? {};
    if (!isObject(given)) throw new Error(`TIERS.${tier}: an object`);
    for (const [k, v] of Object.entries(given)) {
      if (!(k in base)) throw new Error(`TIERS.${tier}.${k}: no such setting (${Object.keys(base).join(', ')})`);
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`TIERS.${tier}.${k}: a number, 0 or more`);
    }
    out[tier] = { ...base, ...given };
  }
  const unknown = Object.keys(o).find((k) => !(k in TIERS));
  if (unknown) throw new Error(`TIERS.${unknown}: no such tier (${Object.keys(TIERS).join(', ')})`);
  return out;
}

// The tiers in force. The Worker sets them from its environment before it handles anything (one environment per
// isolate, so this never changes under a request); the page reads them from GET /api/tiers.
let current = TIERS;
export const tiers = () => current;
export function setTiers(override) { current = tiersOf(override); return current; }

const n = (v) => Number(v).toLocaleString('en-US');
/** Bytes as a tier shows them: "1 GB", "500 MB". */
export const sizeOf = (bytes) => (bytes >= GB ? `${n(Math.round(bytes / GB * 10) / 10)} GB` : `${n(Math.round(bytes / MB))} MB`);

/** The tiers in words, for the pages that show them: { free: [line], payg: [line] }. */
export function describe(t = current) {
  return {
    free: [
      'Your own private space, searchable by your agents',
      `${n(t.free.views)} view${t.free.views === 1 ? '' : 's'}`,
      `${n(t.free.publishesPerMonth)} publishes a month`,
      `${sizeOf(t.free.storageBytes)} of storage`,
    ],
    payg: [
      `$${t.payg.publish} a publish, plus $${t.payg.mb} a MB`,
      `Up to ${n(t.payg.views)} views, billed for what they use`,
      'Paid from your wallet’s USDC, up to a monthly limit you set',
    ],
  };
}
