import assert from 'node:assert/strict';
import { access, challenge, exchange, oauth, resolveAccess, authenticate } from './oauth.js';
import { activeNamed, addNamed, grants, grantRef, MAX_NAMED } from './grants.js';
import { mcp } from './mcp.js';

const origin = 'https://fangorn.network', resource = origin + '/mcp';
const kv = new Map(), db = new Map();
const key = crypto.getRandomValues(new Uint8Array(32));
const storage = id => ({ get: () => structuredClone(db.get(id)), put: (_, v) => db.set(id, v) });
const env = {
  GRANTS: { get: k => kv.get(k), put: (k, v) => kv.set(k, v), delete: k => kv.delete(k) },
  OAUTH: { idFromName: id => id, get: id => ({
    registrationKey: () => key,
    named: () => activeNamed(storage(id)),
    addNamed: grant => addNamed(storage(id), env.GRANTS, grant),
    byHash: async hash => (await activeNamed(storage(id))).find(g => g.hash === hash) ?? null,
    removeNamed: async tokenId => {
      const list = await activeNamed(storage(id));
      db.set(id, list.filter(g => g.id !== tokenId));
      return list.length !== db.get(id).length;
    },
    clearNamed: () => db.delete(id),
    save: (data, ttl) => db.set(id, { ...data, expires: Date.now() + ttl }),
    registration: () => db.get(id),
    exchange: (...args) => exchange({
      get: key => structuredClone(db.get(key === 'state' ? id : id + key)),
      put: values => Object.entries(values).forEach(([k, v]) => db.set(k === 'state' ? id : id + k, v)),
      deleteAll: () => db.delete(id), setAlarm() {},
    }, env, ...args),
    access: (r, token) => access(db.get(id), r, token),
  }) },
};
const who = { address: '0xabc', user: 'alice', wallet: 'w' };
let approvals = 0;
const request = (path, data) => oauth(new Request(origin + path, data && {
  method: 'POST', body: data instanceof URLSearchParams ? data : JSON.stringify(data),
}), env, async () => { approvals++; return { who, aud: ['site', 'pool:alice'] }; });
const post = async (path, body) => (await request('/oauth/' + path, body)).json();
const register = uri => post('register', { redirect_uris: [uri], token_endpoint_auth_method: 'none' });
const redirect_uri = 'http://127.0.0.1:31234/callback';
const { client_id } = await register(redirect_uri);
assert.ok(client_id);
assert.ok((await register('https://chatgpt.com/connector_platform_oauth_redirect')).client_id);
assert.ok((await register('https://chatgpt.com/connector/oauth/abc-123')).client_id);
assert.equal(db.size, 0); // No storage per registration.
env.OAUTH_REGISTRATIONS = { limit: () => ({ success: false }) };
assert.equal((await request('/oauth/register', { redirect_uris: [redirect_uri] })).status, 429);
delete env.OAUTH_REGISTRATIONS;
for (const uri of ['https://claude.ai.evil.test/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback?redirect=bad',
  'https://vscode.dev/other', 'cursor://other/oauth/callback', 'http://127.0.0.1:8080/../foo',
  'http://127.0.0.1:8080@evil.test/foo', 'https://chatgpt.com.evil.test/callback', redirect_uri + '#x', 'http://localhost.evil.test:123/callback']) {
  assert.equal((await register(uri)).error, 'invalid_redirect_uri');
}
assert.equal((await (await request('/.well-known/oauth-protected-resource/mcp')).json()).resource, resource);
const code_verifier = 'a'.repeat(64);
const params = { client_id, redirect_uri, state: 'abc & xyz', resource, scope: 'fangorn offline_access',
  response_type: 'code', code_challenge_method: 'S256', code_challenge: await challenge(code_verifier) };
