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
//   derived  fgn_d_…  minted by /api/publish for one forward: one app, the repos in that call, that many signatures,
//                     and gone after `exp` (KV drops it too). It looks like a per-app grant to the app it's sent to, so
//                     westmarch needs no change to take publishes through fangorn.network.

import { UPDATE_TYPES, dataDomain } from '@fangorn-network/sdk/lib/contracts/data-registry/index.js';

export const PER_DAY = 100; // signatures per grant per UTC day, unless the app asks for another cap
export const MAX_PER_DAY = 10_000;
export const MAX_BATCH = 50; // updates one /api/sign call may sign
export const DERIVED_TTL = 300; // seconds a derived grant lives (KV's expirationTtl is at least 60)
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
/** The presets a person picks from: name → scopes. */
export const PRESETS = { agent: SCOPES, data: ['me'] };
const indexOf = (user, preset) => (preset === 'agent' ? `user:${user}:global` : `user:${user}:global:${preset}`);
/** A global grant's scopes (all, for one made before scopes, or a signed-in session); none for any other kind. */
export const scopesOf = (g) => (kindOf(g) === 'global' ? g.scopes ?? SCOPES : []);
/** Does this grant have `scope`? */
export const allows = (g, scope) => scopesOf(g).includes(scope);

export function grants(kv) {
  return {
    /** A person's Fangorn token (global) with a preset's scopes; their previous one of that preset stops working. */
    async issueGlobal({ address, wallet, user }, preset = 'agent') {
      const scopes = PRESETS[preset];
      if (!scopes) throw Object.assign(new Error(`preset: one of ${Object.keys(PRESETS).join(', ')}`), { status: 400 });
      const token = 'fgn_g_' + hex(crypto.getRandomValues(new Uint8Array(24)));
      const hash = await sha256(token), index = indexOf(user, preset);
      const old = await kv.get(index);
      if (old) await kv.delete(`grant:${old}`);
      await kv.put(`grant:${hash}`, JSON.stringify({ kind: 'global', address, wallet, user, preset, scopes, created: new Date().toISOString() }));
      await kv.put(index, hash);
      return token;
    },
    /** Revokes one preset's token, or (no preset) every one. */
    async revokeGlobal(user, preset) {
      for (const p of preset ? [preset] : Object.keys(PRESETS)) {
        if (!PRESETS[p]) throw Object.assign(new Error(`preset: one of ${Object.keys(PRESETS).join(', ')}`), { status: 400 });
        await this.revoke(user, indexOf(user, p).slice(`user:${user}:`.length));
      }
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
    /** The grant a bearer token names, or null. */
    async of(token) {
      if (!token) return null;
      const raw = await kv.get(`grant:${await sha256(token)}`), g = raw && JSON.parse(raw);
      if (g?.exp && g.exp < Date.now()) return null;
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
