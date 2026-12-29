// Public OAuth clients for /mcp. Registration doesn't establish identity. Show the
// callback itself at consent and only accept ChatGPT or a local CLI listener.
import { grants, sha256 } from './grants.js';

const scopes = ['fangorn', 'offline_access'];
const types = ['authorization_code', 'refresh_token'];
const lifetime = 3600;
const day = 86400000;
const random = () => crypto.randomUUID();
const secret = () => random() + random();
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const error = (error) => reply({ error }, 400);
const idPattern = /^[a-f0-9-]{36}$/;
const stub = (env, id) => env.OAUTH.get(env.OAUTH.idFromName(id));
const validScope = s => ['fangorn', 'fangorn offline_access', 'offline_access fangorn'].includes(s);

function allowed(uri) {
  if (typeof uri !== 'string') return false;
  if (/^https:\/\/chatgpt\.com\/connector(?:_platform_oauth_redirect|\/oauth\/[a-zA-Z0-9_-]{1,200})$/.test(uri)) return true;
  return /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):[1-9]\d{0,4}\/callback$/.test(uri) && URL.canParse(uri);
}

export async function challenge(verifier) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export const authenticate = origin => `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="fangorn"`;

export async function oauth(req, env, wallet) {
  const { pathname, origin, searchParams } = new URL(req.url);
  const local = url => env.LOCAL_MOCKS && env.ENVIRONMENT !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1):8787$/.test(url);
  const resource = origin + '/mcp';
  if (['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'].includes(pathname)) {
    return reply({ resource, authorization_servers: [origin], scopes_supported: scopes, bearer_methods_supported: ['header'] });
  }
  if (pathname === '/.well-known/oauth-authorization-server') {
    return reply({ issuer: origin, authorization_endpoint: origin + '/oauth/authorize', token_endpoint: origin + '/oauth/token',
      registration_endpoint: origin + '/oauth/register', response_types_supported: ['code'], grant_types_supported: types,
      token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true, scopes_supported: scopes });
  }
  if (pathname === '/oauth/register' && req.method === 'POST') {
    const body = await req.json().catch(() => null);
    const uris = body?.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 8 || !uris.every(allowed)) return error('invalid_redirect_uri');
    if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== 'none') return error('invalid_client_metadata');
    const client_id = random();
    await stub(env, client_id).save({ uris, origin }, 365 * day);
    return reply({ client_id, redirect_uris: uris, token_endpoint_auth_method: 'none', grant_types: types, response_types: ['code'] }, 201);
  }
  const approve = pathname === '/oauth/consent' && req.method === 'POST';
  if (approve || (pathname === '/oauth/authorize' && req.method === 'GET')) {
    const body = approve ? await req.json().catch(() => null) : null;
    if (approve && typeof body?.query !== 'string') return error('invalid_request');
    const params = approve ? new URLSearchParams(body?.query) : searchParams;
    const { client_id, redirect_uri, response_type, state, code_challenge, code_challenge_method, scope = 'fangorn' } = Object.fromEntries(params);
    if (new Set(params.keys()).size !== params.size || !idPattern.test(client_id)) return error('invalid_request');
    const client = await stub(env, client_id).registration();
    // Vite proxies consent to 127.0.0.1 even when the CLI used localhost.
    const issuer = approve && local(origin) && local(client?.origin) ? client.origin : origin;
    if (client?.origin !== issuer || !client.uris.includes(redirect_uri)) return error('invalid_redirect_uri');
    if (response_type !== 'code' || code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(code_challenge)) return error('invalid_request');
    if (params.has('resource') && params.get('resource') !== issuer + '/mcp') return error('invalid_target');
    if (!validScope(scope)) return error('invalid_scope');
    if (!approve) {
      // Local development serves React from Vite and proxies the consent POST.
      const site = local(origin) ? 'http://localhost:5173' : origin;
      return new Response(null, { status: 302, headers: { location: site + '/#/oauth?' + params, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
    }
    if (body.preview === true) return reply({ callback: redirect_uri });
    const target = new URL(redirect_uri);
    if (state !== undefined) target.searchParams.set('state', state);
    target.searchParams.set('iss', issuer);
    if (body.allow === true) {
      const { who, aud } = await wallet();
      const id = random(), code = id + '.' + secret();
      await stub(env, id).save({ client_id, redirect_uri, code_challenge, scope, resource: issuer + '/mcp', who, aud, code: await sha256(code) }, 5 * 60000);
      target.searchParams.set('code', code);
    } else target.searchParams.set('error', 'access_denied');
    return reply({ redirect: target.href });
  }
  if (pathname === '/oauth/token' && req.method === 'POST') {
    const form = new URLSearchParams(await req.text());
    if (new Set(form.keys()).size !== form.size) return error('invalid_request');
    const p = Object.fromEntries(form);
    if (!types.includes(p.grant_type)) return error('unsupported_grant_type');
    if (form.has('resource') && p.resource !== resource) return error('invalid_target');
    const id = (p.grant_type === 'authorization_code' ? p.code : p.refresh_token)?.split('.')[0];
    if (!idPattern.test(id)) return error('invalid_grant');
    // Only pass the expected fields across the Durable Object RPC boundary.
    const { grant_type, client_id, code, code_verifier, redirect_uri, refresh_token, scope } = p;
    const result = await stub(env, id).exchange(id, resource, { grant_type, client_id, code, code_verifier, redirect_uri, refresh_token, scope });
    return result.error ? error(result.error) : reply(result);
  }
  return error('invalid_request');
}

export async function resolveAccess(env, resource, token) {
  const id = token.split('.')[1];
  return idPattern.test(id) ? stub(env, id).access(resource, token) : null;
}

// Keep the underlying named bearer out of storage. Each random OAuth token
// unlocks its own copy. Replacing both ciphertexts invalidates both old tokens.
const utf8 = new TextEncoder();
async function wrappingKey(token) {
  const key = await crypto.subtle.digest('SHA-256', utf8.encode(token));
  return crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(token, grant) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await wrappingKey(token), utf8.encode(grant));
  return { iv, ciphertext };
}
async function open(token, sealed) {
  if (!sealed) return null;
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.iv }, await wrappingKey(token), sealed.ciphertext).catch(() => null);
  return plain ? new TextDecoder().decode(plain) : null;
}

