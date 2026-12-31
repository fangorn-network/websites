// Public OAuth clients for /mcp. Registration doesn't establish identity.
import { callbackClient } from '../oauthClients.js';
import { grants, grantRef, MAX_NAMED, sha256 } from './grants.js';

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

// One signing key per deployment. The public client ID carries the registered
// callbacks and issuer, so registration doesn't allocate storage per request or
// expire while cached by a client. Legacy UUID registrations still work.
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const decode = value => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
async function registrationKey(env) {
  const bytes = await stub(env, 'registration-key').registrationKey();
  return crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function register(env, origin, uris) {
  const data = utf8.encode(JSON.stringify({ origin, uris, id: random() }));
  const signature = await crypto.subtle.sign('HMAC', await registrationKey(env), data);
  return base64url(data) + '.' + base64url(new Uint8Array(signature));
}
async function registration(env, id) {
  if (idPattern.test(id)) return stub(env, id).registration();
  if (!id || id.length > 6500 || !/^[\w-]+\.[\w-]{43}$/.test(id)) return null;
  const [payload, mac] = id.split('.');
  let bytes, signature;
  try { bytes = decode(payload); signature = decode(mac); } catch { return null; }
  if (!await crypto.subtle.verify('HMAC', await registrationKey(env), signature, bytes)) return null;
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function challenge(verifier) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(hash));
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
    if (env.OAUTH_REGISTRATIONS) {
      const key = req.headers.get('CF-Connecting-IP') || 'local';
      if (!(await env.OAUTH_REGISTRATIONS.limit({ key })).success) return reply({ error: 'temporarily_unavailable' }, 429);
    }
    const body = await req.json().catch(() => null);
    const uris = body?.redirect_uris;
    // Callbacks are public metadata. Log refusals so a new client can be identified.
    const refuse = reason => {
      console.warn('oauth registration refused', JSON.stringify({ reason, redirect_uris: uris, auth: body?.token_endpoint_auth_method }).slice(0, 2000));
      return error(reason);
    };
    if (!Array.isArray(uris) || !uris.length || uris.length > 8 || !uris.every(callbackClient)) return refuse('invalid_redirect_uri');
    if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== 'none') return refuse('invalid_client_metadata');
    const client_id = await register(env, origin, uris);
    return reply({ client_id, redirect_uris: uris, token_endpoint_auth_method: 'none', grant_types: types, response_types: ['code'] }, 201);
  }
  const approve = pathname === '/oauth/consent' && req.method === 'POST';
  if (approve || (pathname === '/oauth/authorize' && req.method === 'GET')) {
    const body = approve ? await req.json().catch(() => null) : null;
    if (approve && typeof body?.query !== 'string') return error('invalid_request');
    const params = approve ? new URLSearchParams(body?.query) : searchParams;
    const { client_id, redirect_uri, response_type, state, code_challenge, code_challenge_method, scope = 'fangorn' } = Object.fromEntries(params);
    if (new Set(params.keys()).size !== params.size || !callbackClient(redirect_uri)) return error('invalid_request');
    const client = await registration(env, client_id);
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
    let identity;
    if (body.preview === true || body.allow === true) {
      identity = await wallet();
      const store = grants(env.GRANTS, env.OAUTH);
      if ((await store.named(identity.who.user)).length >= MAX_NAMED) {
        return reply({ error: `You have ${MAX_NAMED} tokens. Revoke one in Account → Tokens, then try again.` }, 409);
      }
    }
    if (body.preview === true) return reply({ callback: redirect_uri });
    const target = new URL(redirect_uri);
    if (state !== undefined) target.searchParams.set('state', state);
    target.searchParams.set('iss', issuer);
    if (body.allow === true) {
      const { who, aud } = identity;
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
    return reply(result, result.error ? 400 : 200);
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

// One Durable Object per authorization. Serialize exchanges so
// two concurrent calls cannot redeem the same code or rotate the same refresh token.
export async function exchange(storage, env, id, resource, p) {
  const s = await storage.get('state');
  const invalid = { error: 'invalid_grant' };
  if (!s || s.expires <= Date.now() || s.resource !== resource || s.client_id !== p.client_id) return invalid;
  const store = grants(env.GRANTS, env.OAUTH);
  let grant, used;
  if (p.grant_type === 'authorization_code') {
    if (!s.code || s.code !== await sha256(p.code) || s.redirect_uri !== p.redirect_uri ||
        !/^[\w.~_-]{43,128}$/.test(p.code_verifier) || await challenge(p.code_verifier) !== s.code_challenge) return invalid;
    const name = callbackClient(s.redirect_uri);
    s.expires = Date.now() + 30 * day;
    try {
      grant = await store.issueGlobal(s.who, 'agent', { aud: s.aud, name: `${name} (OAuth) ${id.slice(0, 8)}`, expires: s.expires });
    } catch (e) {
      // A competing approval may have taken the last slot since consent.
      if (e.status !== 409) throw e;
      await storage.deleteAll();
      return { error: 'invalid_grant', error_description: 'Token limit reached. Revoke a token and sign in again.' };
    }
    s.grantHash = await grantRef(grant);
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
