// /mcp: the registry's MCP server (find, repo, read, and tools/call into apps once linked), with tools of
// fangorn.network's own added, so one server finds, reads, publishes, and reads the person's own `me`:
//   create_app, update_app, remove_app   their apps, with a token that can do everything (scope apps; worker/agentApps.js)
//   create_repo  a private repo of theirs, beside `me`, in their personal app (worker/gateway.js addPrivateRepo)
//   my_search, my_get  their private repos (`me` and any others), through their personal app's own search and get, with their token as is
//            (it's made for that app too: worker/index.js presetAud). The app checks it, so a token without `me` is refused there
//   publish  into the caller's repos, through /api/publish (worker/gateway.js); past their free tier, a paid publish: the
//            result carries the x402 payment requirements, and the agent calls again with `payment` (a signed x402
//            payment, as an x402 client encodes it)
//   delete, delete_repo  records out of their repos, or a repo emptied: a publish that deletes (worker/gateway.js)
//   whoami   their address and apps
//   usage    this month's publishes and storage against their free tier, their wallet's USDC, what they owe, and recent payments
//   buy      a file someone sells (a song, a dataset): paid from their own wallet, handed back as a download link (worker/buy.js)
// Those need the person's Fangorn token as the bearer (add the server with `Authorization: Bearer fgn_g_…`); the
// registry's tools need nothing. Everything that isn't ours passes through to the registry unchanged.

import { codexName } from '../oauthClients.js';
import { APP_TOOLS, APP_TOOL_NAMES } from './agentApps.js';

const RECORD = { type: 'object', required: ['id', 'type'], properties: {
  id: { type: 'string', description: 'Unique in the repo; publishing an id again replaces it' },
  type: { type: 'string' }, payload: { type: 'object', description: "The record's data" },
} };

