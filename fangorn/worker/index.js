// fangorn.network's Worker: the site (dist/, as before); the registry of every repo, for people at /api/repos and
// for agents at /mcp; and /api, where people and agents publish, and apps get people's updates signed.
//
// The registry is a Fangorn app like any other: a westmarch repos index over every repo (follow ["*"]) at
// registry-sepolia.fangorn.network. /api/repos passes through to it; /mcp does too, with three tools of this Worker's
// own added (publish, whoami, usage), so one MCP server finds, reads and publishes.
//
//   GET    /api/repos?q=&publisher=&k=   → { stitch, repos }: repos by meaning, or newest first without q  (its /repos)
//   POST   /mcp                          the registry's tools (find, repo, read, …) + publish, whoami, usage, my_search, my_get,
//                                        create_app, update_app, remove_app (worker/mcp.js)
//
// A person's Fangorn token (fgn_g_…, worker/grants.js) works on every endpoint below that takes one:
//   POST   /api/tokens  { preset? }      Authorization: <Privy access token>  → { token, address, preset, scopes }: a new
//                                        Fangorn token, "agent" (default: me, publish, apps) or "data" (me), replacing that preset's last one
//   DELETE /api/tokens  { preset? }      Authorization: <Privy access token>  → {}: that preset's token, or every one
// Scopes (worker/grants.js): me (their `me` repo, read and publish), publish (any of their repos), apps (make, change,
// remove and pay for apps: /api/apps, /api/limit). Publishing past `me` needs publish; a signed-in session has all.
//   GET    /api/me                       Fangorn token or Privy  → { address, usage, limits, apps }
//   GET    /api/me/records | /api/me/search?q= | /api/me/file/<id>   Privy  → their `me` repo, opened (worker/mine.js)
//   POST   /api/publish (also /publish)  Fangorn token  → into the caller's repos, wherever they're hosted (worker/gateway.js)
//   GET    /api/purchases/<key>          none (the key is the capability)  → a file bought with the MCP `buy` tool, for 24 h (worker/buy.js)
//   POST   /api/limit { usd }            Fangorn token or Privy   the most their wallet may pay Fangorn a month (worker/wallet.js) → { limit, owed, resumed }
//   POST   /api/balance                  Fangorn token or Privy   nothing to top up any more: answers a $1 x402 challenge (ops' deploy check reads it) and never takes a payment
//   GET    /api/rates                    → what an app costs to run (worker/billing.js), for the page
//
// Every BILL_EVERY (the cron in wrangler.jsonc) apps besides personal ones are billed by use against their owners'
// balances, and paused at $0 (worker/billing.js). BILLING_MARKUP overrides the markup over Cloudflare's prices.
//
// BILLING=metered turns all of that on: app balances and their bills, pay as you go past the free allowance.
// Unset, the site is on the free tier alone (src/tiers.js): a personal app plus free.views others, no bills, and
// no payment taken for infra (/api/limit refuses, publishes past the allowance wait for next month).
// The tiers' numbers are src/tiers.js; TIERS (JSON) overrides any of them for an environment.
//   GET    /api/tiers                    → { tiers, lines, metered }: the tiers in force, for the pages that show them
//   POST   /api/me/repos { name }        Fangorn token or Privy  → { repos }: a private repo, in their personal app
//   DELETE /api/me/repos/<name>          Fangorn token or Privy  → { repos }: no longer followed (its records stay on chain, sealed)
// Infra costs real dollars, so staging (paid in testnet USDC) stays free tier; turn it on where payments are real.
// App owners' own prices (selling an app's reads) work either way: that's their money, not ours.
//   /api/apps …                          Fangorn token or Privy: their apps in the pool (worker/apps.js)
//   GET    /apps/<name>/.well-known/agent-card.json   the app's agent card, bound in the registry when it's made (worker/cards.js)
//   /apps/<name>/…                       a pooled app's own routes (/mcp, /search, /api.json…), for apps without a hostname
//   POST   /apps/<name>/publish          with a Fangorn token: /api/publish into that app (a derived grant); app grants go to the app
//
// Per-app grants, as before (an app asks a person once, at #/connect):
//   POST   /api/grants  { app, repos, perDay? }  Authorization: <Privy access token>  → { token, address }
//   DELETE /api/grants  { app }          Authorization: <Privy access token>  → {}
//   GET    /api/grant                    Authorization: Bearer <grant token>  → { address, app, repos, perDay }
//   POST   /api/sign    { message } | { messages }   Authorization: Bearer <grant token>  → { signature(s) }
//
// /api/sign takes an Update's message, checks it against the grant (worker/grants.js), and signs it as the person's
// embedded wallet through Privy, with Fangorn's authorization key. A Fangorn token signs nothing itself: /api/publish
// derives a grant for one app and one call, and that app asks /api/sign with it.
//
//   POST   /api/deploy  …  a dedicated deployment request (worker/deploy.js): a PR to the ops repo, paid over x402 v1
//
// Bindings: ASSETS; KV GRANTS and DEPLOYS; Durable Object METER (class Meter: each account's usage and balance); service
// POOL (westmarch-pool). Vars: PRIVY_APP_ID, PAY_TO (Fangorn's treasury: pay-as-you-go payments and top-ups),
// X402_NETWORK (default eip155:8453, Base), X402_FACILITATOR (default PayAI),
// BASE_RPC_URL?, REGISTRY_URL?, FANGORN_NETWORK? (baseSepolia, the default, or base), DEPLOYMENT? (JSON, over that network: e.g. its upload worker, a local sandbox chain).
// Sandbox only (never production, only on localhost): SANDBOX_KEYS (JSON { name: private key }) signs in place of Privy,
// and POST /api/dev/token { who } issues those names' Fangorn tokens. Secrets: PRIVY_APP_SECRET, PRIVY_PRIVATE_KEY, POOL_ADMIN_TOKEN (the pool's ADMIN_TOKEN),
// GITHUB_TOKEN (for /api/deploy).

