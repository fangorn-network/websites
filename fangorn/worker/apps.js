// /api/apps: a person's apps in the pool. The pool (westmarch's worker/pool.js) is the source of truth; this is the
// same control-plane API (westmarch's src/control.js, `westmarch apps --api https://fangorn.network/api`) with
// fangorn.network's policy on top: plans, how much gas an app may spend, and prices with Fangorn's share split on chain.
//
//   GET    /api/apps                              → { apps: [{ name, deployed, url, mcp, personal, config, … }] }
//   POST   /api/apps        { name, network, follow, title?, instructions?, publishPerDay?, publishView?, prices? }
//   PUT    /api/apps/<name> { network, follow, name?, instructions?, publishPerDay?, publishView?, prices? }   (CLI)
//   PATCH  /api/apps/<name> { paused?, follow?, title?, instructions?, publishPerDay?, prices? }
//   GET    /api/apps/<name>
//   DELETE /api/apps/<name>
//   POST   /api/apps/<name>/pause | resume | run
// <name> in a path is the app's name in the pool: <name>-sepolia on Base Sepolia, <name> on Base.
//
// Policy:
//   - Publishing (relayed gas): up to the plan's publishPerDay (free 100, pro 1,000). On Base mainnet, and publishView
//     anywhere, only on a paid plan: that's real gas.
//   - prices: { "GET /search": "$0.001", "POST /mcp/*": "$0.01", … } (westmarch's x402 routes). Buyers pay USDC on
//     X402_NETWORK to the owner's 0xSplits split (worker/splits.js): the owner's share and Fangorn's fee, on chain.
//     A raw `x402` is refused: payTo is ours to set.
//   - Names starting `u-` are personal apps (worker/gateway.js), made by /api/publish, not here.

import { appOf, deployedName } from '../src/deploy.js';
import { PLANS } from './meter.js';

export const PER_OWNER = 3; // named apps per person, besides their personal one
// Named apps by plan: free is the personal app only; Pro adds up to PER_OWNER. ctx.appsPerPlan overrides (FREE_APPS).
export const APPS_PER_PLAN = { free: 0, pro: PER_OWNER };

const fail = (status, message) => Object.assign(new Error(message), { status });
const PRICE = /^\$(\d{1,4})(\.\d{1,6})?$/;
const PRICED = /^(GET \/(search|view\.json|api\.json)|POST \/mcp(\/([a-z0-9_-]+|\*))?)$/;

