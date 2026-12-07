// Run: node worker/mine.test.mjs
// The account page reading its own `me` (worker/mine.js), and the session tokens it reads with (worker/grants.js).
import assert from 'node:assert';
import { mine, appPathOf, personalCall } from './mine.js';
import { grants, grantView, SESSION_TTL, SITE_AUD } from './grants.js';
import { personalName } from './gateway.js';
import { poolOf } from './pool.js';
import { kv, fakePool } from './testing.mjs';

const ME = '0xAbC0000000000000000000000000000000000001', who = { address: ME, wallet: 'w1', user: 'u1' };
const AUD = `pool:${personalName(ME)}`;

// ── session tokens ──────────────────────────────────────────────────────────
{
  const store = grants(kv());
  const t = await store.issueSession(who, AUD);
  assert.match(t, /^fgn_s_[0-9a-f]{48}$/);
  const g = await store.of(t);
  assert.equal(g.kind, 'global');
  assert.deepEqual(g.scopes, ['me'], 'reads me, nothing else');
  assert.deepEqual(g.aud, [AUD]);
  // It answers its own app's /api/grant as westmarch's private gate needs, and nobody else's.
  const mine = grantView(g, AUD);
  assert.equal(mine.status, 200);
  assert.equal(mine.body.kind, 'global');
  assert.deepEqual(mine.body.scopes, ['me']);
  assert.equal(grantView(g, 'pool:someone-else').status, 401);
  assert.equal(grantView(g, null).status, 401, 'an app that does not say who it is gets nothing');
  // Not good for fangorn.network's own routes (callerOf asks for SITE_AUD).
  assert.equal(await store.ofFor(t, SITE_AUD), null);
  // Not listed with their tokens.
  assert.deepEqual(await store.listGlobal('u1'), []);
  // Only a pooled app is an audience.
  await assert.rejects(store.issueSession(who, SITE_AUD), /aud/);
  await assert.rejects(store.issueSession(who, 'pool:'), /aud/);
  await assert.rejects(store.issueSession(who, [AUD]), /aud/);
}
{
  // Expired: gone, even while KV still has it.
  const backing = kv(), store = grants(backing);
  const t = await store.issueSession(who, AUD, 1);
  const [key] = [...backing.m.keys()];
  const g = JSON.parse(backing.m.get(key));
  backing.m.set(key, JSON.stringify({ ...g, exp: Date.now() - 1 }));
  assert.equal(await store.of(t), null);
}
{
  // KV is asked to drop it too.
  const puts = [], store = grants({ ...kv(), put: async (k, v, o) => { puts.push(o); } });
  await store.issueSession(who, AUD);
  assert.deepEqual(puts, [{ expirationTtl: SESSION_TTL }]);
}

// ── paths ───────────────────────────────────────────────────────────────────
assert.equal(appPathOf('/api/me/records', '', ME), '/view.json');
assert.equal(appPathOf('/api/me/search', '?q=receipt%20may&k=5', ME), '/search?q=receipt+may&k=5');
assert.equal(appPathOf('/api/me/search', '?q=x', ME), '/search?q=x&k=10');
assert.throws(() => appPathOf('/api/me/search', '?q=%20', ME), (e) => e.status === 400);
for (const k of ['0', '51', '2.5', 'x']) assert.throws(() => appPathOf('/api/me/search', `?q=x&k=${k}`, ME), (e) => e.status === 400, k);
assert.equal(appPathOf('/api/me/file/a1b2', '', ME), `/file/${ME.toLowerCase()}/me/a1b2`);
assert.equal(appPathOf('/api/me/file/a1b2', '?inline=1', ME), `/file/${ME.toLowerCase()}/me/a1b2?inline=1`);
assert.equal(appPathOf('/api/me/file/a1b2', '?inline=yes', ME), `/file/${ME.toLowerCase()}/me/a1b2`);
// another private repo of theirs, by name; nothing that could leave their own repos
assert.equal(appPathOf('/api/me/file/a1b2', '?repo=recipes&inline=1', ME), `/file/${ME.toLowerCase()}/recipes/a1b2?inline=1`);
for (const repo of ['..', 'a%2Fb', 'A']) assert.throws(() => appPathOf('/api/me/file/a1b2', `?repo=${repo}`, ME), (e) => e.status === 400, repo);
// An id is one path segment, escaped again: it can't climb out of me, even once the URL is normalized.
const climb = appPathOf('/api/me/file/..%2F..%2Fx', '', ME);
assert.equal(climb, `/file/${ME.toLowerCase()}/me/..%2F..%2Fx`);
assert.equal(new URL(`https://pool/apps/u${climb}`).pathname, `/apps/u/file/${ME.toLowerCase()}/me/..%2F..%2Fx`);
assert.equal(appPathOf('/api/me/file/a/b', '', ME), `/file/${ME.toLowerCase()}/me/a%2Fb`);
for (const dots of ['.', '..', '%2E%2E', '%2e']) assert.throws(() => appPathOf(`/api/me/file/${dots}`, '', ME), (e) => e.status === 400, dots);
assert.equal(appPathOf('/api/me/file/a%20b', '', ME), `/file/${ME.toLowerCase()}/me/a%20b`);
assert.throws(() => appPathOf('/api/me/file/', '', ME), (e) => e.status === 400);
assert.throws(() => appPathOf('/api/me/file/%E0%A4%A', '', ME), (e) => e.status === 400);
assert.equal(appPathOf('/api/me', '', ME), null);
assert.equal(appPathOf('/api/me/app', '', ME), null);