import { DurableObject } from 'cloudflare:workers';
import { PrivyClient } from '@privy-io/node';
import { deployedNetwork } from '@fangorn-network/westmarch/core/network';
import { activeNamed, addNamed, grants, appOf, reposOf, perDayOf, updateFor, allows, scopesOf, grantView, SITE_AUD, MAX_BATCH } from './grants.js';
import { github, chain, facilitator, ledger, deploy, FREE_SLOTS } from './deploy.js';
import { apps, route as appsRoute, viewLimits } from './apps.js';
import { publish, mcpPublish, personalName, ensurePersonal, addPrivateRepo, removePrivateRepo, privateReposOf } from './gateway.js';
import { meter, limitOf, MAX_LIMIT } from './meter.js';
import { network, network as publishesOn, setNetwork } from './network.js';
import { tiers, setTiers, describe } from '../src/tiers.js';
import { billAll, settle, ratesOf } from './billing.js';
import { collect, usdcOn } from './wallet.js';
import { poolOf } from './pool.js';
import { cardFor, cardPathOf, bindCard, unbindCard } from './cards.js';
import { priced, PAYMENT_HEADERS, NETWORK, FACILITATOR_MAINNET } from './x402.js';
import { getAddress } from 'viem';
import { prepareBulk, handleBulk, uploadStub } from './bulk.js';
import { oauth, exchange, resolveAccess, authenticate, access } from './oauth.js';
import { mcp } from './mcp.js';
import { buy, purchases } from './buy.js';
import { mine, personalCall } from './mine.js';
import { runAppTool } from './agentApps.js';
import { fakePool } from './mockpool.js';
import { privateKeyToAccount } from 'viem/accounts';

const REGISTRY = 'https://registry-sepolia.fangorn.network'; // REGISTRY_URL overrides (an environment's own registry)

const CORS = {
  'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE',
  'access-control-allow-headers': `content-type, authorization, mcp-protocol-version, ${PAYMENT_HEADERS.request}`,
  'access-control-expose-headers': `www-authenticate, ${PAYMENT_HEADERS.expose}`,
};
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...CORS } });
const withCors = (res) => { const out = new Response(res.body, res); for (const [k, v] of Object.entries(CORS)) out.headers.set(k, v); return out; };
const bearer = (req) => req.headers.get('authorization')?.match(/^Bearer\s+(\S+)/i)?.[1];
const fail = (status, message) => Object.assign(new Error(message), { status });

/** Each account's usage and what it owes (worker/meter.js), one per address. */
export class Meter extends DurableObject {
  constructor(ctx, env) { super(ctx, env); setTiers(env.TIERS); setNetwork(env.FANGORN_NETWORK); this.m = meter(ctx.storage); }
  state() { return this.m.state(); }
  reserve(n) { return this.m.reserve(n); }
  release(n) { return this.m.release(n); }
  landed() { return this.m.landed(); }
  paid(p) { return this.m.paid(p); }
  account() { return this.m.account(); }
  setLimit(usd) { return this.m.setLimit(usd); }
  setUnfunded(on) { return this.m.setUnfunded(on); }
  hold(p) { return this.m.hold(p); }
  unhold(nonce) { return this.m.unhold(nonce); }
  settled(nonce, p) { return this.m.settled(nonce, p); }
  billApp(name, usage, o) { return this.m.billApp(name, usage, o); }
  stopped(name, on) { return this.m.stopped(name, on); }
  forget(name) { return this.m.forget(name); }
}

// One short-lived object per upload. Its storage holds authorization and progress, never file contents.
export class BulkUpload extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      // A fresh instance has no in-flight publish. The last attempted batch may already have landed.
      const progress = await ctx.storage.get('progress');
      if (progress?.state === 'publishing') {
        await ctx.storage.put('progress', { ...progress, state: 'unconfirmed', error: 'upload interrupted; verify the next batch before retrying' });
      }
    });
  }
  async prepare(ticket) {
    await this.ctx.storage.setAlarm(ticket.expires + 24 * 60 * 60 * 1000);
    await this.ctx.storage.put('ticket', ticket);
  }
  fetch(req) {
    return handleBulk(req, this.ctx.storage, gatewayOf(this.env, this.ctx, '/api/publish', new URL(req.url).origin));
  }
  alarm() { return this.ctx.storage.deleteAll(); }
}

function privyOf(env) {
  if (!env.PRIVY_APP_ID || !env.PRIVY_APP_SECRET || !env.PRIVY_PRIVATE_KEY) throw fail(503, 'signing is not set up');
  return { client: new PrivyClient({ appId: env.PRIVY_APP_ID, appSecret: env.PRIVY_APP_SECRET }), key: env.PRIVY_PRIVATE_KEY.replace(/^wallet-auth:/, '') };
}

/** A Privy access token → the person's embedded Ethereum wallet: { address, wallet, user }. */
async function walletOf(privy, accessToken) {
  const { user_id } = await privy.client.utils().auth().verifyAccessToken(accessToken ?? '').catch(() => { throw fail(401, 'sign in again'); });
  const u = await privy.client.users()._get(user_id);
  const w = u.linked_accounts.find((a) => a.type === 'wallet' && a.connector_type === 'embedded' && a.chain_type === 'ethereum' && a.id);
  if (!w) throw fail(403, 'this account has no Fangorn wallet: sign in with email');
  return { address: w.address, wallet: w.id, user: user_id };
}

