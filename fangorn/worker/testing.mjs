// Test doubles for the portal's Worker modules: a KV, a pool that behaves like westmarch's admin API (owners, routes,
// app routes), and an x402 buyer.
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

export const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); }, m }; };
export const storage = () => { const m = new Map(); return { get: async (k) => structuredClone(m.get(k)), put: async (k, v) => { m.set(k, structuredClone(v)); } }; };

/** westmarch's pool, in memory: apps { name → { config, owner, paused, runtime, url } }; `published` records each /publish. */
export function fakePool({ apps = {}, publish } = {}) {
  const published = [], runs = [];
  const matches = (pattern, publisher, repo) => {
    const [p, r] = pattern.includes('/') ? pattern.split('/') : [null, pattern];
    return (!p || p.toLowerCase() === publisher.toLowerCase()) && (r.endsWith('*') ? repo.startsWith(r.slice(0, -1)) : r === repo);
  };
  const status = (name) => { const a = apps[name]; return a && { name, config: a.config, paused: Boolean(a.paused), hostname: a.hostname ?? null, owner: a.owner ?? null, runtime: a.runtime ?? 'pool', wallet: '0xwallet' }; };
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), method = init.method ?? 'GET', owner = init.headers?.['x-westmarch-owner']?.toLowerCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    const ok = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { 'content-type': 'application/json' } });
    const app = u.pathname.match(/^\/apps\/([^/]+)(\/.*)$/);
    if (app) {
      if (app[2] === '/publish') { published.push({ app: app[1], auth: init.headers.authorization, body }); return publish ? publish(app[1], init.headers.authorization, body) : ok({ publisher: '0xpub', repo: body.repo, cids: {}, txHash: '0xtx' }); }
      return ok({ app: app[1] });
    }
    if (u.pathname === '/_pool/routes') {
      const pub = u.searchParams.get('publisher'), repo = u.searchParams.get('repo');
      return ok({ routes: Object.entries(apps).filter(([, a]) => !a.paused && a.config.publishPerDay && (a.config.follow ?? []).some((f) => matches(f, pub, repo)))
        .map(([name, a]) => ({ name, runtime: a.runtime ?? 'pool', url: a.url ?? null, network: a.config.network, publishPerDay: a.config.publishPerDay, owner: a.owner ?? null })) });
    }
    if (u.pathname === '/_pool/apps') return ok({ apps: Object.keys(apps).filter((n) => !owner || apps[n].owner === owner).map(status) });
    const m = u.pathname.match(/^\/_pool\/apps\/([^/]+)(?:\/(pause|resume|run))?$/);
    if (!m) return ok({ error: 'not found' }, 404);
    const [, name, action] = m, a = apps[name], theirs = !owner || !a || a.owner === owner;
    if (!theirs) return ok({ error: 'no such app' }, 404);
    if (action) { if (!a) return ok({ error: 'no such app' }, 404); if (action === 'run') runs.push(name); else a.paused = action === 'pause'; return ok(status(name)); }
    if (method === 'GET') return a ? ok(status(name)) : ok({ error: 'no such app' }, 404);
    if (method === 'DELETE') { delete apps[name]; return ok({ removed: name }); }
    if (method === 'PUT') { apps[name] = { ...(a ?? { owner: owner ?? null }), config: { ...body, network: body.network ?? 'baseSepolia' } }; return ok(status(name)); }
    return ok({ error: 'method' }, 405);
  };
  return { fetcher, apps, published, runs };
}

/** A facilitator that accepts every payment (as westmarch's paywall tests have it). */
export const fakeFacilitator = (network) => {
  const f = { verified: [], settled: [] };
  f.getSupported = async () => ({ kinds: [{ x402Version: 2, scheme: 'exact', network }], extensions: [], signers: {} });
  f.verify = async (p, r) => { f.verified.push(r); return { isValid: true, payer: p.payload?.authorization?.from }; };
  f.settle = async (p, r) => { f.settled.push(r); return { success: true, transaction: '0xpaid', network: r.network, payer: p.payload?.authorization?.from }; };
  return f;
};
const buyer = new x402HTTPClient(new x402Client().register('eip155:*', new ExactEvmScheme(privateKeyToAccount(generatePrivateKey()))));
/** A 402 → the PAYMENT-SIGNATURE value paying what it asks. */
export async function payFor(res) {
  const required = buyer.getPaymentRequiredResponse((h) => res.headers.get(h), await res.clone().json());
  const headers = buyer.encodePaymentSignatureHeader(await buyer.createPaymentPayload(required)); // { "PAYMENT-SIGNATURE": "…" }
  return { required, headers, signature: Object.values(headers)[0] };
}
