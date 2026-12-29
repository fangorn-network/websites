import assert from 'node:assert/strict';
import { access, challenge, exchange, oauth, resolveAccess, authenticate } from './oauth.js';
import { grants } from './grants.js';
import { mcp } from './mcp.js';

const origin = 'https://fangorn.network', resource = origin + '/mcp';
const kv = new Map(), db = new Map();
const env = {
  GRANTS: { get: k => kv.get(k), put: (k, v) => kv.set(k, v), delete: k => kv.delete(k) },
  OAUTH: { idFromName: id => id, get: id => ({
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
for (const uri of ['https://chatgpt.com.evil.test/callback', redirect_uri + '#x', 'http://localhost.evil.test:123/callback']) {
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
assert.deepEqual(await post('consent', { preview: true, query: new URLSearchParams(params).toString() }), { callback: redirect_uri });
assert.equal(approvals, 0);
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
const store = grants(env.GRANTS);
const internal = await resolveAccess(env, resource, first.access_token);
assert.equal((await store.ofFor(internal, 'site')).user, who.user);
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
console.log('OAuth discovery, consent, PKCE, rotation, revocation and MCP challenge ok');