/** A Privy access token → the person's Ethereum address: their Fangorn wallet, or else any wallet they linked. */
async function addressOf(privy, accessToken) {
  const { user_id } = await privy.client.utils().auth().verifyAccessToken(accessToken ?? '').catch(() => { throw fail(401, 'sign in again'); });
  const wallets = (await privy.client.users()._get(user_id)).linked_accounts.filter((a) => a.type === 'wallet' && a.chain_type === 'ethereum');
  const w = wallets.find((a) => a.connector_type === 'embedded') ?? wallets[0];
  if (!w) throw fail(403, 'this account has no wallet: sign in with email');
  return w.address;
}

/**
 * Who's asking: a Fangorn token (fgn_g_…) or a Privy access token → their address. `scope`: what a token must allow
 * (worker/grants.js); a signed-in session allows everything.
 */
async function callerOf(req, env, scope) {
  const t = bearer(req);
  // A Fangorn token is checked as itself, also in local mode, so agents can be tried locally; anything else is the local caller there.
  const local = t?.startsWith('fgn_') ? null : localCaller(env, req);
  if (local) return local.address;
  if (!t) throw fail(401, 'Authorization: Bearer <your Fangorn token>');
  if (t.startsWith('fgn_')) {
    const g = await grants(env.GRANTS, env.OAUTH).ofFor(t, SITE_AUD);
    if (!g || g.kind !== 'global') throw fail(401, 'not a Fangorn token for fangorn.network: make one at fangorn.network/#/account');
    if (scope && !allows(g, scope)) throw fail(403, `this token can't manage or pay for apps: connect an agent with a token that can do "Everything" at fangorn.network/#/account`);
    return g.address;
  }
  return addressOf(privyOf(env), t);
}

/** Where the presets' tokens are good: fangorn.network itself, and the person's private personal app in the pool. */
const presetAud = (address) => [SITE_AUD, `pool:${personalName(address)}`];

/** The network /api/sign signs for: FANGORN_NETWORK's, with DEPLOYMENT (JSON: its upload worker, or a local sandbox chain) laid over it. */
const signingNetwork = (env) => deployedNetwork(network(), env.DEPLOYMENT);

/**
 * Sandbox signing, in place of Privy: SANDBOX_KEYS (JSON { name: private key }) signs for those addresses. Only when
 * the environment isn't production and the request came to localhost, so a key set by mistake on a deployed Worker
 * does nothing. → { name: account } or null.
 */
function sandboxOf(env, req) {
  if (!env.SANDBOX_KEYS || env.ENVIRONMENT === 'production') return null;
  if (!['localhost', '127.0.0.1'].includes(new URL(req.url).hostname)) return null;
  return Object.fromEntries(Object.entries(JSON.parse(env.SANDBOX_KEYS)).map(([who, key]) => [who, privateKeyToAccount(key)]));
}

/**
 * `pnpm run local` (LOCAL_MOCKS): the pool is an in-memory one (worker/mockpool.js) and the caller is whoever the
 * x-local-address header says (the dev site sends the signed-in wallet's), so no Privy secrets or pool are needed.
 * Like sandbox signing: never in production, and only for requests to localhost.
 */
const isLocal = (env, req) => Boolean(env.LOCAL_MOCKS) && env.ENVIRONMENT !== 'production' && ['localhost', '127.0.0.1'].includes(new URL(req.url).hostname);
let localPool;
const localPoolFetch = () => (localPool ??= fakePool()).fetcher;
/** The local caller: { address, wallet, user } from x-local-address, or null. */
function localCaller(env, req) {
  if (!isLocal(env, req)) return null;
  const address = req.headers.get('x-local-address');
  if (!/^0x[0-9a-fA-F]{40}$/.test(address ?? '')) throw fail(401, 'local mode: send x-local-address (the dev site does once you sign in)');
  // `npm run local:sandbox`: an address that's one of SANDBOX_KEYS signs as that key (/api/sign), so publishes land on the
  // sandbox chain end to end. Any other address is a mock caller: it can read and manage, not sign.
  const name = Object.entries(sandboxOf(env, req) ?? {}).find(([, a]) => a.address.toLowerCase() === address.toLowerCase())?.[0];
  if (name) return { address, wallet: `sandbox:${name}`, user: `sandbox:${name}` };
  return { address, wallet: `local:${address.toLowerCase()}`, user: `local:${address.toLowerCase()}` };
}

const meterOf = (env) => (address) => env.METER.get(env.METER.idFromName(address.toLowerCase()));
// A real pool (POOL + POOL_ADMIN_TOKEN) wins, also locally (`pnpm run local:pool`); LOCAL_MOCKS without one is the mock.
const mockPool = (env) => Boolean(env.LOCAL_MOCKS) && env.ENVIRONMENT !== 'production' && !(env.POOL && env.POOL_ADMIN_TOKEN);
const poolFrom = (env) => {
  if (mockPool(env)) return poolOf({ fetcher: localPoolFetch(), token: 'local' });
  if (!env.POOL || !env.POOL_ADMIN_TOKEN) throw fail(503, 'the pool is not connected yet');
  return poolOf({ fetcher: (u, i) => env.POOL.fetch(u, i), token: env.POOL_ADMIN_TOKEN });
};
const x402Of = (env) => ({ network: env.X402_NETWORK || NETWORK, facilitator: env.X402_FACILITATOR || FACILITATOR_MAINNET });

/** JSON-safe typed data for Privy: bigints as decimal strings. */
const plain = (v) => (typeof v === 'bigint' ? v.toString() : Array.isArray(v) ? v.map(plain) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v);

/**
 * A grant's wallet as an x402 signer ({ address, signTypedData }): the person's embedded wallet through Privy, with
 * Fangorn's signer (its policy must allow USDC transferWithAuthorization: README "Privy"), or a sandbox key locally.
 */
