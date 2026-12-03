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
//      into `me`, their personal app (u-<address>, in the pool on Base Sepolia), made on first use; into any other repo,
//      a 404 saying to make an app that follows it. The personal app is the free one, so it follows <address>/me only:
//      a repo with an app of its own is indexed (and relayed) by that app, on its owner's balance (worker/billing.js).
//   3. Metered (worker/meter.js): within the plan, it goes; past it, it's paid for on its own over x402 (402 until the
//      payment comes). (/api/plan's prepaid Pro still works but isn't offered.)
//   4. Forwarded with a derived grant (one app, these repos, this many signatures, minutes): over the POOL binding to a
//      pooled app, over HTTPS to a dedicated one. The app's answer comes back, with `via` and `usage`.
//   5. A pooled app is asked to run now, so the record is searchable in seconds.

import { usd, PLANS } from './meter.js';
import { allows, SITE_AUD } from './grants.js';
import { deployedName } from '../src/deploy.js';

const fail = (status, message, extra) => Object.assign(new Error(message), { status, ...extra });
const MAX_COMMITS = 50;

/** The one repo the free personal app follows: <address>/me. */
export const PERSONAL_REPO = 'me';

/** The personal app's name in the pool. It's private: what's published through it is sealed, and only its owner reads
 *  it (westmarch's `private`), so one repo is a person's own storage across every agent and app they connect. */
export const personalName = (address, network = 'baseSepolia') => deployedName(`u-${address.slice(2, 12).toLowerCase()}`, network);
export const personalConfig = (address, plan = 'free') => ({
  name: `${address.toLowerCase()}'s repos`, network: 'baseSepolia', follow: [`${address.toLowerCase()}/${PERSONAL_REPO}`], publishPerDay: PLANS[plan].publishPerDay, private: true,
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

/**
 * The caller's personal app, made if it isn't there: { name, created, paused }. The account page calls this at sign-in.
 * One made before the personal app followed only `me` (<address>/*) is moved to `me` here, and one made before it was
 * private is made private (records already in `me` stay as they were published: public).
 */
export async function ensurePersonal({ pool }, address, plan = 'free') {
  const name = personalName(address), owner = address.toLowerCase(), config = personalConfig(address, plan);
  const had = await pool.get(name, owner);
  if (!had) await pool.put(name, config, owner, { hostname: false });
  else if (JSON.stringify(had.config?.follow) !== JSON.stringify(config.follow) || had.config?.private !== true) {
    const { publishView: _view, ...kept } = had.config ?? {}; // a private app publishes no view
    await pool.put(name, { ...kept, follow: config.follow, private: true }, owner);
  }
  return { name, created: !had, paused: Boolean(had?.paused) };
}

/** No app takes these repos: into `me`, the personal app (made if need be); anything else needs an app of its own. */
async function fallback(ctx, address, repos, plan) {
  const other = repos.filter((r) => r !== PERSONAL_REPO);
  if (other.length) {
    throw fail(404, `none of your apps publishes into ${other.join(', ')}. Your free app takes "${PERSONAL_REPO}"; for any other repo, make an app that follows it (${ctx.site ?? 'https://fangorn.network'}/#/account)`, { body: { needsApp: other } });
  }
  return personalApp(ctx, address, plan);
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
 * `req`: the incoming request (its payment header, for x402). `unmetered`: Fangorn's own publishes for the person (an
 * app's agent card, worker/cards.js), which don't count against their plan. → Response
 */
export async function publish(ctx, token, body, req, { unmetered = false } = {}) {
  // `token` is a bearer, or a global grant the caller already resolved (the account page's signed-in session).
  // A bearer must be a token for fangorn.network (SITE_AUD): one made for some other app doesn't publish here.
  const g = typeof token === 'object' && token ? token : await ctx.grants.ofFor(token, SITE_AUD);
  const site = ctx.site ?? 'https://fangorn.network';
  if (!g) throw fail(401, `Authorization: Bearer <your Fangorn token>: make one at ${site}/#/account`);
  if ((g.kind ?? 'app') !== 'global') throw fail(403, "that's an app's grant: publish at that app's own /publish, or use your Fangorn token here");
  const shape = shapeOf(body);
  // Scopes (worker/grants.js): `me` is enough for their `me` repo; anything else needs `publish`.
  const others = shape.repos.filter((r) => r !== PERSONAL_REPO);
  if (others.length && !allows(g, 'publish')) throw fail(403, `this token publishes only into "${PERSONAL_REPO}": connect an agent with a token that can do "Everything" at ${site}/#/account to publish into ${others.join(', ')}`);
  if (!others.length && !allows(g, 'me') && !allows(g, 'publish')) throw fail(403, `this token can't publish into "${PERSONAL_REPO}"`);
  const address = g.address, meter = ctx.meter(address);
  const plan = (await meter.state()).plan;
  const route = (await routeFor(ctx, address, shape.repos, body.app)) ?? (await fallback(ctx, address, shape.repos, plan));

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

  if (unmetered) {
    const res = await forward();
    if (res.ok) poke();
    return withVia(res, { via });
  }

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
  const account = `${site}/#/account`;
  if (!ctx.x402) throw fail(402, `this month's free publishes are used: more next month`, { body: { account } });
  const price = usd(held.due);
  const res = await ctx.x402.charge(req, price, forward, { body });
  if (res.status === 402) return withVia(res, { error: `this month's free publishes are used: this one costs ${price} (USDC, x402)`, price, account });
  if (res.ok) {
    const receipt = receiptOf(res);
    await meter.paid({ commits: shape.commits, bytes: shape.bytes, usd: held.due, tx: receipt?.transaction ?? null, network: receipt?.network ?? null });
    poke();
  }
  return withVia(res, { via, usage: { plan: held.plan, paid: res.ok ? price : false } });
}

/**
 * An app's /mcp with a Fangorn token (fgn_g_…): the app can't use that token (/api/grant shows it no repos), so its
 * `publish` tool goes the way /api/publish does, pinned to `app`, and the answer comes back as the tool's result. Any
 * other message → null, for the app to answer itself.
 */
export async function mcpPublish(ctx, token, msg, req, app) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.method !== 'tools/call' || msg.params?.name !== 'publish') return null;
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id ?? null, result });
  const refused = (text) => ok({ isError: true, content: [{ type: 'text', text }] });
  try {
    const args = msg.params.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
    const res = await publish(ctx, token, { ...args, app }, req);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return refused(body.error ?? `publish failed (${res.status})`);
    return ok({ content: [{ type: 'text', text: JSON.stringify(body) }] });
  } catch (e) { return refused(e?.message ?? String(e)); }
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
