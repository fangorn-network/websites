// Your apps in the pool, without the UI (src/Apps.jsx has that): the API client, the hooks over /api/apps, /api/rates
// and /api/balance, and what an app's follow rules and prices mean.
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from './authContext';
import { followKind } from './deploy';
import { DEFAULT_NET } from './fangorn';
import { pay402, refusalOf } from './x402';
import { truncate } from './format';

const NET = DEFAULT_NET; // the site's (VITE_NETWORK)
// A follow entry: publisher/repo, the publisher lowercased (as the pool matches them).
export const followOf = (publisher, repo) => `${publisher.toLowerCase()}/${repo}`;
// An app name the pool takes: lowercase letters, numbers, dashes.
// A repo name is what people and agents see; keep it to what a URL doesn't quote.
export const REPO_NAME = /^[a-z0-9][a-z0-9._-]{1,62}$/;

export const slug = (text) => text.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

/** fetch() against this site's API as the signed-in person. → JSON; { paymentRequired, res } on a 402; throws otherwise. */
// `pnpm run local`: the local Worker mocks the pool and Privy, and takes the caller from this header (worker/index.js).
export const LOCAL = import.meta.env.VITE_LOCAL_MOCKS === '1';
export const localHeaders = (address) => (LOCAL && address ? { 'x-local-address': address } : {});

const WALLET_WAIT = [500, 1000, 2000, 2000, 3000, 3000, 4000];