function walletSigner(env, req) {
  return async (g) => {
    if (String(g.wallet).startsWith('sandbox:')) {
      const account = sandboxOf(env, req)?.[g.wallet.slice(8)];
      if (!account) throw fail(403, 'sandbox signing is off here');
      return account;
    }
    if (String(g.wallet).startsWith('local:')) throw fail(403, 'local mode: this mock caller has no wallet to pay with (use npm run local:sandbox)');
    const privy = privyOf(env);
    return {
      address: getAddress(g.address),
      signTypedData: async ({ domain, types, primaryType, message }) => (await privy.client.wallets().ethereum().signTypedData(g.wallet, {
        params: { typed_data: plain({ domain, types, primary_type: primaryType, message }) },
        authorization_context: { authorization_private_keys: [privy.key] },
      })).signature,
    };
  };
}

/** The signer for `address`'s own wallet, found by address: what pays for their use past the free tier (worker/wallet.js). */
const signerOf = (env, req) => async (address) => {
  const local = req && Object.entries(sandboxOf(env, req) ?? {}).find(([, a]) => a.address.toLowerCase() === address.toLowerCase());
  if (local) return local[1];
  const u = await privyOf(env).client.users().getByWalletAddress({ address: getAddress(address) });
  const w = u.linked_accounts.find((a) => a.type === 'wallet' && a.connector_type === 'embedded' && a.chain_type === 'ethereum' && a.id && a.address.toLowerCase() === address.toLowerCase());
  if (!w) throw fail(403, 'only a Fangorn wallet (made by signing in with email) can pay for use');
  return walletSigner(env, req)({ wallet: w.id, address: w.address });
};

/** Collects what an address owes from its wallet (worker/wallet.js), where payments are on. */
const collectOf = (env, req) => async (address) => {
  const wall = meteredOf(env) && env.PAY_TO ? wallFor(env, 'POST /api/usage', 'Fangorn use past the free tier') : null;
  if (!wall) return { status: 'waiting', reason: 'payments are not set up' };
  const { network: on } = x402Of(env);
  return collect({ meterOf: meterOf(env), signerOf: signerOf(env, req), ...usdcOn(on), charge: (...a) => wall.charge(...a), site: 'https://fangorn.network', network: on }, address);
};

/** Their wallet's USDC (USD), or null when the chain can't be read just now. */
const usdcOf = async (env, address) => { try { return await usdcOn(x402Of(env).network).usdcOf(address); } catch { return null; } };

// Paywalls, one per isolate per route and settings (each asks its facilitator what it supports, once).
const walls = new Map();
function wallFor(env, route, description) {
  const { network, facilitator: fac } = x402Of(env), key = [route, env.PAY_TO, network, fac].join('|');
  if (!walls.has(key)) walls.set(key, priced(route, { payTo: env.PAY_TO, network, facilitator: fac, description }));
  return walls.get(key);
}

// One reader per isolate, so its session tokens are reused (worker/mine.js).
let reader;
const mineOf = (env) => (reader ??= mine({ pool: poolFrom(env), grants: grants(env.GRANTS, env.OAUTH) }));

/** Gateway context for /api/publish and MCP publish. */
const meteredOf = (env) => env.BILLING === 'metered';
const gatewayOf = (env, ctx, path = '/api/publish', site) => ({
  grants: grants(env.GRANTS, env.OAUTH), meter: meterOf(env), pool: poolFrom(env), fetcher: fetch, site,
  x402: meteredOf(env) ? wallFor(env, `POST ${path}`, 'one publish past the free tier') : null, collect: collectOf(env), waitUntil: (p) => ctx?.waitUntil?.(p),
});

// The caller as a global grant, for publishing on their wallet: a Fangorn token as is, a Privy session resolved.
const whoOf = async (req, env) => {
  const t = bearer(req), local = t?.startsWith('fgn_') ? null : localCaller(env, req); // a Fangorn token is itself, also locally
  return local ? { kind: 'global', ...local } : t && !t.startsWith('fgn_') ? { kind: 'global', ...await walletOf(privyOf(env), t) } : t;
};

// `req`/`ctx`: the caller's request, so an app's agent card can be bound (on create) and unbound (on remove) on their
// wallet. Without them, no cards.
const appsOf = (env, site, req, ctx) => {
  const pay = x402Of(env);
  // A card (un)bound on the caller's wallet, through the app, unmetered.
  const cardPublish = async (body) => publish(gatewayOf(env, ctx, '/api/publish', site), await whoOf(req, env), body, req, { unmetered: true });
  return apps({
    pool: poolFrom(env),
    payToFor: async (owner) => ({ payTo: getAddress(owner) }), // what a view sells goes straight to its owner: Fangorn takes no cut
    x402: pay, chain: chain(), site,
    account: async (address) => {
      const [a, usdc] = await Promise.all([meterOf(env)(address).account(), usdcOf(env, address)]);
      return { ...a, usdc };
    },
    setLimit: (address, n) => meterOf(env)(address).setLimit(n),
    ...(meteredOf(env) && { metered: true, billNow: (owner, name) => billOne(env, owner, name) }),
    ...(req && {
      bindCard: async (s) => bindCard(s, { site, publish: cardPublish }),
      unbindCard: async (s) => unbindCard(s, { publish: cardPublish }),
    }),
  });
};

const markupOf = (env) => (env.BILLING_MARKUP != null ? Number(env.BILLING_MARKUP) : tiers().payg.viewMarkup);

/** One app's bill now (before it's removed): its usage since the last look, then forgotten. */
async function billOne(env, owner, name) {
  const pool = poolFrom(env), s = await pool.get(name, owner);
  const m = meterOf(env)(owner);
  if (s?.usage) await m.billApp(name, s.usage, { markup: markupOf(env) });
  await m.forget(name);
}

const settleCtx = (env, req) => ({ pool: poolFrom(env), meterOf: meterOf(env), collect: collectOf(env, req), log: (m) => console.error(m) });

