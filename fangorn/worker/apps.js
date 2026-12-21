// /api/apps: a person's apps in the pool. The pool (westmarch's worker/pool.js) is the source of truth; this is the
// same control-plane API (westmarch's src/control.js, `westmarch apps --api https://fangorn.network/api`) with
// fangorn.network's policy on top: the free tier, how much gas an app may spend, and prices, paid to the owner.
//
//   GET    /api/apps                              → { apps: [{ name, deployed, url, mcp, personal, config, … }] }
//   POST   /api/apps        { name, network, follow, title?, instructions?, publishPerDay?, publishView?, prices? }
//   PUT    /api/apps/<name> { network, follow, name?, instructions?, publishPerDay?, publishView?, prices? }   (CLI)
//   PATCH  /api/apps/<name> { paused?, follow?, title?, instructions?, publishPerDay?, prices? }
//   GET    /api/apps/<name>
//   DELETE /api/apps/<name>
//   POST   /api/apps/<name>/pause | resume | run
//   POST   /api/apps/<name>/card                   → { card: { repo, url, txHash } }: bind its agent card (again)
// <name> in a path is the app's name in the pool: <name>-sepolia on Base Sepolia, <name> on Base.
//
// Policy:
//   - Publishing (relayed gas): up to the free tier's publishes (src/tiers.js) a day, and that by default on Base
//     Sepolia: the personal app takes only <owner>/me, so a named app is what /api/publish relays through for the repos it
//     follows. On Base mainnet, and publishView anywhere, not open yet: that's real gas.
//   - A named app on Base Sepolia also follows <owner>/<its short name>: the repo its agent card is bound in
//     (worker/cards.js), which it relays itself. That repo needn't exist yet.
//   - prices: { "GET /search": "$0.001", "POST /mcp/*": "$0.01", … } (westmarch's x402 routes). Buyers pay USDC on
//     X402_NETWORK to ctx.payToFor(owner): the owner's wallet. Fangorn takes no cut.
//     A raw `x402` is refused: payTo is ours to set. A public app's routes also carry its title, description and
//     x402 discovery metadata (worker/discovery.js), for whichever facilitator settles them.
//   - Names starting `u-` are personal apps (worker/gateway.js), made by /api/publish, not here. They're free.
//   - The tiers (src/tiers.js): free.views apps besides the personal one are free. Past them, where payments are on
//     (ctx.metered), up to payg.views in all: those are paid from their owner's wallet, billed by use (worker/billing.js: an
//     owner's oldest free.views apps are the free ones). Taking one away takes its last bill first (ctx.billNow).
//   - A new app gets an agent card in Fangorn's registry (worker/cards.js, ctx.bindCard). The app is made either way: a
//     card that didn't bind comes back as `cardError`, and POST …/card tries again. A private app gets none: its name and
//     description aren't for the registry.
//   - private: true (at creation only): westmarch seals what's published through it and serves only its owner, with
//     their own Fangorn token (worker/index.js /api/grant takes one for any app they own). No publishView. With prices
//     it sells its reads: the owner still reads free, and anyone else gets a priced route, opened, once they've paid.
//   - `me` is everyone's private data, read through their personal app: a named app never follows it. A rule for a
//     publisher's everything (<publisher>/*) goes to the pool as a pattern that skips it (POOL_ALL), and reads back as is.

import { appOf, deployedName, followKind } from '../src/deploy.js';
import { network as here } from './network.js';
import { limits, limitOf } from './meter.js';
import { tiers } from '../src/tiers.js';
import { freeOf } from './billing.js';
import { describeRoutes } from './discovery.js';

/** How many named apps one owner may have (`most`), and how many of those are free (src/tiers.js). */
export const viewLimits = (metered) => ({ free: tiers().free.views, most: metered ? Math.max(tiers().free.views, tiers().payg.views) : tiers().free.views });

const fail = (status, message) => Object.assign(new Error(message), { status });
const PERSONAL_REPO = 'me';

// <publisher>/* as the pool gets it: every repo of theirs but `me` (westmarch takes /regex/ patterns: the SDK's stitchFilter).
const POOL_ALL = /^\/\^(0x[0-9a-f]{40})\\\/\(\?!me\$\)\.\+\$\/$/;
export const toPoolFollow = (follow) => follow.map((f) => (/^0x[0-9a-f]{40}\/\*$/.test(f) ? `/^${f.slice(0, -2)}\\/(?!${PERSONAL_REPO}$).+$/` : f));
export const fromPoolFollow = (follow) => follow?.map((f) => f.replace(POOL_ALL, '$1/*'));
const PRICE = /^\$(\d{1,4})(\.\d{1,6})?$/;
const PRICED = /^(GET \/(search|view\.json|api\.json|file\/\*)|POST \/mcp(\/([a-z0-9_-]+|\*))?)$/;