/** prices → x402 routes (payTo filled in later), or throws. */
export function routesOf(prices) {
  if (prices == null) return null;
  if (typeof prices !== 'object' || Array.isArray(prices)) throw fail(400, 'prices: { "GET /search": "$0.001", "POST /mcp/*": "$0.01" }');
  const routes = {};
  for (const [k, v] of Object.entries(prices)) {
    if (!PRICED.test(k)) throw fail(400, `prices: "${k}" isn't a route you can price: GET /search, GET /view.json, POST /mcp, POST /mcp/<tool>, POST /mcp/*`);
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
 * ctx: { pool (worker/pool.js), plan (address → 'free' | 'pro'), payToFor (address → { payTo }) (worker/splits.js),
 * x402: { network, facilitator }, chain? ({ headOf }: follows must have commits), perOwner? (every plan), appsPerPlan?, site? (this site's origin) }
 */
export function apps(ctx) {
  const { pool } = ctx;
  const perPlan = { ...APPS_PER_PLAN, ...(ctx.perOwner != null && { free: ctx.perOwner, pro: ctx.perOwner }), ...ctx.appsPerPlan };
  const view = (s) => {
    const name = s.name, url = s.hostname ? `https://${s.hostname}` : `${ctx.site ?? 'https://fangorn.network'}/apps/${name}`;
    return { ...s, deployed: name, url, mcp: `${url}/mcp`, personal: name.startsWith('u-'), config: { ...(s.config ?? {}), paused: s.paused } };
  };

  /** A config from the request, checked against the plan; prices become x402 with the owner's split. */
  async function configOf(owner, short, input, { name, network } = {}) {
    if (input.x402 !== undefined) throw fail(400, 'set prices, not x402: Fangorn sets where payments go (your split)');
    const { config } = appOf({ ...input, name: short, network: network ?? input.network, title: input.title ?? input.name });
    const plan = await ctx.plan(owner), limits = PLANS[plan];
    if ((config.publishPerDay ?? 0) > limits.publishPerDay) throw fail(403, `publishPerDay: up to ${limits.publishPerDay} on the ${plan} plan`);
    if (plan === 'free' && config.network === 'base' && config.publishPerDay) throw fail(403, 'publishing on Base mainnet spends real gas: upgrade to publish there');
    if (plan === 'free' && config.publishView) throw fail(403, 'publishView spends gas on every new root: upgrade for it');
    if (ctx.chain) for (const f of config.follow) {
      const [publisher, repo] = f.split('/');
      if (!await ctx.chain.headOf(config.network, publisher, repo)) throw fail(400, `${f} has no commits yet: publish to it first`);
    }
    const routes = routesOf(input.prices);
    if (routes) {
      const { payTo } = await ctx.payToFor(owner);
      config.x402 = { payTo, network: ctx.x402.network, ...(ctx.x402.facilitator && { facilitator: ctx.x402.facilitator }), routes };
    }
    return { config, name: name ?? deployedName(short, config.network) };
  }

  const mine = async (owner, name) => {
    const s = await pool.get(name, owner);
    if (!s) throw fail(404, `you have no app called "${name}"`);
    return s;
  };
  const named = async (owner, isNew) => {
    if (!isNew) return;
    const plan = await ctx.plan(owner), most = perPlan[plan] ?? 0;
    if (!most) throw Object.assign(fail(403, `more apps are on the Pro plan: upgrade to make one`), { body: { upgrade: true } });
    const all = (await pool.list(owner)).filter((a) => !a.name.startsWith('u-') && a.runtime !== 'dedicated');
    if (all.length >= most) throw fail(409, `you have ${most} apps already, the most for now: remove one first`);
  };

  return {
    async list(owner) { return (await pool.list(owner)).filter((a) => a.runtime !== 'dedicated').map(view); },
    async get(owner, name) { return view(await mine(owner, name)); },

    async create(owner, input) {
      const short = String(input.name ?? '').trim();
      if (short.startsWith('u-')) throw fail(400, 'names starting with u- are personal apps');
      const { config, name } = await configOf(owner, short, input);
      if (await pool.get(name)) throw fail(409, `there's already an app called "${name}": pick another name`);
      await named(owner, true);
      return view(await pool.put(name, config, owner));
    },

    /** The CLI's create-or-update: the whole config, named as the pool names it. */
    async put(owner, name, input) {
      if (name.startsWith('u-')) throw fail(400, 'names starting with u- are personal apps: /api/publish makes and runs yours');
      const network = input.network ?? (name.endsWith('-sepolia') ? 'baseSepolia' : 'base');
      const had = await pool.get(name, owner);
      if (!had && await pool.get(name)) throw fail(409, `there's already an app called "${name}": pick another name`);
      if (had && had.config.network !== network) throw fail(400, `${name} is on ${had.config.network}`);
      const { config } = await configOf(owner, shortOf(name, network), { ...input, network }, { name, network });
      await named(owner, !had);
      return view(await pool.put(name, config, owner));
    },

    async update(owner, name, input) {
      const had = await mine(owner, name), was = had.config;
      let s = had;
      const keys = ['follow', 'title', 'instructions', 'publishPerDay', 'publishView', 'prices'].filter((k) => k in input);
      if (keys.length) {
        const merged = {
          network: was.network, follow: was.follow, title: was.name, instructions: was.instructions, publishPerDay: was.publishPerDay, publishView: was.publishView,
          prices: was.x402 ? Object.fromEntries(Object.entries(was.x402.routes).map(([k, v]) => [k, typeof v === 'object' ? v.price : v])) : undefined,
          ...input,
        };
        if ('title' in input) merged.title = input.title;
        const { config } = await configOf(owner, shortOf(name, was.network), merged, { name, network: was.network });
        if (name.startsWith('u-')) throw fail(400, 'a personal app follows all your repos: pause or resume it, nothing else');
        s = await pool.put(name, config, owner);
      }
      if ('paused' in input && Boolean(input.paused) !== s.paused) s = await pool.action(name, input.paused ? 'pause' : 'resume', owner);
      return view(s);
    },

    async remove(owner, name) { await mine(owner, name); return pool.remove(name, owner); },
    async action(owner, name, action) { await mine(owner, name); return view(await pool.action(name, action, owner)); },
  };
}

/** Routes /api/apps[/<name>[/<action>]] for `owner` → the response body. */
export async function route(a, method, path, owner, body) {
  const m = path.match(/^\/api\/apps(?:\/([a-z0-9-]+))?(?:\/(pause|resume|run))?$/);
  if (!m) throw fail(404, 'not found');
  const [, name, action] = m;
  if (!name && method === 'GET') return { apps: await a.list(owner) };
  if (!name && method === 'POST') return a.create(owner, body);
  if (name && action && method === 'POST') return a.action(owner, name, action);
  if (name && !action && method === 'GET') return a.get(owner, name);
  if (name && !action && method === 'PUT') return a.put(owner, name, body);
  if (name && !action && method === 'PATCH') return a.update(owner, name, body);
  if (name && !action && method === 'DELETE') return a.remove(owner, name);
  throw fail(405, `${method} ${path}`);
}