/** The cron: every paid app billed and collected for, those that can't be paid for paused (worker/billing.js). */
async function billing(env) {
  if (!meteredOf(env) || !env.POOL || !env.POOL_ADMIN_TOKEN) return [];
  const out = await billAll({ ...settleCtx(env), markup: markupOf(env) });
  for (const r of out.filter((r) => r.paused)) console.log(`billing: paused ${r.name} (${r.owner})`);
  return out;
}

/** POST /api/limit { usd }: the most their wallet may pay a month. Collects what's owed; apps stopped for it resume. */
async function setLimit(req, env, address, body) {
  if (!meteredOf(env)) throw fail(403, 'no payments here: this is the free tier');
  const m = meterOf(env)(address);
  await m.setLimit(limitOf(body.usd));
  const { resumed } = await settle(settleCtx(env, req), address);
  const { limit, owed } = await m.account();
  return { limit, owed, resumed };
}

/**
 * POST /api/balance: there's no balance to top up now. ops' deploy check (infra/verify.mjs x402.challenge) reads this
 * route's $1 challenge, so an unpaid call still gets one; a paid call is refused, and a refusal is never settled.
 * Goes once that check asks something else.
 */
async function noBalance(req, env, body) {
  if (!meteredOf(env)) throw fail(403, 'no payments here: this is the free tier');
  if (!env.PAY_TO) throw fail(503, 'payments are not set up yet');
  const gone = async () => json({ error: 'nothing to top up: use past the free tier is paid from your wallet\'s USDC. You were not charged' }, 410);
  return withCors(await wallFor(env, 'POST /api/balance', 'Not in use: nothing is charged').charge(req, '$1', gone, { body }));
}

/** /api/me: who, their usage, and their apps. */
async function me(env, address, site) {
  const [s, usdc] = await Promise.all([meterOf(env)(address).state(), meteredOf(env) ? usdcOf(env, address) : null]);
  const list = env.POOL || env.LOCAL_MOCKS ? await appsOf(env, site).list(address).catch(() => []) : [];
  const personal = list.find((a) => a.name === personalName(address)), views = viewLimits(meteredOf(env));
  return {
    // limits: the tier's numbers for this account; usage.commits (this month's) and usage.stored count against them (worker/meter.js).
    tier: { ...views, views: list.filter((a) => !a.personal).length, privateRepos: tiers().free.privateRepos, metered: meteredOf(env) },
    repos: privateReposOf(personal?.config, address),
    address, month: s.month, usage: s.used, limits: s.limits, payments: s.payments.slice(0, 10), apps: list, personal: personalName(address),
    usdc, owed: s.owed, credit: s.credit, limit: s.limit, unfunded: s.unfunded, spend: s.spend, stopped: s.stopped,
  };
}

