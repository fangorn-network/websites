// Grants: a person lets one app publish to some of their repos, signed by their wallet.
//
// Fangorn is the only party with a signer on people's embedded wallets (one Privy key quorum, limited by policy to
// Fangorn Data updates). An app never gets that: it gets a grant token, scoped to the person's address and the repos
// they approved, and asks /api/sign to sign an Update with it. This module is the bookkeeping and the checks;
// worker/index.js wires it to Privy and HTTP.
//
// A grant is per app (an app is an origin: an indexer/Worker), not per repo. Its repos are names or prefixes
// ending in * (for example `lb-*`: every repo of theirs whose name starts with `lb-`), so an app that makes repos as it goes
// needs no new grant for each. The person approves the list and a daily signature cap, both chosen by the app.
//
// KV:  grant:<sha256(token)>  → { address, wallet, user, app, repos, perDay, day, count }
//      user:<user>:<app>      → sha256(token): one live grant per person per app, so a new one revokes the old
//
// Two more kinds, besides those per-app grants (no `kind`):
//   global   fgn_g_…  a person's Fangorn token, for fangorn.network's own endpoints only (/api/publish, /mcp, /api/me,
//                     /api/apps) and their private personal app. It signs nothing itself: /api/sign refuses it, and
//                     /api/grant tells only whose it is and its scopes (repos: []), so a token handed to an app can't
//                     publish anywhere. One live token per preset (a new one replaces it):
//                       agent  ("Full agent")  scopes me, publish, apps        user:<user>:global → its hash
//                       data   ("Your data")   scope me                        user:<user>:global:data → its hash
//                     Scopes: me (read and publish their `me` repo, through their private personal app), publish (into
//                     any of their repos, through the apps that follow them), apps (make, change and remove apps, and
//                     pay for them). A token from before scopes has none recorded: it's a full agent.
//                     Named tokens: several per person, one per agent, each made with a name and revoked on its own
//                       account Durable Object + legacy KV user:<user>:tokens (at most MAX_NAMED combined)
//                     Audience (docs/SECURITY_AUDIT.md H1 in westmarch): `aud`, where the token is good. The presets' tokens
//                     are for `site` (fangorn.network's own endpoints) and `pool:<their personal app>`. The site's routes take
//                     a token only for `site`; /api/grant?aud=… answers only for a token whose aud has it. A token made before
//                     audiences has none recorded: good anywhere, until it's replaced.
//   session  fgn_s_…  held by fangorn.network itself, never shown: it reads a person's private personal app for their
//                     signed-in account page (worker/mine.js). Scope me, audience that app alone (so the site's own routes
//                     refuse it), gone after SESSION_TTL; not listed, so not revoked on its own. It answers /api/grant as a
//                     global token, which is all westmarch's private gate asks.
//   derived  fgn_d_…  minted by /api/publish for one forward: one app, the repos in that call, that many signatures,
//                     and gone after `exp` (KV drops it too). It looks like a per-app grant to the app it's sent to, so
//                     westmarch needs no change to take publishes through fangorn.network.

import { UPDATE_TYPES, dataDomain } from '@fangorn-network/sdk/lib/contracts/data-registry/index.js';

export const PER_DAY = 100; // signatures per grant per UTC day, unless the app asks for another cap
export const MAX_PER_DAY = 10_000;
export const MAX_BATCH = 50; // updates one /api/sign call may sign
export const DERIVED_TTL = 300;
export const SESSION_TTL = 300; // seconds a session token lives // seconds a derived grant lives (KV's expirationTtl is at least 60)
// A repo name, or a prefix ending in * (at least one character before it: no grant covers every repo).
const REPO = /^[a-z0-9][a-z0-9._-]{0,62}\*?$/i;

const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));

/** An app as a grant names it: its origin. Throws on anything that isn't an http(s) URL. */
export function appOf(url) {
  const u = new URL(String(url ?? ''));
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('app must be an http(s) URL');
  return u.origin;
}

