// POST /api/publish: one Fangorn token publishes into the caller's own repos, wherever they're hosted.
//
//   { app?, repo?, record | records | commits, file?, pin? }      Authorization: Bearer fgn_g_…    [PAYMENT-SIGNATURE]
//
// The publish itself is the app's (westmarch's worker/publisher.js: commit, sign on the person's wallet, upload through
// the storage worker to Pinata, relay with the app's gas, read back). This only decides where it goes and who pays:
//   1. The token: a person's Fangorn token (worker/grants.js, kind global). A per-app grant keeps working at its app's
//      own /publish; it isn't taken here.
//   2. Where: the apps that follow every repo in the call and publish (the pool's /_pool/routes, pooled or dedicated).
//      `app` picks one; else their personal app if it takes them, else the first pooled, else the first dedicated. None:
//      their personal app (u-<address>, following <address>/*, in the pool on Base Sepolia), made on first use.
//   3. Metered (worker/meter.js): within the plan, it goes; past it, it's paid for on its own over x402 (402 until the
//      payment comes), or the plan is upgraded (/api/plan).
//   4. Forwarded with a derived grant (one app, these repos, this many signatures, minutes): over the POOL binding to a
//      pooled app, over HTTPS to a dedicated one. The app's answer comes back, with `via` and `usage`.
//   5. A pooled app is asked to run now, so the record is searchable in seconds.

import { usd, PLANS } from './meter.js';
import { deployedName } from '../src/deploy.js';

const fail = (status, message, extra) => Object.assign(new Error(message), { status, ...extra });
const MAX_COMMITS = 50;

/** The personal app's name in the pool. */
export const personalName = (address, network = 'baseSepolia') => deployedName(`u-${address.slice(2, 12).toLowerCase()}`, network);
export const personalConfig = (address, plan = 'free') => ({
  name: `${address.toLowerCase()}'s repos`, network: 'baseSepolia', follow: [`${address.toLowerCase()}/*`], publishPerDay: PLANS[plan].publishPerDay,
});

/** What a call publishes: { repos, commits (count), bytes (what storage takes, roughly) }. Westmarch checks the rest. */
export function shapeOf(body) {
  if (!body || typeof body !== 'object') throw fail(400, 'the body is { repo, record } | { repo, records } | { commits }');
  const many = Array.isArray(body.commits);
  const commits = many ? body.commits : [{ repo: body.repo, records: body.records ?? (body.record ? [body.record] : null) }];
  if (!commits.length || commits.length > MAX_COMMITS) throw fail(400, `commits: 1 to ${MAX_COMMITS}`);
  for (const c of commits) {
    if (typeof c?.repo !== 'string' || !c.repo) throw fail(400, 'name the repo: { repo, record }');
    if (!Array.isArray(c.records) || !c.records.length) throw fail(400, 'records: at least one { id, type, payload }');
  }
  const file = body.file, fileBytes = typeof file?.base64 === 'string' ? Math.floor(file.base64.length * 3 / 4) : file?.json !== undefined ? JSON.stringify(file.json).length : 0;
  const bytes = fileBytes + JSON.stringify(commits.map((c) => c.records)).length;
  return { repos: [...new Set(commits.map((c) => c.repo))], commits: commits.length, bytes };
}

/** The decoded PAYMENT-RESPONSE header: { transaction, network, payer }, or null. */
export function receiptOf(res) {
  const h = res.headers.get('payment-response') ?? res.headers.get('x-payment-response');
  if (!h) return null;
  try { return JSON.parse(atob(h)); } catch { return null; }
}

/** The app a call goes to: { name, runtime, url?, created? }. */
async function routeFor({ pool }, address, repos, wanted) {
  const each = await Promise.all(repos.map((r) => pool.routes(address, r)));
  const both = each.reduce((acc, rs) => acc.filter((a) => rs.some((b) => b.name === a.name)));
  const personal = personalName(address);
  if (wanted) {
    const got = both.find((r) => r.name === wanted || r.name === deployedName(wanted, r.network));
    if (!got) throw fail(404, `${wanted} doesn't take ${address}'s ${repos.join(', ')}: it must follow them and publish`);
    return got;
  }
  return both.find((r) => r.name === personal) ?? both.find((r) => r.runtime === 'pool') ?? both[0] ?? null;
}