export const TOOLS = [
  {
    name: 'publish',
    description: "Publish records into the person's own repo on Fangorn, permanently, signed by their wallet. Into `me` it's private: encrypted, and read only by them and their agents (my_search, my_get). Into another private repo of theirs (create_repo makes one) it's private the same way. Into any other repo it goes through the app that follows it, sealed if that app is private and public if not. A repo that nothing of theirs follows is refused: for a private one, create_repo first; for a public one, create_app (or update_app) to follow \"<their address>/<repo>\". It exists from its first publish. In `me`, record ids, types and sizes stay public even though the content is sealed: give each record an opaque id (a random one, e.g. a UUID) and put its name in the payload (`title`), never a file name or anything revealing. Show them what will be published first. Fangorn pays the gas and storage within their plan; it goes wherever the repo is hosted (an app that follows it, or their personal app). Past the plan, it's paid from their balance; if that doesn't cover it, the result says what one publish costs (USDC on Base, x402): pay with `payment`. The answer has each record's cid and the transaction.",
    inputSchema: { type: 'object', required: ['repo'], properties: {
      repo: { type: 'string', description: "Which of their repos: `me`, another private repo (whoami lists them), or one an app of theirs follows (whoami lists their apps' follow rules)" },
      record: RECORD,
      records: { type: 'array', items: RECORD, description: 'Many records in one commit, instead of record' },
      file: { type: 'object', description: 'With one record: { json } (stored as JSON) or { base64, mime }, up to 25 MiB decoded; becomes payload.src' },
      file_bulk: { type: 'object', required: ['format'], additionalProperties: false, properties: { format: { const: 'json-array', type: 'string' } },
        description: 'Import a local dataset (up to 8 MiB): use this with repo and optional app or pin. PUT the raw file to the returned uploadUrl. Accepts a JSON record array or {"records":[...]}. Each entry becomes a repo record. GET the same URL for confirmed progress after a lost response.' },
      pin: { type: 'array', items: { type: 'string' }, description: 'Payload keys holding references ({ publisher?, repo?, id }) to pin to their current versions' },
      app: { type: 'string', description: 'Which app publishes it, when several follow the repo' },
      payment: { type: 'string', description: 'A signed x402 payment (the PAYMENT-SIGNATURE value) for a publish past the free tier' },
    } },
  },
  {
    name: 'delete',
    description: "Delete records from one of the person's repos on Fangorn, by id: `me`, or one an app of theirs follows. One commit, signed by their wallet; it counts as a publish. The records leave the repo and every app's search within moments. Earlier commits stay on IPFS and the chain, so a public record someone already has a link to can still be fetched: say so if they ask for something to be erased. Confirm with them first. The answer lists what was deleted; ids the repo didn't hold are left out.",
    inputSchema: { type: 'object', required: ['repo', 'ids'], properties: {
      repo: { type: 'string', description: 'Which of their repos' },
      ids: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'The ids of the records to delete (up to 500)' },
      app: { type: 'string', description: 'Which app relays it, when several follow the repo' },
      payment: { type: 'string', description: 'A signed x402 payment, past the free tier (as for publish)' },
    } },
  },
  {
    name: 'delete_repo',
    description: "Empty one of the person's repos on Fangorn: every record in it deleted, in one commit signed by their wallet. A repo's name stays theirs on chain (it can't be unregistered) and its earlier commits stay on IPFS, but it holds nothing, and apps that follow it serve nothing from it. Publishing into it again starts it over. To stop an app following it, update_app. Confirm with them first, naming the repo.",
    inputSchema: { type: 'object', required: ['repo'], properties: {
      repo: { type: 'string', description: 'Which of their repos' },
      app: { type: 'string', description: 'Which app relays it, when several follow the repo' },
      payment: { type: 'string', description: 'A signed x402 payment, past the free tier (as for publish)' },
    } },
  },
  {
    name: 'my_search',
    description: "Search the person's private data on Fangorn by meaning (`me`, and any other private repos they made): their files, notes and records, opened for them. Each hit has repo, id, type and payload (a file's title, mime and size; my_get returns the file itself).",
    inputSchema: { type: 'object', required: ['query'], properties: {
      query: { type: 'string', description: 'What to look for, in your own words' },
      type: { type: 'string', description: 'Only records of this type' },
      k: { type: 'integer', minimum: 1, maximum: 50, description: 'How many results (default 10)' },
    } },
  },
  {
    name: 'my_get',
    description: "One record from the person's private data, opened, with its file decrypted inline (JSON as itself, anything else as { base64, mime }; up to 5 MB).",
    inputSchema: { type: 'object', required: ['id'], properties: {
      id: { type: 'string', description: "The record's id (from my_search)" },
      repo: { type: 'string', description: 'Which private repo it is in (from my_search). Default `me`' },
    } },
  },
  {
    name: 'create_repo',
    description: "Make a private repo for the person, beside `me`: a named place for one kind of thing (e.g. `recipes`, `receipts`). What's published into it is sealed, read only by them and their agents (my_search, my_get). Free, up to a few. For a public repo, or one to share or sell, use create_app instead. The answer lists their private repos.",
    inputSchema: { type: 'object', required: ['name'], properties: { name: { type: 'string', description: '2 to 63 characters: lowercase letters, numbers, dots, dashes, underscores' } } },
  },
  { name: 'whoami', description: "The person's address on Fangorn, their private repos, and their apps (each with its MCP URL).", inputSchema: { type: 'object', properties: {} } },
  { name: 'usage', description: "This month's publishes and storage against the person's free tier, the USDC in their wallet, what they owe for use past it (collected from that wallet, up to their monthly limit), and their recent payments.", inputSchema: { type: 'object', properties: {} } },
  {
    name: 'buy',
    description: "Buy a file someone sells on Fangorn (a song, an ebook, a dataset) and get it: paid from the person's own Fangorn wallet (USDC on Base), straight to the seller. Find it first (find, then read the seller's listing: its buy.arguments are publisher, repo and id, and it says the price), tell the person what it is and what it costs, and call this only once they've said yes, with max_usd set to that price: it pays exactly what the seller asks and refuses if that's more than max_usd. → { title, mime, bytes, price_usd, download_url, expires, receipt }. download_url works for 24 hours without a token: download it for them (e.g. curl -L -o <file> <url>) or give them the link. If their wallet has too little USDC, the answer says so and nothing is charged: they add funds at fangorn.network.",
    inputSchema: { type: 'object', required: ['publisher', 'repo', 'id', 'max_usd'], properties: {
      publisher: { type: 'string', description: "The seller's 0x address" },
      repo: { type: 'string', description: 'The repo the file is sold from (the listing names it)' },
      id: { type: 'string', description: 'The record to buy' },
      max_usd: { type: 'number', description: 'The most the person agreed to pay, in dollars' },
    } },
  },
  ...APP_TOOLS,
].map(tool => {
  const securitySchemes = [{ type: 'oauth2', scopes: ['fangorn'] }];
  return { ...tool, securitySchemes, _meta: { ...tool._meta, securitySchemes } };
});
const OURS = new Set(TOOLS.map((t) => t.name));
const needsToken = (site = 'https://fangorn.network') => `Sign in with OAuth (codex mcp login ${codexName(site)}), or use a Fangorn token: make one at ${site}/#/account, and add this server with the header Authorization: Bearer <token>.`;
const INSTRUCTIONS = ' With the person\'s Fangorn token as this server\'s bearer: `my_search` and `my_get` read their private data (`me`, and private repos made with `create_repo`), `publish` adds to it (or to their other repos) and `delete` and `delete_repo` take records out, `whoami` and `usage` show their account, `buy` purchases a file with explicit approval and a price cap, and `create_app`, `update_app` and `remove_app` run their apps.';

const text = (v) => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }] });
const error = (v) => ({ ...text(v), isError: true });
const bearer = (req) => req.headers.get('authorization')?.match(/^Bearer\s+(\S+)/i)?.[1];

/** The x402 requirements a 402 carries, decoded from PAYMENT-REQUIRED, or null. */
function requiredOf(res) {
  const h = res.headers.get('payment-required');
  if (!h) return null;
  try { return JSON.parse(atob(h)); } catch { return null; }
}