async function api(req, env, ctx, path) {
  const store = grants(env.GRANTS, env.OAUTH);
  // Publish passes the parsed body to the gateway and only reads headers afterward.
  // Cloning here would retain another ~33 MiB of base64 at the file limit.
  const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)
    ? await (path === '/api/publish' ? req : req.clone()).json().catch(() => ({}))
    : {};
  // Sandbox only: a Fangorn token for one of SANDBOX_KEYS' names, without Privy.
  if (path === '/api/dev/token' && req.method === 'POST') {
    const keys = sandboxOf(env, req), account = keys?.[body.who];
    if (!keys) return json({ error: 'not found' }, 404);
    if (!account) return json({ error: `who: one of ${Object.keys(keys).join(', ')}` }, 400);
    return json({ token: await store.issueGlobal({ address: account.address, wallet: `sandbox:${body.who}`, user: `sandbox:${body.who}` }, 'agent', { aud: presetAud(account.address) }), address: account.address });
  }
  if (path === '/api/tokens') {
    const who = localCaller(env, req) ?? await walletOf(privyOf(env), bearer(req));
    if (req.method === 'GET') return json({ tokens: await store.listGlobal(who.user) });
    if (req.method === 'POST') {
      // For fangorn.network and their personal app (the presets' audience). `name`: one more named token, else the
      // preset's one (replacing the last).
      const preset = body.preset ?? 'agent', token = await store.issueGlobal(who, preset, { aud: presetAud(who.address), name: body.name });
      const g = await store.of(token);
      return json({ token, address: who.address, preset, scopes: scopesOf(g), aud: g.aud, ...(g.id && { id: g.id, name: g.name }) });
    }
    if (req.method === 'DELETE') {
      if (body.id !== undefined) await store.revokeNamed(who.user, body.id);
      else await store.revokeGlobal(who.user, body.preset);
      return json({});
    }
  }
  // The account page reading its own `me` (worker/mine.js): a signed-in session only. Agents read their personal app directly.
  if (req.method === 'GET' && (path === '/api/me/records' || path === '/api/me/search' || path.startsWith('/api/me/file/'))) {
    const who = localCaller(env, req) ?? await walletOf(privyOf(env), bearer(req));
    return withCors(await mineOf(env)(who, path, new URL(req.url).search));
  }
  if (path === '/api/me' && req.method === 'GET') return json(await me(env, await callerOf(req, env), new URL(req.url).origin));
  // The account page, at sign-in: make sure their personal app exists, then the same as GET /api/me.
  if (path === '/api/me/app' && req.method === 'POST') {
    const address = await callerOf(req, env);
    await ensurePersonal({ pool: poolFrom(env) }, address);
    return json(await me(env, address, new URL(req.url).origin));
  }
  if (path === '/api/publish' && req.method === 'POST') {
    // A Fangorn token, or the account page's signed-in session (a Privy access token): the same global grant either way.
    try { return withCors(await publish(gatewayOf(env, ctx, '/api/publish', new URL(req.url).origin), await whoOf(req, env), body, req)); }
    catch (e) { if (e.status === 402) return json({ error: e.message, ...e.body }, 402); throw e; }
  }
  // Private repos in their personal app (worker/gateway.js): sealed, read only by them. → { repos }
  if (path === '/api/me/repos' && req.method === 'POST') {
    const address = await callerOf(req, env);
    return json({ repos: await addPrivateRepo({ pool: poolFrom(env) }, address, String(body.name ?? '').trim().toLowerCase()) });
  }
  if (path.startsWith('/api/me/repos/') && req.method === 'DELETE') {
    const address = await callerOf(req, env);
    return json({ repos: await removePrivateRepo({ pool: poolFrom(env) }, address, decodeURIComponent(path.slice('/api/me/repos/'.length))) });
  }
  // The pricing tiers in force here (src/tiers.js, TIERS), for the pages that show them.
  if (path === '/api/tiers' && req.method === 'GET') return json({ tiers: tiers(), lines: describe(), metered: meteredOf(env) });
  if (path === '/api/limit' && req.method === 'POST') return json(await setLimit(req, env, await callerOf(req, env, 'apps'), body));
  if (path === '/api/balance' && req.method === 'POST') { await callerOf(req, env, 'apps'); return noBalance(req, env, body); }
  if (path === '/api/rates' && req.method === 'GET') return json({ ...ratesOf(markupOf(env)), minWallet: tiers().payg.minBalance, maxLimit: MAX_LIMIT, network: x402Of(env).network, metered: meteredOf(env), freeApps: viewLimits(meteredOf(env)).free, mostApps: viewLimits(meteredOf(env)).most });
  if (path === '/api/apps' || path.startsWith('/api/apps/')) return json(await appsRoute(appsOf(env, new URL(req.url).origin, req, ctx), req.method, path, await callerOf(req, env, 'apps'), body));
  if (path === '/api/grants') {
    const who = await walletOf(privyOf(env), bearer(req));
    if (req.method === 'POST') return json({ token: await store.issue(who, appOf(body.app), reposOf(body.repos), perDayOf(body.perDay)), address: who.address });
    if (req.method === 'DELETE') { await store.revoke(who.user, appOf(body.app)); return json({}); }
  }
  if (path === '/api/deploy' && req.method === 'POST') {
    if (!env.GITHUB_TOKEN || !env.DEPLOYS) return json({ error: 'deploying from the site is not set up yet' }, 503);
    const owner = await addressOf(privyOf(env), bearer(req));
    const dctx = {
      gh: github(env.GITHUB_TOKEN), repo: env.OPS_REPO || undefined, chain: chain(), kv: ledger(env.DEPLOYS),
      pay: facilitator(env.FACILITATOR_URL || undefined), payTo: env.PAY_TO, payNetwork: env.PAYMENT_NETWORK || 'base',
      slots: Number(env.FREE_SLOTS) || FREE_SLOTS, resource: new URL(req.url).href,
    };
    try { return json(await deploy(dctx, owner, body, req.headers.get('x-payment'))); }
    catch (e) { if (e.status === 402) return json(e.body, 402); throw e; }
  }
  if (path === '/api/grant' && req.method === 'GET') {
    const g = await store.of(bearer(req)), aud = new URL(req.url).searchParams.get('aud');
    // A token is for every app its holder owns in the pool (private apps ask with aud=pool:<name>), not only the personal one.
    const inPool = aud?.match(/^pool:([a-z0-9-]+)$/)?.[1];
    const owned = Boolean(inPool && g?.address && Array.isArray(g.aud) && !g.aud.includes(aud) && g.kind === 'global'
      && await poolFrom(env).get(inPool, g.address).catch(() => null));
    const { status, body: out } = grantView(g, aud, { owned });
    return json(out, status);
  }
  // { message } → { signature }, or { messages: [...] } → { signatures: [...] } (up to MAX_BATCH, all or none).
  if (path === '/api/sign' && req.method === 'POST') {
    const token = bearer(req), g = await store.of(token);
    if (!g) return json({ error: 'no such grant: connect again' }, 401);
    const many = Array.isArray(body.messages), messages = many ? body.messages : [body.message];
    if (!messages.length || messages.length > MAX_BATCH) return json({ error: `messages: 1 to ${MAX_BATCH}` }, 400);
    const typed = messages.map((m) => updateFor(g, m, signingNetwork(env))); // throws on anything the grant doesn't cover
    if (String(g.wallet).startsWith('sandbox:')) {
      const account = sandboxOf(env, req)?.[g.wallet.slice(8)];
      if (!account) return json({ error: 'sandbox signing is off here' }, 403);
      await store.spend(token, g, typed.length);
      const signatures = await Promise.all(typed.map((t) => account.signTypedData({ domain: t.domain, types: t.types, primaryType: t.primaryType, message: t.message })));
      return json(many ? { signatures } : { signature: signatures[0] });
    }
    const privy = privyOf(env);
    await store.spend(token, g, typed.length);
    const sign = async (t) => (await privy.client.wallets().ethereum().signTypedData(g.wallet, {
      params: { typed_data: { domain: t.domain, types: t.types, primary_type: t.primaryType, message: { ...t.message, epoch: t.message.epoch.toString() } } },
      authorization_context: { authorization_private_keys: [privy.key] },
    })).signature;
    const signatures = [];
    for (let i = 0; i < typed.length; i += 5) signatures.push(...await Promise.all(typed.slice(i, i + 5).map(sign))); // 5 at a time, gentle on Privy
    return json(many ? { signatures } : { signature: signatures[0] });
  }
  return json({ error: 'not found' }, 404);
}

/**
 * GET /api/health: what's deployed and whether it's wired, for an environment's verify step. Says whether each secret
 * is set, never its value.
 */