/** prices → x402 routes (payTo filled in later), or throws. */
export function routesOf(prices) {
  if (prices == null) return null;
  if (typeof prices !== 'object' || Array.isArray(prices)) throw fail(400, 'prices: { "GET /search": "$0.001", "POST /mcp/*": "$0.01" }');
  const routes = {};
  for (const [k, v] of Object.entries(prices)) {
    if (!PRICED.test(k)) throw fail(400, `prices: "${k}" isn't a route you can price: GET /search, GET /view.json, GET /file/*, POST /mcp, POST /mcp/<tool>, POST /mcp/*`);
    if (!PRICE.test(String(v)) || Number(String(v).slice(1)) <= 0) throw fail(400, `prices: "${k}" needs a price like "$0.01"`);
    routes[k] = String(v);
  }
  return Object.keys(routes).length ? routes : null;
}

/** The short name and network an app's pool name stands for, given its network. */
function shortOf(name, network) {
  const short = network === 'baseSepolia' ? name.replace(/-sepolia$/, '') : name;
  if (deployedName(short, network) !== name) throw fail(400, `"${name}" on ${network} is named ${deployedName(short, network)}`);
  return short;
}

/**
 * ctx: { pool (worker/pool.js), account (address → worker/meter.js account() and `usdc`, their wallet's USD or null), setLimit ((address, USD)), billNow? ((owner, name) → a
 * last bill before removing), payToFor (address → { payTo }), x402: { network, facilitator },
 * chain? ({ headOf }: follows must have commits), metered? (payments are on: apps past the free ones), site? (this site's origin), bindCard? ((app's
 * status) → { repo, url, txHash } | null: its agent card, signed by the caller) }
 */
