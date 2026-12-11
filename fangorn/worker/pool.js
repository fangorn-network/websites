// The westmarch pool, as fangorn.network talks to it: over a service binding (POOL), with the pool's ADMIN_TOKEN, and
// acting for a person with x-westmarch-owner. The client is westmarch's own (@fangorn-network/westmarch/control, the
// one `westmarch apps` uses); this only takes the owner per call and reads a missing app as null. The pool is the source
// of truth for apps; this Worker holds the policy (the free tier, prices).

import { apps } from '@fangorn-network/westmarch/control';

/** `fetcher`: (url, init) → Response (env.POOL.fetch.bind(env.POOL), or a test's). */
export function poolOf({ fetcher, token, base = 'https://pool' }) {
  const as = (owner) => apps({ api: `${base}/_pool`, token, owner, fetch: fetcher });
  const operator = as();
  // The pool's 5xx is our 502; its 4xx (no such app, too many apps, a bad config) is the caller's.
  const must = async (p) => {
    try { return await p; } catch (e) { throw Object.assign(e, { status: e.status >= 500 ? 502 : e.status ?? 502 }); }
  };
  return {
    list: (owner) => must(as(owner).list()),
    get: async (name, owner) => {
      try { return await as(owner).get(name); } catch (e) { if (e.status === 404) return null; return must(Promise.reject(e)); }
    },
    put: (name, config, owner, opts) => must(as(owner).put(name, config, opts)),
    remove: (name, owner) => must(as(owner).remove(name)),
    action: (name, action, owner) => {
      if (!['pause', 'resume', 'run'].includes(action)) throw Object.assign(new Error(`no action ${action}`), { status: 404 });
      return must(as(owner)[action](name));
    },
    routes: (publisher, repo) => must(operator.routes(publisher, repo)),
    /** A request to a pooled app's own routes (/publish, /mcp…), by path. */
    app: (name, path, init) => operator.app(name, path, init),
  };
}