/** The caller's personal app, made if it isn't there: { name, created, paused }. The account page calls this at sign-in. */
export async function ensurePersonal({ pool }, address, plan = 'free') {
  const name = personalName(address), owner = address.toLowerCase();
  const had = await pool.get(name, owner);
  if (!had) await pool.put(name, personalConfig(address, plan), owner, { hostname: false });
  return { name, created: !had, paused: Boolean(had?.paused) };
}

/** The personal app as a publish route. Paused counts as there: unpause it from the account page. */
async function personalApp(ctx, address, plan) {
  const { name, created, paused } = await ensurePersonal(ctx, address, plan);
  if (paused) throw fail(409, `your personal app ${name} is paused: resume it to publish`);
  return { name, runtime: 'pool', created };
}

/**
 * ctx: { grants (worker/grants.js store), meter (address → the account's Meter stub), pool (worker/pool.js), fetcher
 * (for dedicated apps), x402 (worker/x402.js priced(), or null), waitUntil?, site? (this site's origin) }.
 * `token`: a Fangorn token, or { kind: 'global', address, wallet, user } for a signed-in session.
 * `req`: the incoming request (its payment header, for x402). → Response
 */
export async function publish(ctx, token, body, req) {
  // `token` is a bearer, or a global grant the caller already resolved (the account page's signed-in session).
  const g = typeof token === 'object' && token ? token : await ctx.grants.of(token);
  const site = ctx.site ?? 'https://fangorn.network';
  if (!g) throw fail(401, `Authorization: Bearer <your Fangorn token>: make one at ${site}/#/account`);
  if ((g.kind ?? 'app') !== 'global') throw fail(403, "that's an app's grant: publish at that app's own /publish, or use your Fangorn token here");
  const address = g.address, shape = shapeOf(body), meter = ctx.meter(address);
  const plan = (await meter.state()).plan;
  const route = (await routeFor(ctx, address, shape.repos, body.app)) ?? (await personalApp(ctx, address, plan));

  const { app: _app, payment: _payment, ...forwarded } = body;
  const forward = async () => {
    const derived = await ctx.grants.derive(g, route.url ?? `pool:${route.name}`, shape.repos, shape.commits);
    try {
      const init = { method: 'POST', headers: { authorization: `Bearer ${derived}`, 'content-type': 'application/json' }, body: JSON.stringify(forwarded) };
      return route.runtime === 'pool' ? await ctx.pool.app(route.name, '/publish', init) : await ctx.fetcher(`${route.url}/publish`, init);
    } finally { await ctx.grants.drop(derived); }
  };
  const via = { app: route.name, runtime: route.runtime, ...(route.created && { created: true }) };
  const poke = () => { if (route.runtime === 'pool') ctx.waitUntil?.(ctx.pool.action(route.name, 'run').catch(() => {})); };

  const held = await meter.reserve({ commits: shape.commits, bytes: shape.bytes });
  if (held.ok) {
    let res;
    try { res = await forward(); } catch (e) { await meter.release(shape); throw e; }
    if (!res.ok) { await meter.release(shape); return withVia(res, { via }); }
    await meter.landed();
    poke();
    return withVia(res, { via, usage: { plan: held.plan, paid: false } });
  }

  // Past the plan: this publish, paid on its own.
  const upgrade = `${site}/#/account`;
  if (!ctx.x402) throw fail(402, `your ${held.plan} plan's publishes for this month are used, and paying per publish isn't set up yet: upgrade at ${upgrade}`, { body: { upgrade } });
  const price = usd(held.due);
  const res = await ctx.x402.charge(req, price, forward, { body });
  if (res.status === 402) return withVia(res, { error: `your ${held.plan} plan's publishes for this month are used: pay ${price} for this one, or upgrade`, price, upgrade });
  if (res.ok) {
    const receipt = receiptOf(res);
    await meter.paid({ commits: shape.commits, bytes: shape.bytes, usd: held.due, tx: receipt?.transaction ?? null, network: receipt?.network ?? null });
    poke();
  }
  return withVia(res, { via, usage: { plan: held.plan, paid: res.ok ? price : false } });
}

/** The response with `extra` merged into its JSON body, every header kept (x402's receipts among them). */
async function withVia(res, extra) {
  const text = await res.text();
  let body;
  try { body = { ...JSON.parse(text || '{}'), ...extra }; } catch { body = { error: text, ...extra }; }
  const headers = new Headers(res.headers);
  headers.set('content-type', 'application/json');
  headers.delete('content-length');
  return new Response(JSON.stringify(body), { status: res.status, headers });
}
