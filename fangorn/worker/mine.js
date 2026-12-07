// The account page's view of its owner's private repos (`me`, and any others they made: worker/gateway.js), opened. They live sealed in their private personal app in the pool
// (westmarch: CONFIG.private), which serves only its owner's own token made for it. The signed-in page has a Privy
// session, not such a token, so this Worker reads the app for them with a session token (worker/grants.js issueSession):
// scope me, audience that app alone, a few minutes long, never sent to the browser.
//
//   GET /api/me/records                 → { records: [Row] }   every record in their private repos, payloads opened; each Row names its repo  (the app's /view.json)
//   GET /api/me/search?q=&k=            → [Hit]                by meaning                              (its /search)
//   GET /api/me/file/<id>[?repo=][&inline=1]  → the file's bytes, decrypted; repo: which private repo (default `me`)  (its /file/<address>/<repo>/<id>)
//
// Responses pass through as the app sends them (its file headers: attachment, nosniff, sandbox CSP), with CORS added by
// the caller. One session token per person per isolate, reused until shortly before it expires; a 401 from the app
// (revoked, or KV dropped it) mints a new one and tries once more.

import { SESSION_TTL } from './grants.js';
import { personalName, PERSONAL_REPO } from './gateway.js';

/** Reuse a session token until this many seconds before it expires. */
const MARGIN = 60;
const MAX_CACHED = 1000;
const MAX_K = 50;

const fail = (status, message) => Object.assign(new Error(message), { status });
const REPO = /^[a-z0-9][a-z0-9._-]{1,62}$/;

/** A path under /api/me/ and its query → the personal app's path for it, or null when it isn't one of these. */
export function appPathOf(path, search, address) {
  const q = new URLSearchParams(search);
  if (path === '/api/me/records') return '/view.json';
  if (path === '/api/me/search') {
    const text = (q.get('q') ?? '').trim();
    if (!text) throw fail(400, 'q: what to search for');
    const k = q.get('k') == null ? 10 : Number(q.get('k'));
    if (!Number.isInteger(k) || k < 1 || k > MAX_K) throw fail(400, `k: 1 to ${MAX_K}`);
    return `/search?${new URLSearchParams({ q: text, k: String(k) })}`;
  }
  if (path.startsWith('/api/me/file/')) {
    let id;
    try { id = decodeURIComponent(path.slice('/api/me/file/'.length)); } catch { throw fail(400, "the id isn't valid percent-encoding"); }
    if (!id) throw fail(400, '/api/me/file/<id>');
    // One segment, slashes and all escaped, so the path can't be normalized out of `me`; `.` and `..` alone would be.
    if (id === '.' || id === '..') throw fail(400, 'not a record id');
    const inline = q.get('inline') === '1' ? '?inline=1' : '';
    // Their own repos only (the address is theirs), and only ones the app follows (it refuses the rest).
    const repo = q.get('repo') || PERSONAL_REPO;
    if (!REPO.test(repo)) throw fail(400, 'repo: one of your private repos');
    return `/file/${address.toLowerCase()}/${encodeURIComponent(repo)}/${encodeURIComponent(id)}${inline}`;
  }
  return null;
}

/**
 * `pool`: worker/pool.js's client (its app(name, path, init)). `grants`: worker/grants.js's store. `now`: for tests.
 * → read(who, path, search) → Response | null (null: not a /api/me/* read). `who`: { address, wallet, user }.
 */
export function mine({ pool, grants, now = () => Date.now() }) {
  const held = new Map(); // address → { token, until }
  async function tokenFor(who, fresh) {
    const key = who.address.toLowerCase(), hit = held.get(key);
    if (!fresh && hit && hit.until > now()) return hit.token;
    const token = await grants.issueSession(who, `pool:${personalName(who.address)}`);
    if (held.size >= MAX_CACHED) held.clear();
    held.set(key, { token, until: now() + (SESSION_TTL - MARGIN) * 1000 });
    return token;
  }
  return async function read(who, path, search = '') {
    const appPath = appPathOf(path, search, who.address);
    if (!appPath) return null;
    const name = personalName(who.address);
    const ask = async (fresh) => pool.app(name, appPath, { headers: { authorization: `Bearer ${await tokenFor(who, fresh)}` } });
    let res = await ask(false);
    if (res.status === 401) res = await ask(true);
    return res;
  };
}

/**
 * The JSON-RPC call to a personal app's own MCP for the site's my_search / my_get (worker/mcp.js): search as asked, get
 * pinned to `address`'s own repos (`me`, or `args.repo`: another private repo of theirs), so a token can only ever read
 * its owner's own repos this way.
 */
export function personalCall(address, tool, args) {
  if (tool !== 'search' && tool !== 'get') throw fail(400, `no tool ${tool}`);
  if (tool === 'get' && args.repo != null && (typeof args.repo !== 'string' || !REPO.test(args.repo))) throw fail(400, 'repo: one of your private repos');
  const params = tool === 'get' ? { publisher: address.toLowerCase(), repo: args.repo ?? PERSONAL_REPO, id: args.id } : args;
  return { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: params } };
}