/** The repos a grant may name: 1 to 10 repo names or prefixes ending in * (e.g. `lb-*`). */
export function reposOf(list) {
  const repos = [...new Set((Array.isArray(list) ? list : String(list ?? '').split(',')).map((r) => String(r).trim()).filter(Boolean))];
  if (!repos.length || repos.length > 10 || !repos.every((r) => REPO.test(r))) throw new Error('repos: 1 to 10 repo names, or prefixes ending in * (e.g. lb-*)');
  return repos;
}

/** Does a grant's repo list cover `repo`? */
export const covers = (repos, repo) => typeof repo === 'string' && REPO.test(repo) && !repo.endsWith('*')
  && repos.some((r) => r.endsWith('*') ? repo.startsWith(r.slice(0, -1)) : r === repo);

/** The daily cap an app asks for: a whole number from 1 to MAX_PER_DAY; PER_DAY when it doesn't ask. */
export function perDayOf(n) {
  if (n == null || n === '') return PER_DAY;
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1 || v > MAX_PER_DAY) throw new Error(`perDay: a whole number from 1 to ${MAX_PER_DAY}`);
  return v;
}

const kindOf = (g) => g?.kind ?? 'app';

export const SCOPES = ['me', 'publish', 'apps'];
/** fangorn.network's own endpoints, as an audience. */
export const SITE_AUD = 'site';
/** Named tokens a person may hold at once. */
export const MAX_NAMED = 20;
const NAME_MAX = 60;
/** Is this grant good for `aud`? One with no audience recorded (made before audiences, or not a global token) is. */
export const forAudience = (g, aud) => !Array.isArray(g?.aud) || g.aud.includes(aud);
/**
 * GET /api/grant's answer for grant `g` (or null), asked with audience `aud` (or null) → { status, body }.
 * A Fangorn token says whose it is and its scopes, and covers no repo: an app handed one can't publish with it. A private
 * app asks with ?aud=<itself> (westmarch src/indexer/private.js): a token with an audience answers only for one in it, and
 * only when asked with one, so an app that doesn't say who it is gets nothing from it. An app's grant answers as before.
 */
export function grantView(g, aud, { owned = false } = {}) {
  if (!g) return { status: 401, body: { error: 'no such grant: connect again' } };
  if (kindOf(g) === 'global') {
    // owned: `aud` is an app in the pool that the token's holder owns (worker/index.js asks the pool), so their token is for it too.
    const ok = !Array.isArray(g.aud) || (aud && (forAudience(g, aud) || owned));
    if (!ok) return { status: 401, body: { error: 'this token is not for this app' } };
    const audience = g.aud && (owned && !g.aud.includes(aud) ? [...g.aud, aud] : g.aud);
    return { status: 200, body: { address: g.address, kind: 'global', scopes: scopesOf(g), ...(audience && { aud: audience }), app: null, repos: [], perDay: 0 } };
  }
  return { status: 200, body: { address: g.address, app: g.app, repos: g.repos, perDay: g.perDay ?? PER_DAY } };
}

/** A token's name as given, trimmed, or throws: 1 to NAME_MAX printable characters. */
export function tokenName(name) {
  const n = typeof name === 'string' ? name.trim() : '';
  const control = [...n].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);
  if (!n || n.length > NAME_MAX || control) throw Object.assign(new Error(`name: 1 to ${NAME_MAX} characters, no control characters`), { status: 400 });
  return n;
}
const audOf = (aud) => {
  if (aud === undefined) return undefined;
  if (!Array.isArray(aud) || !aud.length || !aud.every((a) => typeof a === 'string' && a)) throw new Error('aud: a non-empty list of audiences');
  return [...new Set(aud)];
};
/** The presets a person picks from: name → scopes. */
export const PRESETS = { agent: SCOPES, data: ['me'] };
const namedIndex = (user) => `user:${user}:tokens`;
const indexOf = (user, preset) => (preset === 'agent' ? `user:${user}:global` : `user:${user}:global:${preset}`);
/** A global grant's scopes (all, for one made before scopes, or a signed-in session); none for any other kind. */
export const scopesOf = (g) => (kindOf(g) === 'global' ? g.scopes ?? SCOPES : []);
/** Does this grant have `scope`? */
export const allows = (g, scope) => scopesOf(g).includes(scope);