export function useApi() {
  const { getAccessToken, user } = useAuth();
  const address = user?.wallet?.address;
  return useCallback(async (method, path, body, headers = {}) => {
    const send = async () => fetch(path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await getAccessToken()}`, ...localHeaders(address), ...headers },
      ...(body && { body: JSON.stringify(body) }),
    });
    let res = await send();
    // A wallet Privy just made can take a few seconds to show up on Privy's server, which the Worker asks
    // (worker/index.js walletOf/addressOf → 403 "…no wallet…"). Wait for it rather than failing the first visit.
    for (const ms of WALLET_WAIT) {
      if (res.status !== 403 || !/no (Fangorn )?wallet/.test(await res.clone().text().catch(() => ''))) break;
      await new Promise((r) => setTimeout(r, ms));
      res = await send();
    }
    if (res.status === 402) return { res, paymentRequired: true };
    const out = res.headers.get('content-type')?.includes('json') ? await res.json().catch(() => ({})) : {};
    if (!res.ok) throw new Error(out.error || 'The account service is unavailable. Try again in a moment.');
    return out;
  }, [getAccessToken, address]);
}

/** A top-up of the apps balance, paid over x402 in USDC. → { topUp(usd), busy, error } */
export function useTopUp(onDone) {
  const { wallet, user } = useAuth();
  const api = useApi();
  const [state, setState] = useState({ busy: null, error: null });
  const topUp = async (usd) => {
    setState({ busy: usd, error: null });
    try {
      const first = await api('POST', '/api/balance', { usd });
      if (first.paymentRequired) {
        const { headers } = await pay402(first.res, wallet, user.wallet.address, { maxUsd: usd });
        const paid = await api('POST', '/api/balance', { usd }, headers);
        if (paid.paymentRequired) throw new Error(`The payment didn’t go through: ${await refusalOf(paid.res) ?? 'the facilitator refused it'}.`);
      }
      setState({ busy: null, error: null });
      onDone?.();
    } catch (e) {
      setState({ busy: null, error: /rejected|denied|closed/i.test(e?.message ?? '') ? 'Cancelled.' : e?.message ?? String(e) });
    }
  };
  return { topUp, ...state, ready: Boolean(wallet) };
}

/** What an app costs to run (GET /api/rates): { idleMonth, per1kRecords, per1kSearches, searchIndex, minBalance, topUps }. */
let ratesCache;
export function useRates() {
  const [rates, setRates] = useState(ratesCache ?? null);
  useEffect(() => {
    if (ratesCache) return;
    let stop = false;
    fetch('/api/rates').then((r) => r.json()).then((r) => { ratesCache = r; if (!stop) setRates(r); }, () => {});
    return () => { stop = true; };
  }, []);
  return rates;
}


// Selling an app's reads (worker/apps.js prices): a paid app charges the same price for every search, MCP tool call and
// full download (view.json), over x402, in USDC paid straight to its owner's wallet. Connecting an agent (MCP initialize, tools/list) stays free.
export const PAID_ROUTES = ['GET /search', 'POST /mcp/*', 'GET /view.json', 'GET /file/*'];
/** A price per call (USD) → the prices /api/apps takes; none → {} (public). */
export const pricesOf = (usd) => (usd ? Object.fromEntries(PAID_ROUTES.map((r) => [r, `$${Number(usd.toFixed(6))}`])) : {});
/** An app's price per call (USD), or null when it's public. */
export function priceOf(app) {
  const p = app?.config?.x402?.routes?.['GET /search'];
  const s = typeof p === 'object' ? p?.price : p;
  return s ? Number(String(s).replace('$', '')) : null;
}

export const MIN_PRICE = 0.001, MAX_PRICE = 100;
export const priceError = (p) => (p == null || (p >= MIN_PRICE && p <= MAX_PRICE) ? null : `A price from $${MIN_PRICE} to $${MAX_PRICE} a call.`);

/** Your named apps (the personal one left out, unless withPersonal): { apps, error, refresh, create, addTo }. */
export function useApps({ withPersonal = false } = {}) {
  const api = useApi();
  const [apps, setApps] = useState(null);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    api('GET', '/api/apps').then((o) => { if (!cancelled) { setApps((o.apps ?? []).filter((a) => withPersonal || !a.personal)); setError(null); } },
      (e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [api, tick, withPersonal]);
  const refresh = () => setTick((n) => n + 1);
  // description: the app's `instructions`, which agents get when they connect and its agent card gives as its
  // description (worker/cards.js).
  const create = async ({ name, follow, price, description, private: isPrivate }) => {
    const about = description?.trim();
    const made = await api('POST', '/api/apps', {
      name: slug(name), title: name.trim(), network: NET, follow, ...(about && { instructions: about }), ...(price && { prices: pricesOf(price) }),
      ...(isPrivate && { private: true }),
    });
    refresh();
    return made;
  };
  const addTo = async (app, entry) => {
    const follow = app.config.follow ?? [];
    if (follow.includes(entry)) return app;
    const out = await api('PATCH', `/api/apps/${app.name}`, { follow: [...follow, entry] });
    refresh();
    return out;
  };
  return { apps, error, refresh, create, addTo };
}

/** A follow rule in words. `me`: the signed-in address, so their own read as "you". */
export function describeFollow(rule, me) {
  const k = followKind(rule);
  const who = (p) => (me && p === me.toLowerCase() ? 'you' : truncate(p, 6, 4));
  switch (k.kind) {
    case 'repo': return me && k.publisher === me.toLowerCase() ? k.repo : `${k.repo} · ${who(k.publisher)}`;
    case 'publisher': return who(k.publisher) === 'you' ? 'Everything you publish' : `Everything ${who(k.publisher)} publishes`;
    case 'publisherPrefix': return `${who(k.publisher) === 'you' ? 'Your repos' : `${who(k.publisher)}’s repos`} starting “${k.prefix}”`;
    case 'name': return `Every repo named “${k.repo}”, from anyone`;
    default: return `Every repo starting “${k.prefix}”, from anyone`;
  }
}

/** An app's rules, shortly: the first few in words, then how many more. */
export function followSummary(follow = [], me, most = 3) {
  const words = follow.slice(0, most).map((f) => describeFollow(f, me));
  return follow.length > most ? `${words.join(' · ')} · ${follow.length - most} more` : words.join(' · ');
}

// What an app is shown as: its title, else its name without the network suffix.
export const appTitle = (a) => a.config?.name || a.name.replace(/-sepolia$/, '');