const consent = (allow, more) => post('consent', { allow, query: new URLSearchParams({ ...params, ...more }).toString() });
const page = await request('/oauth/authorize?' + new URLSearchParams(params));
assert.equal(page.headers.get('location'), origin + '/#/oauth?' + new URLSearchParams(params));
assert.equal(new URL((await consent(false)).redirect).searchParams.get('error'), 'access_denied');
for (const bad of [{ resource: origin }, { redirect_uri: redirect_uri.replace('31234', '123') }, { code_challenge_method: 'plain' }, { scope: 'admin' }]) {
  assert.ok((await consent(true, bad)).error);
}
assert.equal(approvals, 0);
assert.deepEqual(await post('consent', { preview: true, query: new URLSearchParams(params).toString() }), { callback: redirect_uri });
assert.equal(approvals, 1);
const response = new URL((await consent(true)).redirect).searchParams;
assert.equal(response.get('state'), params.state);
assert.equal(response.get('iss'), origin);
const code = response.get('code');
const token = p => post('token', new URLSearchParams(p));
const body = { grant_type: 'authorization_code', code, redirect_uri, client_id, code_verifier, resource };
for (const bad of [{ resource: origin }, { client_id: 'other' }, { code_verifier: 'b'.repeat(64) }, { redirect_uri: origin }]) {
  assert.ok((await token({ ...body, ...bad })).error);
}
const expired = new URL((await consent(true)).redirect).searchParams.get('code');
db.get(expired.split('.')[0]).expires = Date.now() - 1000;
assert.equal((await token({ ...body, code: expired })).error, 'invalid_grant');
const first = await token(body);
assert.ok(first.access_token);
assert.equal((await token(body)).error, 'invalid_grant');
assert.equal(await resolveAccess(env, origin, first.access_token), null);
const store = grants(env.GRANTS, env.OAUTH);
const internal = await resolveAccess(env, resource, first.access_token);
assert.equal((await store.ofFor(internal, 'site')).user, who.user);
assert.equal((await store.ofHash(await grantRef(internal))).user, who.user);
const stale = grants({ get: () => null }, env.OAUTH);
assert.equal((await stale.of(internal)).user, who.user);
assert.equal(await store.of(first.access_token), null);
const refresh = { grant_type: 'refresh_token', client_id, refresh_token: first.refresh_token };
db.get(code.split('.')[0]).until = Date.now() - 1000;
assert.equal(await resolveAccess(env, resource, first.access_token), null);
assert.equal((await token({ ...refresh, client_id: 'wrong' })).error, 'invalid_grant');
const second = await token(refresh);
assert.ok(second.access_token);
assert.equal((await token({ ...refresh, refresh_token: first.refresh_token + 'x' })).error, 'invalid_grant');
assert.ok(!JSON.stringify([...db]).includes(internal));
assert.equal(await resolveAccess(env, resource, first.access_token), null);
assert.equal(await resolveAccess(env, resource, second.access_token), internal);
assert.equal((await token(refresh)).error, 'invalid_grant');
assert.equal(await resolveAccess(env, resource, second.access_token), null);
assert.equal(await store.of(internal), null);
assert.equal((await token({ ...refresh, refresh_token: second.refresh_token })).error, 'invalid_grant');

const nextCode = new URL((await consent(true)).redirect).searchParams.get('code');
const third = await token({ ...body, code: nextCode });
const nextGrant = await resolveAccess(env, resource, third.access_token);
const [named] = await store.listGlobal(who.user);
await store.revokeNamed(who.user, named.id);
assert.equal(await store.of(nextGrant), null);
assert.equal((await token({ ...refresh, refresh_token: third.refresh_token })).error, 'invalid_grant');
const res = await mcp(new Request(resource, { method: 'POST', body: JSON.stringify({ method: 'tools/call', params: { name: 'whoami' } }) }),
  { json: Response.json, challenge: authenticate(origin) });
assert.deepEqual((await res.json()).result._meta['mcp/www_authenticate'], [authenticate(origin)]);
// Client IDs bind even two individually allowed callbacks.
assert.ok((await consent(true, { redirect_uri: 'https://vscode.dev/redirect' })).error);
assert.ok((await consent(true, { client_id: client_id + 'X' })).error);
for (const [uri, label] of [
  ['https://claude.ai/api/mcp/auth_callback', 'Claude'],
  ['https://claude.com/api/mcp/auth_callback', 'Claude'],
  ['https://vscode.dev/redirect', 'VS Code'],
  ['cursor://anysphere.cursor-mcp/oauth/callback', 'Cursor'],
  ['http://127.0.0.1:33418/', 'Local CLI'],
  ['http://localhost:5000/oauth/complete', 'Local CLI'],
  ['http://[::1]:8111/other', 'Local CLI'],
]) {
  const client = await register(uri);
  const identifiers = { client_id: client.client_id, redirect_uri: uri };
  const redirect = new URL((await consent(true, identifiers)).redirect);
  assert.equal(redirect.href.split('?')[0], uri);
  const auth = await token({ ...body, ...identifiers, code: redirect.searchParams.get('code') });
  const g = await store.of(await resolveAccess(env, resource, auth.access_token));
  assert.ok(g.name.startsWith(label + ' (OAuth) '));
  await store.revokeNamed(who.user, g.id);
}

// Both KV-era tokens and new grants count. Another login can win the last slot.
const old = await grants(env.GRANTS).issueGlobal(who, 'data', { name: 'old' });
for (let i = 1; i < MAX_NAMED - 1; i++) await store.issueGlobal(who, 'data', { name: 'test ' + i });
const lastCode = new URL((await consent(true)).redirect).searchParams.get('code');
await store.issueGlobal(who, 'data', { name: 'last' });
assert.match((await consent(true)).error, /20 tokens/);
assert.match((await post('consent', { preview: true, query: new URLSearchParams(params).toString() })).error, /Revoke/);
assert.equal((await token({ ...body, code: lastCode })).error, 'invalid_grant');
assert.equal((await store.listGlobal(who.user)).length, MAX_NAMED);
assert.ok(await store.of(old));
await store.revokeGlobal(who.user);
assert.equal(await store.of(old), null);
assert.deepEqual(await store.listGlobal(who.user), []);
console.log('OAuth discovery, consent, PKCE, rotation, revocation and MCP challenge ok');
