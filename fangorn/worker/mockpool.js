// westmarch's pool admin API, in memory: the tests' pool (worker/testing.mjs), and the local one `pnpm run local`
// runs the Worker with (LOCAL_MOCKS), so the account page works end to end without the real pool.

/** westmarch's pool, in memory: apps { name → { config, owner, paused, runtime, url } }; `published` records each /publish. */
export function fakePool({ apps = {}, publish } = {}) {
  const published = [], runs = [];
  const matches = (pattern, publisher, repo) => {
    if (pattern.length > 2 && pattern.startsWith('/') && pattern.endsWith('/')) return new RegExp(pattern.slice(1, -1)).test(`${publisher.toLowerCase()}/${repo}`); // as the SDK's stitchFilter
    const [p, r] = pattern.includes('/') ? pattern.split('/') : [null, pattern];
    return (!p || p.toLowerCase() === publisher.toLowerCase()) && (r.endsWith('*') ? repo.startsWith(r.slice(0, -1)) : r === repo);
  };
  const status = (name) => { const a = apps[name]; return a && { name, config: a.config, paused: Boolean(a.paused), hostname: a.hostname ?? null, owner: a.owner ?? null, runtime: a.runtime ?? 'pool', wallet: '0xwallet' }; };
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), method = init.method ?? 'GET', owner = init.headers?.['x-westmarch-owner']?.toLowerCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    const ok = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { 'content-type': 'application/json' } });
    const app = u.pathname.match(/^\/apps\/([^/]+)(\/.*)?$/);
    if (app) {
      // `pnpm run local`: an app's page, so its link opens something.
      if (method === 'GET' && (app[2] ?? '/') === '/') {
        const a = apps[app[1]];
        return new Response(a ? `<!doctype html><meta charset="utf-8"><title>${app[1]}</title><body style="font:16px system-ui;padding:40px"><h1>${app[1]}</h1><p>Local mock of a pool app. It follows:</p><ul>${(a.config.follow ?? []).map((f) => `<li>${f}</li>`).join('')}</ul>` : 'no such app', { status: a ? 200 : 404, headers: { 'content-type': 'text/html' } });
      }
      if (app[2] === '/publish') { published.push({ app: app[1], auth: init.headers.authorization, body }); return publish ? publish(app[1], init.headers.authorization, body) : ok({ publisher: '0xpub', repo: body.repo, cids: {}, txHash: '0xtx' }); }
      // A private app's reads (westmarch src/indexer/reads.js), over what was published into it here.
      const rows = published.filter((p) => p.app === app[1]).flatMap(({ body: b }) => (b.records ?? (b.record ? [b.record] : [])).map((r) => ({ publisher: (apps[app[1]]?.owner ?? '0xpub'), repo: b.repo, cid: 'bafy', ...r, ...(b.file && { file: b.file }) })));
      const latest = [...new Map(rows.map((r) => [r.id, r])).values()].map((r) => { const kept = { ...r }; delete kept.file; return kept; });
      if (app[2] === '/view.json') return ok({ records: latest });
      if (app[2] === '/search') { const q = (u.searchParams.get('q') ?? '').toLowerCase(); return ok(latest.filter((r) => JSON.stringify(r).toLowerCase().includes(q)).map((r) => ({ ...r, score: 1 }))); }
      const file = app[2]?.match(/^\/file\/[^/]+\/[^/]+\/(.+)$/);
      if (file) {
        const hit = [...rows].reverse().find((r) => r.id === decodeURIComponent(file[1]));
        if (!hit?.file) return ok({ error: 'no file' }, 404);
        return new Response(Uint8Array.from(atob(hit.file.base64), (c) => c.charCodeAt(0)), { headers: { 'content-type': hit.file.mime ?? 'application/octet-stream', 'content-disposition': 'attachment' } });
      }
      return ok({ app: app[1] });
    }
    if (u.pathname === '/_pool/routes') {
      const pub = u.searchParams.get('publisher'), repo = u.searchParams.get('repo');
      return ok({ routes: Object.entries(apps).filter(([, a]) => !a.paused && a.config.publishPerDay && (a.config.follow ?? []).some((f) => matches(f, pub, repo)))
        .map(([name, a]) => ({ name, runtime: a.runtime ?? 'pool', url: a.url ?? null, network: a.config.network, publishPerDay: a.config.publishPerDay, owner: a.owner ?? null })) });
    }
    // As westmarch's: the list has no config; GET /_pool/apps/<name> does.
    if (u.pathname === '/_pool/apps') return ok({ apps: Object.keys(apps).filter((n) => !owner || apps[n].owner === owner).map((n) => { const { config: _c, ...rest } = status(n); return rest; }) });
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