// New named grants live together per user. The opaque routing prefix also
// travels with the hash on bulk tickets so no validation path depends on KV
// propagation. Existing KV tokens keep their original list and expiry checks.
export async function grantRef(token) {
  const bucket = /^fgn_g_([a-f0-9]{64})_[a-f0-9]{48}$/.exec(token)?.[1];
  return (bucket ? bucket + ':' : '') + await sha256(token);
}

export async function activeNamed(storage) {
  return ((await storage.get('named')) ?? []).filter(g => !g.exp || g.exp > Date.now());
}

// Called inside the account object's concurrency guard. Old KV entries count
// toward the limit but no new entries are appended to that legacy list.
export async function addNamed(storage, kv, grant) {
  const entries = await activeNamed(storage);
  const legacy = await grants(kv).named(grant.user);
  if (legacy.length + entries.length >= MAX_NAMED) return false;
  await storage.put('named', [...entries, grant]);
  return true;
}

export function grants(kv, accounts) {
  const account = bucket => accounts.get(accounts.idFromName('named:' + bucket));
  const full = () => Object.assign(new Error(`${MAX_NAMED} tokens at most: revoke one first`), { status: 409 });
  return {
    /**
     * A person's Fangorn token (global) with a preset's scopes, good for `aud` (a list; none: anywhere, as before audiences).
     * With `name`, one more named token (MAX_NAMED at most), revoked on its own with revokeNamed. Without, the preset's one
     * token: the previous one of that preset stops working.
     */
    async issueGlobal({ address, wallet, user }, preset = 'agent', { aud, name, expires } = {}) {
      const scopes = PRESETS[preset];
      if (!scopes) throw Object.assign(new Error(`preset: one of ${Object.keys(PRESETS).join(', ')}`), { status: 400 });
      const audience = audOf(aud), label = name === undefined ? undefined : tokenName(name);
      const bucket = accounts && label !== undefined ? await sha256(user) : null;
      const token = 'fgn_g_' + (bucket ? bucket + '_' : '') + hex(crypto.getRandomValues(new Uint8Array(24)));
      const hash = await grantRef(token), created = new Date().toISOString();
      const grant = { kind: 'global', address, wallet, user, preset, scopes, ...(audience && { aud: audience }), created };
      if (label !== undefined) {
        const id = hex(crypto.getRandomValues(new Uint8Array(8)));
        if (bucket) {
          if (!await account(bucket).addNamed({ ...grant, hash, id, name: label, exp: expires })) throw full();
          return token;
        }
        const list = await this.named(user);
        if (list.length >= MAX_NAMED) throw full();
        await kv.put(`grant:${hash}`, JSON.stringify({ ...grant, id, name: label, exp: expires }), expires ? { expiration: Math.ceil(expires / 1000) } : {});
        await kv.put(namedIndex(user), JSON.stringify([...list, { id, name: label, preset, hash, created, expires }]));
        return token;
      }
      const index = indexOf(user, preset), old = await kv.get(index);
      if (old) await kv.delete(`grant:${old}`);
      await kv.put(`grant:${hash}`, JSON.stringify(grant));
      await kv.put(index, hash);
      return token;
    },
    /** Their named tokens, as stored: [{ id, name, preset, hash, created, expires }]. */
    async named(user) {
      const legacy = await this.legacyNamed(user);
      return accounts ? [...legacy, ...await account(await sha256(user)).named()] : legacy;
    },
    async legacyNamed(user) {
      const raw = await kv.get(namedIndex(user));
      try { return raw ? JSON.parse(raw).filter(t => !t.expires || t.expires > Date.now()) : []; } catch { return []; }
    },
    /** What the account page lists: named tokens and any preset token, never a hash. → [{ id, name, preset, created, legacy? }] */
    async listGlobal(user) {
      const named = (await this.named(user)).map(({ id, name, preset, created }) => ({ id, name, preset, created }));
      const presets = [];
      for (const p of Object.keys(PRESETS)) {
        const hash = await kv.get(indexOf(user, p)), g = hash && JSON.parse((await kv.get(`grant:${hash}`)) ?? 'null');
        if (g) presets.push({ id: `preset:${p}`, name: p === 'agent' ? 'Older token (everything)' : 'Older token (your data)', preset: p, created: g.created ?? null, legacy: true });
      }
      return [...named, ...presets];
    },
    /** Revokes one token by its listed id (a named token's, or `preset:<preset>`). */
    async revokeNamed(user, id) {
      if (typeof id === 'string' && id.startsWith('preset:')) return this.revokeGlobal(user, id.slice('preset:'.length));
      if (accounts && await account(await sha256(user)).removeNamed(id)) return;
      const list = await this.legacyNamed(user), hit = list.find((t) => t.id === id);
      if (!hit) throw Object.assign(new Error('no such token'), { status: 404 });
      await kv.delete(`grant:${hit.hash}`);
      await kv.put(namedIndex(user), JSON.stringify(list.filter((t) => t.id !== id)));
    },
    /** Revokes one preset's token, or (no preset) every token of theirs: each preset's and every named one. */
    async revokeGlobal(user, preset) {
      for (const p of preset ? [preset] : Object.keys(PRESETS)) {
        if (!PRESETS[p]) throw Object.assign(new Error(`preset: one of ${Object.keys(PRESETS).join(', ')}`), { status: 400 });
        await this.revoke(user, indexOf(user, p).slice(`user:${user}:`.length));
      }
      if (!preset) {
        if (accounts) await account(await sha256(user)).clearNamed();
        for (const t of await this.legacyNamed(user)) await kv.delete(`grant:${t.hash}`);
        await kv.delete(namedIndex(user));
      }
    },
    /** A session token for `aud` (one audience: a personal app), scope me, gone after `ttl` seconds. */
    async issueSession({ address, wallet, user }, aud, ttl = SESSION_TTL) {
      if (typeof aud !== 'string' || !aud.startsWith('pool:') || aud === 'pool:') throw new Error('aud: one pooled app (pool:<name>)');
      const token = 'fgn_s_' + hex(crypto.getRandomValues(new Uint8Array(24)));
      await kv.put(`grant:${await sha256(token)}`, JSON.stringify({ kind: 'global', session: true, address, wallet, user, scopes: ['me'], aud: [aud], exp: Date.now() + ttl * 1000 }),
        { expirationTtl: Math.max(60, ttl) });
      return token;
    },
    /** A derived grant for one forward from a global grant: `app` (an origin or pool path), `repos`, `n` signatures. */
    async derive(parent, app, repos, n, ttl = DERIVED_TTL) {
      if (kindOf(parent) !== 'global') throw Object.assign(new Error('only a Fangorn token derives grants'), { status: 403 });
      const token = 'fgn_d_' + hex(crypto.getRandomValues(new Uint8Array(24)));
      const { address, wallet, user } = parent;
      await kv.put(`grant:${await sha256(token)}`, JSON.stringify({ kind: 'derived', address, wallet, user, app, repos, perDay: n, day: '', count: 0, exp: Date.now() + ttl * 1000 }),
        { expirationTtl: Math.max(60, ttl) });
      return token;
    },
    /** Drops one token's grant (a derived one, once its forward is done). */
    async drop(token) { if (token) await kv.delete(`grant:${await sha256(token)}`); },
    /** A new token for this person and app; their previous one for the app stops working. */
    async issue({ address, wallet, user }, app, repos, perDay = PER_DAY) {
      const token = 'fgn_' + hex(crypto.getRandomValues(new Uint8Array(24)));
      const hash = await sha256(token), index = `user:${user}:${app}`;
      const old = await kv.get(index);
      if (old) await kv.delete(`grant:${old}`);
      await kv.put(`grant:${hash}`, JSON.stringify({ address, wallet, user, app, repos, perDay, day: '', count: 0 }));
      await kv.put(index, hash);
      return token;
    },
    async revoke(user, app) {
      const index = `user:${user}:${app}`, hash = await kv.get(index);
      if (hash) await kv.delete(`grant:${hash}`);
      await kv.delete(index);
    },
    /** The grant a bearer token names if it's good for `aud` (forAudience), or null. */
    async ofFor(token, aud) {
      const g = await this.of(token);
      return g && forAudience(g, aud) ? g : null;
    },
    /** The grant a bearer token names, or null. */
    async of(token) {
      if (!token) return null;
      return this.ofHash(await grantRef(token));
    },
    async ofHash(hash) {
      if (accounts && /^[a-f0-9]{64}:[a-f0-9]{64}$/.test(hash)) return account(hash.slice(0, 64)).byHash(hash);
      const raw = await kv.get(`grant:${hash}`), g = raw && JSON.parse(raw);
      if (g?.exp && g.exp < Date.now()) return null;
      // A named token is good only while its owner's list has it: revoking it there is enough, and one that fell out of
      // the list fails closed.
      if (g?.kind === 'global' && g.id && !(await this.legacyNamed(g.user)).some((t) => t.id === g.id && t.hash === hash)) return null;
      return g || null;
    },
    /** Count `n` signatures today. ponytail: KV is eventually consistent, so the cap is approximate; a DO if it must be exact */
    async spend(token, grant, n = 1) {
      const day = new Date().toISOString().slice(0, 10), count = grant.day === day ? grant.count : 0, cap = grant.perDay ?? PER_DAY;
      if (count + n > cap) throw new Error(`${cap} signatures a day for this app (${count} used): try again tomorrow`);
      await kv.put(`grant:${await sha256(token)}`, JSON.stringify({ ...grant, day, count: count + n }));
    },
  };
}

