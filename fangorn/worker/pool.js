// The westmarch pool, as fangorn.network talks to it: over a service binding (POOL), with the pool's ADMIN_TOKEN, and
// acting for a person with x-westmarch-owner (westmarch's worker/control.js). The pool is the source of truth for apps;
// this Worker holds the policy (plans, prices, splits).

export const OWNER_HEADER = 'x-westmarch-owner';

/** `fetcher`: (url, init) → Response (env.POOL.fetch.bind(env.POOL), or a test's). */
export function poolOf({ fetcher, token, base = 'https://pool' }) {
  const admin = async (method, path, { body, owner, query = '' } = {}) => {
    const res = await fetcher(`${base}/_pool${path}${query}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(owner && { [OWNER_HEADER]: owner }), ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const must = (r) => {
    if (r.status >= 300) throw Object.assign(new Error(r.body?.error ?? `the pool answered ${r.status}`), { status: r.status >= 500 ? 502 : r.status });
    return r.body;
  };
  return {
    admin,
    list: async (owner) => must(await admin('GET', '/apps', { owner })).apps,
    get: async (name, owner) => { const r = await admin('GET', `/apps/${name}`, { owner }); return r.status === 404 ? null : must(r); },
    put: async (name, config, owner, { hostname = true } = {}) => must(await admin('PUT', `/apps/${name}`, { body: config, owner, query: hostname ? '' : '?hostname=none' })),
    remove: async (name, owner) => must(await admin('DELETE', `/apps/${name}`, { owner })),
    action: async (name, action, owner) => must(await admin('POST', `/apps/${name}/${action}`, { owner })),
    routes: async (publisher, repo) => must(await admin('GET', `/routes?publisher=${publisher}&repo=${encodeURIComponent(repo)}`)).routes,
    /** A request to a pooled app's own routes (/publish, /mcp…), by path. */
    app: (name, path, init) => fetcher(`${base}/apps/${name}${path}`, init),
  };
}