async function health(env) {
  let pool = null;
  if (env.POOL) {
    try { pool = await (await env.POOL.fetch('https://pool/_pool/health')).json(); } catch (e) { pool = { ok: false, error: String(e?.message ?? e) }; }
  }
  const { network, facilitator: fac } = x402Of(env);
  return {
    ok: true, service: 'fangorn-website', commit: env.BUILD_COMMIT ?? null, env: env.ENVIRONMENT ?? null,
    signer: env.PRIVY_APP_SECRET && env.PRIVY_PRIVATE_KEY ? 'privy' : env.SANDBOX_KEYS && env.ENVIRONMENT !== 'production' ? 'sandbox' : null,
    ...(env.DEPLOYMENT && { deployment: JSON.parse(env.DEPLOYMENT).rpcUrl ?? 'custom' }),
    publishes: publishesOn(), registry: env.REGISTRY_URL || REGISTRY, pool,
    x402: { network, facilitator: fac, payTo: env.PAY_TO ?? null },
    configured: {
      privy: Boolean(env.PRIVY_APP_ID && env.PRIVY_APP_SECRET && env.PRIVY_PRIVATE_KEY), pool: Boolean(env.POOL && env.POOL_ADMIN_TOKEN),
      meter: Boolean(env.METER), grants: Boolean(env.GRANTS), payTo: Boolean(env.PAY_TO),
      billing: { metered: meteredOf(env), markup: markupOf(env) },
    },
  };
}

/**
 * MCP my_search / my_get: their personal app's own search or get, called with their token as is (the app checks it for
 * itself: worker/grants.js presetAud makes it good there). The token must be theirs for the site (callerOf), so we know
 * whose app to ask. → the app's tool result.
 */