export function apps(ctx) {
  const { pool } = ctx;
  const namedOf = async (owner) => (await pool.list(owner)).filter((a) => !a.name.startsWith('u-') && a.runtime !== 'dedicated');
  /**
   * Throws unless `owner`'s wallet can pay for a paid app: they've set a monthly limit with room in it (`monthlyLimit`:
   * set or change it now), and the wallet has what they owe and minBalance besides. Old credit does for both.
   */
  const funded = async (owner, doing, monthlyLimit) => {
    const min = tiers().payg.minBalance, a = await ctx.account(owner), $ = (n) => `$${n.toFixed(2)}`;
    const limit = monthlyLimit == null ? a.limit : limitOf(monthlyLimit), room = Math.max(0, (limit ?? 0) - a.spent);
    const body = { usdc: a.usdc, owed: a.owed, limit, min };
    const free = tiers().free.views, what = `${doing} past the free ${free === 1 ? 'one' : free} is paid from your wallet's USDC, for what it uses`;
    if (a.credit < min) {
      if (limit == null) throw Object.assign(fail(403, `${what}: set the most your wallet may pay a month (max_usd_month) and try again`), { body: { ...body, needsLimit: true } });
      if (room < min) throw Object.assign(fail(403, `${what}, and your limit of ${$(limit)} a month has ${$(room)} left: raise it (max_usd_month)`), { body: { ...body, needsLimit: true } });
      if (a.usdc == null) throw fail(503, "couldn't read your wallet's USDC just now: try again in a moment");
      if (a.usdc < a.owed + min) throw Object.assign(fail(403, `${what}: it takes ${$(a.owed + min)} there and you have ${$(a.usdc)}. Add USDC to your wallet`), { body: { ...body, needsFunds: true } });
    }
    if (monthlyLimit != null) await ctx.setLimit(owner, limit);
  };
  /** Whether `name` is one of `owner`'s paid apps: not among their first free.views (in the pool's order: worker/billing.js freeOf). */
  const paid = async (owner, name) => Boolean(ctx.metered) && !freeOf(await namedOf(owner)).has(name);
  const view = (s) => {
    const name = s.name, url = s.hostname ? `https://${s.hostname}` : `${ctx.site ?? 'https://fangorn.network'}/apps/${name}`;
    const config = { ...(s.config ?? {}), paused: s.paused };
    if (config.follow) config.follow = fromPoolFollow(config.follow);
    return { ...s, deployed: name, url, mcp: `${url}/mcp`, personal: name.startsWith('u-'), private: Boolean(config.private), config };
  };

  /** A config from the request, checked against the free tier; prices become x402 paid to the owner. */
  async function configOf(owner, short, input, { name, network } = {}) {
    if (input.x402 !== undefined) throw fail(400, 'set prices, not x402: Fangorn sets where payments go (your wallet)');
    if (input.private != null && typeof input.private !== 'boolean') throw fail(400, 'private: true or false');
    const { config } = appOf({ ...input, name: short, network: network ?? input.network, title: input.title ?? input.name });
    if (config.follow.some((f) => f === PERSONAL_REPO || f.endsWith(`/${PERSONAL_REPO}`))) {
      throw fail(400, `follow: "${PERSONAL_REPO}" is private data, read through its owner's personal app: pick other repos`);
    }
    if (input.private) {
      if (input.publishView) throw fail(400, "a private app doesn't publish a view: it would be decrypted");
      config.private = true;
    }
    const max = limits().publishesPerMonth;
    const cardRepo = config.network === here() && !short.startsWith('u-') ? `${owner.toLowerCase()}/${short}` : null;
    if (cardRepo) {
      if (input.publishPerDay == null) config.publishPerDay = max;
      if (!config.follow.includes(cardRepo) && !config.follow.includes(`${owner.toLowerCase()}/*`)) config.follow = [...config.follow, cardRepo];
    }
    if ((config.publishPerDay ?? 0) > max) throw fail(403, `publishPerDay: up to ${max}`);
    if (config.network === 'base' && here() !== 'base' && config.publishPerDay) throw fail(403, 'publishing through an app on Base mainnet spends real gas: not open yet');
    if (config.publishView) throw fail(403, 'publishView spends gas on every new root: not open yet');
    // Someone else's single named repo must exist already (a typo would index nothing). The owner's own may be new:
    // following it is how a repo starts (it exists from its first publish, through this app). Rules (a publisher's
    // everything, a name from anyone, a prefix) are for repos that don't exist yet too: those are taken as given.
    if (ctx.chain) for (const f of config.follow) {
      const k = followKind(f);
      if (f === cardRepo || k.publisher?.toLowerCase() === owner.toLowerCase()) continue;
      if (k.kind === 'repo' && !await ctx.chain.headOf(config.network, k.publisher, k.repo)) throw fail(400, `${f} has no commits yet: publish to it first`);
    }
    const routes = routesOf(input.prices);
    if (routes) {
      const { payTo } = await ctx.payToFor(owner);
      // Each route carries the app's title, description and x402 discovery metadata (worker/discovery.js): any
      // facilitator that keeps a catalog lists the app from its first paid call. Private apps stay out of catalogs.
      const described = config.private ? routes : describeRoutes(routes, { title: config.name, description: config.instructions });
      config.x402 = { payTo, network: ctx.x402.network, ...(ctx.x402.facilitator && { facilitator: ctx.x402.facilitator }), routes: described };
    }
    config.follow = toPoolFollow(config.follow);
    return { config, name: name ?? deployedName(short, config.network) };
  }

  const mine = async (owner, name) => {
    const s = await pool.get(name, owner);
    if (!s) throw fail(404, `you have no app called "${name}"`);
    return s;
  };
  // A new app's card. Its failure is reported, not thrown: the app is made, and POST …/card tries again.
  const carded = async (s) => {
    if (!ctx.bindCard || s.config?.private) return view(s);
    try { const card = await ctx.bindCard(s); return { ...view(s), ...(card && { card }) }; }
    catch (e) { return { ...view(s), cardError: e?.message ?? String(e) }; }
  };
  const named = async (owner, isNew, monthlyLimit) => {
    if (!isNew) return;
    const all = await namedOf(owner), { free, most } = viewLimits(ctx.metered);
    if (all.length >= most) {
      throw fail(409, ctx.metered
        ? `you have ${most} views already, the most for now: take one away first`
        : `the free tier has ${free === 1 ? 'one view' : `${free} views`} besides your private one: take ${all.length === 1 ? 'yours' : 'one'} away first`);
    }
    if (all.length >= free) await funded(owner, 'A view', monthlyLimit);
  };

  return {
    async list(owner) {
      const listed = (await pool.list(owner)).filter((a) => a.runtime !== 'dedicated');
      // The pool's list carries no config (westmarch's /_pool/apps): each app's own status does. A person has a few apps.
      const full = await Promise.all(listed.map(async (a) => (a.config ? a : (await pool.get(a.name, owner)) ?? a)));
      return full.map(view);
    },
    async get(owner, name) { return view(await mine(owner, name)); },

    /** `monthlyLimit` (here, in put, and when resuming): the most their wallet may pay a month, USD. Used only for a paid app. */
    async create(owner, { monthlyLimit, ...input }) {
      const short = String(input.name ?? '').trim();
      if (short.startsWith('u-')) throw fail(400, 'names starting with u- are personal apps');
      const { config, name } = await configOf(owner, short, input);
      if (await pool.get(name)) throw fail(409, `there's already an app called "${name}": pick another name`);
      await named(owner, true, monthlyLimit);
      return carded(await pool.put(name, config, owner));
    },

    /** The CLI's create-or-update: the whole config, named as the pool names it. */
    async put(owner, name, { monthlyLimit, ...input }) {
      if (name.startsWith('u-')) throw fail(400, 'names starting with u- are personal apps: /api/publish makes and runs yours');
      const network = input.network ?? (name.endsWith('-sepolia') ? 'baseSepolia' : 'base');
      const had = await pool.get(name, owner);
      if (!had && await pool.get(name)) throw fail(409, `there's already an app called "${name}": pick another name`);
      if (had && had.config.network !== network) throw fail(400, `${name} is on ${had.config.network}`);
      if (had && Boolean(input.private) !== Boolean(had.config.private)) throw fail(400, `${name} is ${had.config.private ? 'private' : 'public'}: that stays as it was made`);
      const { config } = await configOf(owner, shortOf(name, network), { ...input, network }, { name, network });
      await named(owner, !had, monthlyLimit);
      const s = await pool.put(name, config, owner);
      return had ? view(s) : carded(s);
    },

    async update(owner, name, { monthlyLimit, ...input }) {
      const had = await mine(owner, name), was = had.config;
      if ('private' in input && Boolean(input.private) !== Boolean(was.private)) throw fail(400, `${name} is ${was.private ? 'private' : 'public'}: that stays as it was made. Make a new one instead`);
      let s = had;
      const keys = ['follow', 'title', 'instructions', 'publishPerDay', 'publishView', 'prices'].filter((k) => k in input);
      if (keys.length) {
        const merged = {
          network: was.network, follow: fromPoolFollow(was.follow), title: was.name, private: was.private, instructions: was.instructions, publishPerDay: was.publishPerDay, publishView: was.publishView,
          prices: was.x402 ? Object.fromEntries(Object.entries(was.x402.routes).map(([k, v]) => [k, typeof v === 'object' ? v.price : v])) : undefined,
          ...input,
        };
        if ('title' in input) merged.title = input.title;
        const { config } = await configOf(owner, shortOf(name, was.network), merged, { name, network: was.network });
        if (name.startsWith('u-')) throw fail(400, 'a personal app follows your "me" repo: pause or resume it, nothing else');
        s = await pool.put(name, config, owner);
      }
      if ('paused' in input && Boolean(input.paused) !== s.paused) {
        if (!input.paused && await paid(owner, name)) await funded(owner, 'Resuming a view', monthlyLimit);
        s = await pool.action(name, input.paused ? 'pause' : 'resume', owner);
      }
      return view(s);
    },

    async remove(owner, name) {
      const s = await mine(owner, name);
      if (name.startsWith('u-')) throw fail(400, 'your personal app stays: pause it instead');
      await ctx.billNow?.(owner, name);
      // Its card off the registry first: it's unbound through the app, which is gone after. A card that won't unbind
      // doesn't keep the app: it only stays listed until its repo's next commit.
      if (ctx.unbindCard) await ctx.unbindCard(s).catch((e) => console.error(e.message));
      return pool.remove(name, owner);
    },
    async action(owner, name, action, { monthlyLimit } = {}) {
      let s = await mine(owner, name);
      if (action === 'card') {
        if (!ctx.bindCard) throw fail(503, 'agent cards are not set up here');
        // An app made before apps followed and relayed their card repo: its config again, which adds both.
        if (!name.startsWith('u-') && s.config.network === here()) s = await this.update(owner, name, { follow: fromPoolFollow(s.config.follow) });
        const card = await ctx.bindCard(s);
        if (!card) throw fail(400, `${name} gets no agent card: only named apps on this site's network do`);
        return { card };
      }
      if (action === 'resume' && await paid(owner, name)) await funded(owner, 'Resuming a view', monthlyLimit);
      return view(await pool.action(name, action, owner));
    },
  };
}

/** Routes /api/apps[/<name>[/<action>]] for `owner` → the response body. */
export async function route(a, method, path, owner, body) {
  const m = path.match(/^\/api\/apps(?:\/([a-z0-9-]+))?(?:\/(pause|resume|run|card))?$/);
  if (!m) throw fail(404, 'not found');
  const [, name, action] = m;
  if (!name && method === 'GET') return { apps: await a.list(owner) };
  if (!name && method === 'POST') return a.create(owner, body);
  if (name && action && method === 'POST') return a.action(owner, name, action, body);
  if (name && !action && method === 'GET') return a.get(owner, name);
  if (name && !action && method === 'PUT') return a.put(owner, name, body);
  if (name && !action && method === 'PATCH') return a.update(owner, name, body);
  if (name && !action && method === 'DELETE') return a.remove(owner, name);
  throw fail(405, `${method} ${path}`);
}