export function access(s, resource, token) {
  return s?.resource === resource && s.until > Date.now() ? open(token, s.access) : null;
}

// One Durable Object per registration or authorization. Serialize exchanges so
// two concurrent calls cannot redeem the same code or rotate the same refresh token.
export async function exchange(storage, env, id, resource, p) {
  const s = await storage.get('state');
  const invalid = { error: 'invalid_grant' };
  if (!s || s.expires <= Date.now() || s.resource !== resource || s.client_id !== p.client_id) return invalid;
  const store = grants(env.GRANTS);
  let grant, used;
  if (p.grant_type === 'authorization_code') {
    if (!s.code || s.code !== await sha256(p.code) || s.redirect_uri !== p.redirect_uri ||
        !/^[\w.~_-]{43,128}$/.test(p.code_verifier) || await challenge(p.code_verifier) !== s.code_challenge) return invalid;
    const name = s.redirect_uri.startsWith('https:') ? 'ChatGPT' : 'Local CLI';
    s.expires = Date.now() + 30 * day;
    grant = await store.issueGlobal(s.who, 'agent', { aud: s.aud, name: `${name} (OAuth) ${id.slice(0, 8)}`, expires: s.expires });
    s.grantHash = await sha256(grant);
    delete s.code;
    delete s.who;
    delete s.aud;
    await storage.setAlarm(s.expires);
  } else {
    // Only a previously successful refresh can trigger replay revocation.
    // A wrong guess with a known session id must never sign someone out.
    used = 'used:' + await sha256('refresh:' + p.refresh_token);
    if (await storage.get(used)) {
      await storage.deleteAll();
      const parent = await store.ofHash(s.grantHash);
      if (parent) await store.revokeNamed(parent.user, parent.id);
      return invalid;
    }
    grant = await open(p.refresh_token, s.refresh);
    if (!grant || !await store.of(grant)) return invalid;
    if (p.scope !== undefined && p.scope !== s.scope) return { error: 'invalid_scope' };
  }
  const access_token = 'fgn_o.' + id + '.' + secret(), refresh_token = id + '.' + secret();
  s.access = await seal(access_token, grant);
  s.refresh = await seal(refresh_token, grant);
  const expires_in = Math.min(lifetime, Math.floor((s.expires - Date.now()) / 1000));
  s.until = Date.now() + expires_in * 1000;
  await storage.put({ state: s, ...(used && { [used]: true }) });
  return { token_type: 'Bearer', access_token, refresh_token, expires_in, scope: s.scope };
}