// ── reads ───────────────────────────────────────────────────────────────────
{
  const store = grants(kv());
  const seen = [];
  let refuse = 0;
  const fp = fakePool();
  const pool = poolOf({ fetcher: async (url, init) => {
    seen.push({ url, auth: init?.headers?.authorization });
    if (refuse > 0) { refuse--; return new Response('{}', { status: 401 }); }
    return new Response(JSON.stringify({ ok: url }), { status: 200, headers: { 'content-type': 'application/json' } });
  }, token: 'admin' });
  let t = 1_000_000;
  const read = mine({ pool, grants: store, now: () => t });

  assert.equal(await read(who, '/api/me', ''), null, 'not a read');
  const res = await read(who, '/api/me/records', '');
  assert.equal(res.status, 200);
  assert.match(seen[0].url, new RegExp(`/apps/${personalName(ME)}/view\\.json$`));
  const first = seen[0].auth.slice('Bearer '.length);
  assert.match(first, /^fgn_s_/, 'the app gets a session token');
  assert.notEqual(first, 'admin', 'never the pool admin token');
  const g = await store.of(first);
  assert.deepEqual([g.address, g.aud], [ME, [AUD]]);

  // Reused while fresh.
  await read(who, '/api/me/search', '?q=x');
  assert.equal(seen[1].auth, seen[0].auth);
  // A new one near expiry.
  t += (SESSION_TTL - 30) * 1000;
  await read(who, '/api/me/records', '');
  assert.notEqual(seen[2].auth, seen[0].auth);
  // A 401 (dropped, revoked): a new token, one retry.
  refuse = 1;
  const again = await read(who, '/api/me/records', '');
  assert.equal(again.status, 200);
  assert.notEqual(seen[4].auth, seen[3].auth);
  // Still 401 after the retry: passed on, no loop.
  refuse = 5;
  assert.equal((await read(who, '/api/me/records', '')).status, 401);
  assert.equal(seen.length, 7);

  // Someone else's reads go to their own app with their own token.
  const OTHER = { address: '0x00000000000000000000000000000000000000b2', wallet: 'w2', user: 'u2' };
  refuse = 0;
  await read(OTHER, '/api/me/file/x', '');
  const last = seen.at(-1);
  assert.match(last.url, new RegExp(`/apps/${personalName(OTHER.address)}/file/${OTHER.address}/me/x$`));
  assert.equal((await store.of(last.auth.slice(7))).address, OTHER.address);
}
{
  // Against the mock pool: what was published into `me` comes back, and its file.
  const fp = fakePool({ apps: { [personalName(ME)]: { owner: ME.toLowerCase(), config: { follow: [`${ME.toLowerCase()}/me`], private: true } } } });
  const pool = poolOf({ fetcher: fp.fetcher, token: 'admin' });
  await pool.app(personalName(ME), '/publish', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ repo: 'me', record: { id: 'k1', type: 'file', payload: { title: 'cat.png', mime: 'image/png' } }, file: { base64: btoa('PNG!'), mime: 'image/png' } }) });
  const read = mine({ pool, grants: grants(kv()) });
  const { records } = await (await read(who, '/api/me/records', '')).json();
  assert.deepEqual(records.map((r) => [r.id, r.payload.title]), [['k1', 'cat.png']]);
  assert.equal((await (await read(who, '/api/me/search', '?q=cat')).json()).length, 1);
  const file = await read(who, '/api/me/file/k1', '');
  assert.equal(file.headers.get('content-type'), 'image/png');
  assert.equal(await file.text(), 'PNG!');
}

// ── MCP my_search / my_get ──────────────────────────────────────────────────
// get is pinned to the caller's own address: `me`, or another private repo of theirs by name
assert.deepEqual(personalCall(ME, 'get', { id: 'k1', publisher: '0xother' }).params, { name: 'get', arguments: { publisher: ME.toLowerCase(), repo: 'me', id: 'k1' } });
assert.deepEqual(personalCall(ME, 'get', { id: 'k1', publisher: '0xother', repo: 'recipes' }).params.arguments, { publisher: ME.toLowerCase(), repo: 'recipes', id: 'k1' });
for (const repo of ['x', '../me', '0xother/me', 7]) assert.throws(() => personalCall(ME, 'get', { id: 'k1', repo }), (e) => e.status === 400, String(repo));
assert.deepEqual(personalCall(ME, 'search', { query: 'q', k: 2 }).params, { name: 'search', arguments: { query: 'q', k: 2 } });
assert.throws(() => personalCall(ME, 'publish', {}), (e) => e.status === 400);

console.log('mine ok');