/**
 * What /api/sign will sign: an Update to one of the grant's repos, by the grant's address, on `network`'s registry.
 * The caller sends only the message; the domain and types are Fangorn's own, so nothing else can be signed this way.
 * → the EIP-712 typed data, or throws.
 */
export { kindOf };

export function updateFor(grant, message, network) {
  if (kindOf(grant) === 'global') throw Object.assign(new Error('a Fangorn token signs nothing itself: publish through fangorn.network/api/publish'), { status: 403 });
  const m = message ?? {};
  if (String(m.publisher ?? '').toLowerCase() !== grant.address.toLowerCase()) throw new Error("the update isn't for this grant's address");
  if (!covers(grant.repos, m.repo)) throw new Error(`this grant doesn't cover the repo ${m.repo}`);
  for (const f of ['parent', 'diff', 'root']) if (!/^0x[0-9a-fA-F]{64}$/.test(m[f] ?? '')) throw new Error(`update.${f} must be 32 bytes of hex`);
  if (!/^0x([0-9a-fA-F]{2})*$/.test(m.car ?? '')) throw new Error('update.car must be hex bytes');
  if (!/^\d+$/.test(String(m.epoch ?? ''))) throw new Error('update.epoch must be a whole number');
  return {
    domain: dataDomain(network.chain.id, network.dataRegistryContractAddress),
    types: UPDATE_TYPES, primaryType: 'Update',
    message: { publisher: grant.address, repo: m.repo, epoch: BigInt(m.epoch), parent: m.parent, diff: m.diff, root: m.root, car: m.car },
  };
}