async function personalTool(env, token, tool, args) {
  const address = await callerOf(new Request('https://fangorn.network/mcp', { headers: { authorization: `Bearer ${token}` } }), env);
  const call = personalCall(address, tool, args);
  const res = await poolFrom(env).app(personalName(address), '/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(call) });
  const out = await res.json().catch(() => null);
  if (out?.result) return out.result;
  return { isError: true, content: [{ type: 'text', text: out?.error?.message ?? out?.error ?? `your personal app answered ${res.status}` }] };
}

/** /mcp and /api/repos: the registry's own /mcp and /repos, as they answer. */
async function registry(req, path, env) {
  const u = new URL(req.url), to = new URL(path === '/mcp' ? '/mcp' : '/repos', env?.REGISTRY_URL || REGISTRY);
  to.search = u.search;
  const res = await fetch(new Request(to, req));
  return new Response(res.body, { status: res.status, headers: { ...Object.fromEntries(res.headers), ...CORS } });
}

export class OAuth extends DurableObject {
  async registrationKey() {
    return this.ctx.blockConcurrencyWhile(async () => {
      const existing = await this.ctx.storage.get('key');
      if (existing) return existing;
      const key = crypto.getRandomValues(new Uint8Array(32));
      await this.ctx.storage.put('key', key);
      return key;
    });
  }
  async named() { return activeNamed(this.ctx.storage); }
  async byHash(hash) {
    const grant = (await this.named()).find(g => g.hash === hash);
    if (!grant) return null;
    delete grant.hash;
    return grant;
  }
  async addNamed(grant) {
    return this.ctx.blockConcurrencyWhile(() => addNamed(this.ctx.storage, this.env.GRANTS, grant));
  }
  async removeNamed(id) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const entries = await this.named();
      if (!entries.some(g => g.id === id)) return false;
      await this.ctx.storage.put('named', entries.filter(g => g.id !== id));
      return true;
    });
  }
  async clearNamed() { await this.ctx.storage.delete('named'); }
  async save(data, ttl) {
    const expires = Date.now() + ttl;
    await this.ctx.storage.setAlarm(expires);
    await this.ctx.storage.put('state', { ...data, expires });
  }
  async registration() {
    const s = await this.ctx.storage.get('state');
    if (!s?.uris || s.expires <= Date.now()) return null;
    // Keep pre-upgrade UUID registrations alive while clients still use them.
    const year = 365 * 86400000;
    if (s.expires - Date.now() < year / 2) await this.save(s, year);
    return s;
  }
  async exchange(id, resource, params) {
    return this.ctx.blockConcurrencyWhile(() => exchange(this.ctx.storage, this.env, id, resource, params));
  }
  async access(resource, token) {
    return access(await this.ctx.storage.get('state'), resource, token);
  }
  async alarm() { await this.ctx.storage.deleteAll(); }
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url), path = url.pathname === '/publish' ? '/api/publish' : url.pathname;
    try { setTiers(env.TIERS); setNetwork(env.FANGORN_NETWORK); } catch (e) { return json({ error: e.message }, 500); } // a typo in TIERS fails loudly, not as wrong limits
    const authRoute = path.startsWith('/oauth/') || path.startsWith('/.well-known/oauth-');
    if (req.method === 'OPTIONS' && (authRoute || path === '/mcp' || path.startsWith('/api/') || path.startsWith('/apps/'))) return new Response(null, { headers: CORS });
    try {
      if (authRoute) return withCors(await oauth(req, env, async () => {
        const who = localCaller(env, req) ?? await walletOf(privyOf(env), bearer(req));
        return { who, aud: presetAud(who.address) };
      }));
      if (path === '/api/repos' && req.method === 'GET') return registry(req, path, env);
      if (path === '/api/health' && req.method === 'GET') return json(await health(env));
      const bought = req.method === 'GET' && path.match(/^\/api\/purchases\/([0-9a-f]{48})$/);
      if (bought) return (await purchases(env.GRANTS).serve(bought[1])) ?? json({ error: 'no such purchase, or its link expired (they last 24 hours)' }, 404);
      const upload = path.match(/^\/api\/publish-uploads\/([0-9a-f-]{36})$/);
      if (upload) return withCors(await uploadStub(env.BULK_UPLOADS, upload[1]).fetch(req));
      if (path === '/mcp') {
        const token = bearer(req);
        const challenge = authenticate(url.origin);
        // This transport doesn't offer an SSE stream. Anonymous probes must
        // not trigger login. Explicit OAuth clients can use well-known discovery.
        if (!token && req.method === 'GET') return new Response(null, { status: 405, headers: { ...CORS, allow: 'POST, OPTIONS' } });
        let grant;
        if (token?.startsWith('fgn_o.')) {
          grant = await resolveAccess(env, url.origin + '/mcp', token);
          if (!grant || !await grants(env.GRANTS, env.OAUTH).ofFor(grant, SITE_AUD)) {
            return new Response(null, { status: 401, headers: { ...CORS, 'www-authenticate': challenge + ', error="invalid_token"' } });
          }
          // Keep both credentials out of calls forwarded to the registry.
          const headers = new Headers(req.headers);
          headers.delete('authorization');
          req = new Request(req, { headers });
        }
        return await mcp(req, {
          grant, challenge,
          registry: (r) => registry(r, '/mcp', env),
          publish: async (token, body, r) => publish(gatewayOf(env, ctx, '/mcp', url.origin), token, body, r),
          site: url.origin,
          prepareBulk: (token, args) => prepareBulk(env.BULK_UPLOADS, grants(env.GRANTS, env.OAUTH), url.origin, token, args),
          me: async (token) => me(env, await callerOf(new Request(req.url, { headers: { authorization: `Bearer ${token}` } }), env), url.origin),
          personal: async (token, tool, args) => personalTool(env, token, tool, args),
          createRepo: async (token, name) => {
            const address = await callerOf(new Request(req.url, { headers: { authorization: `Bearer ${token}` } }), env);
            return addPrivateRepo({ pool: poolFrom(env) }, address, name);
          },
          buy: async (token, args) => {
            const g = await grants(env.GRANTS, env.OAUTH).ofFor(token, SITE_AUD);
            if (!g || g.kind !== 'global') throw fail(401, 'not a Fangorn token for fangorn.network: make one at fangorn.network/#/account');
            if (!allows(g, 'apps')) throw fail(403, 'this token can\'t pay for things: connect an agent with a token that can do "Everything" at fangorn.network/#/account');
            return buy({ pool: poolFrom(env), signer: walletSigner(env, req), keep: purchases(env.GRANTS).keep, site: url.origin, network: x402Of(env).network }, g, args);
          },
          appTool: async (token, tool, args) => {
            const as = new Request(req.url, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
            return runAppTool(appsOf(env, url.origin, as, ctx), await callerOf(as, env, 'apps'), tool, args);
          },
          json,
        });
      }
      // A pooled app's agent card, made here from its config (the pool doesn't serve one).
      const carded = req.method === 'GET' && cardPathOf(path);
      if (carded && ((env.POOL && env.POOL_ADMIN_TOKEN) || mockPool(env))) {
        const card = cardFor(await poolFrom(env).get(carded), { site: url.origin, network: signingNetwork(env) });
        return withCors(card ? json(card) : json({ error: `${carded} has no agent card` }, 404));
      }
      // An app's own /publish with a Fangorn token (fgn_g_…): the app can't use that token (it signs nothing itself, and
      // /api/grant shows it no repos), so it goes the way /api/publish does, pinned to this app: a grant derived for this
      // one call, metered like any publish. App grants (fgn_…) go to the app as before.
      const ownPublish = req.method === 'POST' && path.match(/^\/apps\/([a-z0-9-]+)\/publish$/);
      if (ownPublish && bearer(req)?.startsWith('fgn_g_')) {
        const body = await req.json().catch(() => null);
        if (!body || typeof body !== 'object') return withCors(json({ error: 'the body is { repo, record } | { repo, records } | { commits }' }, 400));
        return withCors(await publish(gatewayOf(env, ctx, path, url.origin), bearer(req), { ...body, app: ownPublish[1] }, req));
      }
      // The same for an app's /mcp: its `publish` tool, with a Fangorn token, goes through the gateway (worker/gateway.js
      // mcpPublish); every other message, and every other token, goes on to the app.
      const ownMcp = req.method === 'POST' && path.match(/^\/apps\/([a-z0-9-]+)\/mcp$/);
      if (ownMcp && bearer(req)?.startsWith('fgn_g_')) {
        const text = await req.text();
        let msg = null;
        try { msg = JSON.parse(text); } catch { /* not JSON: the app answers it */ }
        const out = await mcpPublish(gatewayOf(env, ctx, `/apps/${ownMcp[1]}/publish`, url.origin), bearer(req), msg, req, ownMcp[1]);
        if (out) return withCors(json(out));
        req = new Request(req.url, { method: req.method, headers: req.headers, body: text });
      }
      // A pooled app's routes under this site, for apps without a hostname of their own.
      if (/^\/apps\/[a-z0-9-]+(\/|$)/.test(path)) {
        if (isLocal(env, req) && mockPool(env)) return withCors(await localPoolFetch()(req.url, { method: req.method, headers: {} }));
        if (!env.POOL) return json({ error: 'the pool is not connected yet' }, 503);
        return withCors(await env.POOL.fetch(req));
      }
      if (!path.startsWith('/api/')) return env.ASSETS.fetch(req);
      return await api(req, env, ctx, path);
    } catch (e) { return json({ error: e?.message ?? String(e), ...(e?.body && typeof e.body === 'object' ? e.body : {}) }, e?.status ?? 400); }
  },
  async scheduled(_event, env, ctx) { setTiers(env.TIERS); setNetwork(env.FANGORN_NETWORK); ctx.waitUntil(billing(env)); },
};