/**
 * ctx: { registry(req) → Response, publish(token, body, req) → Response, me(token) → object,
 *        personal(token, tool, args) → an MCP tool result from their personal app,
 *        createRepo(token, name) → their private repos, with the new one,
 *        appTool(token, tool, args) → what an app tool returns (worker/agentApps.js runAppTool), json(v, status) → Response, site? }
 */
export async function mcp(req, ctx) {
  if (req.method !== 'POST') return ctx.registry(req);
  const msg = await req.clone().json().catch(() => null);
  if (!msg || Array.isArray(msg) || typeof msg.method !== 'string') return ctx.registry(req);
  const reply = (result) => ctx.json({ jsonrpc: '2.0', id: msg.id ?? null, result });

  if (msg.method === 'tools/list' || msg.method === 'initialize') {
    const res = await ctx.registry(req), body = await res.json().catch(() => null);
    if (!res.ok || !body?.result) return ctx.json(body ?? { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32603, message: `registry answered ${res.status}` } }, res.status);
    if (msg.method === 'tools/list') {
      const registry = (body.result.tools ?? []).filter(t => !OURS.has(t.name)).map(t =>
        t.securitySchemes || t._meta?.securitySchemes ? t : { ...t, securitySchemes: [{ type: 'noauth' }] });
      body.result.tools = [...registry, ...TOOLS];
    }
    else body.result.instructions = `${body.result.instructions ?? ''}${INSTRUCTIONS}`;
    return ctx.json(body);
  }
  if (msg.method !== 'tools/call' || !OURS.has(msg.params?.name)) return ctx.registry(req);

  const token = ctx.grant ?? bearer(req), args = msg.params.arguments ?? {};
  if (!token) {
    const result = error(needsToken(ctx.site));
    if (ctx.challenge) result._meta = { 'mcp/www_authenticate': [ctx.challenge] };
    const res = reply(result);
    if (ctx.challenge) res.headers.set('www-authenticate', ctx.challenge);
    return res;
  }
  try {
    if (msg.params.name === 'publish' && args.file_bulk !== undefined) return reply(text(await ctx.prepareBulk(token, args)));
    if (msg.params.name === 'whoami') {
      const m = await ctx.me(token);
      return reply(text({ address: m.address, privateRepos: m.repos, apps: m.apps.map((a) => ({ name: a.name, mcp: a.mcp, follow: a.config.follow, paused: a.config.paused })) }));
    }
    if (msg.params.name === 'buy') return reply(text(await ctx.buy(token, args)));
    if (APP_TOOL_NAMES.has(msg.params.name)) return reply(text(await ctx.appTool(token, msg.params.name, args)));
    if (msg.params.name === 'my_search') {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) return reply(error('query: what to look for'));
      return reply(await ctx.personal(token, 'search', { query, ...(typeof args.type === 'string' && { type: args.type }), ...(args.k != null && { k: args.k }) }));
    }
    if (msg.params.name === 'my_get') {
      if (typeof args.id !== 'string' || !args.id) return reply(error('id: a record id from my_search'));
      return reply(await ctx.personal(token, 'get', { id: args.id, ...(args.repo != null && { repo: args.repo }) }));
    }
    if (msg.params.name === 'create_repo') return reply(text({ privateRepos: await ctx.createRepo(token, typeof args.name === 'string' ? args.name.trim().toLowerCase() : '') }));
    if (msg.params.name === 'usage') {
      const m = await ctx.me(token);
      return reply(text({ month: m.month, usage: m.usage, limits: m.limits, wallet_usdc: m.usdc ?? null, owed: m.owed, monthly_limit: m.limit ?? null, spend: m.spend, ...(m.credit > 0 && { credit: m.credit }), payments: m.payments }));
    }
    // publish, delete, delete_repo: through the gateway, as if POSTed to /api/publish, with the payment (if any) as its header.
    const { payment, ...sent } = args;
    let body = sent;
    if (msg.params.name === 'delete' || msg.params.name === 'delete_repo') {
      if (typeof sent.repo !== 'string' || !sent.repo) return reply(error('repo: which of their repos'));
      const ids = sent.ids;
      if (msg.params.name === 'delete' && (!Array.isArray(ids) || !ids.length || !ids.every((i) => typeof i === 'string' && i))) return reply(error('ids: the record ids to delete, at least one'));
      body = { repo: sent.repo, ...(typeof sent.app === 'string' && { app: sent.app }), ...(msg.params.name === 'delete' ? { deletes: ids } : { replace: true }) };
    }
    const inner = new Request(new URL('/mcp', req.url), { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(payment && { 'payment-signature': payment }) }, body: JSON.stringify(body) });
    const res = await ctx.publish(token, body, inner), out = await res.json().catch(() => ({}));
    if (res.status === 402) return reply(error({ ...out, paymentRequired: requiredOf(res) }));
    if (!res.ok) return reply(error(out));
    return reply(text(out));
  } catch (e) {
    return reply(error({ error: e?.message ?? String(e), ...(e?.body && typeof e.body === 'object' ? e.body : {}) }));
  }
}
