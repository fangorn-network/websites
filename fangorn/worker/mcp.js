// /mcp: the registry's MCP server (find, repo, read, and tools/call into apps once linked), with tools of
// fangorn.network's own added, so one server finds, reads, publishes, and reads the person's own `me`:
//   create_app, update_app, remove_app   their apps, with a token that can do everything (scope apps; worker/agentApps.js)
//   my_search, my_get  their private `me` repo, through their personal app's own search and get, with their token as is
//            (it's made for that app too: worker/index.js presetAud). The app checks it, so a token without `me` is refused there
//   publish  into the caller's repos, through /api/publish (worker/gateway.js); past their plan, a paid publish: the
//            result carries the x402 payment requirements, and the agent calls again with `payment` (a signed x402
//            payment, as an x402 client encodes it)
//   whoami   their address, plan and apps
//   usage    this month's publishes and storage against their plan, and recent payments
// Those need the person's Fangorn token as the bearer (add the server with `Authorization: Bearer fgn_g_…`); the
// registry's tools need nothing. Everything that isn't ours passes through to the registry unchanged.

import { APP_TOOLS, APP_TOOL_NAMES } from './agentApps.js';

const RECORD = { type: 'object', required: ['id', 'type'], properties: {
  id: { type: 'string', description: 'Unique in the repo; publishing an id again replaces it' },
  type: { type: 'string' }, payload: { type: 'object', description: "The record's data" },
} };

export const TOOLS = [
  {
    name: 'publish',
    description: "Publish records into the person's own repo on Fangorn, permanently, signed by their wallet. Into `me` it's private: encrypted, and read only by them and their agents (my_search, my_get). Into any other repo it's public. In `me`, record ids, types and sizes stay public even though the content is sealed: give each record an opaque id (a random one, e.g. a UUID) and put its name in the payload (`title`), never a file name or anything revealing. Show them what will be published first. Fangorn pays the gas and storage within their plan; it goes wherever the repo is hosted (an app that follows it, or their personal app). Past the plan, the result says what one publish costs (USDC on Base, x402): pay with `payment`. The answer has each record's cid and the transaction.",
    inputSchema: { type: 'object', required: ['repo'], properties: {
      repo: { type: 'string', description: 'Which of their repos' },
      record: RECORD,
      records: { type: 'array', items: RECORD, description: 'Many records in one commit, instead of record' },
      file: { type: 'object', description: 'With one record: { json } (stored as JSON) or { base64, mime }, up to 5 MB; becomes payload.src' },
      pin: { type: 'array', items: { type: 'string' }, description: 'Payload keys holding references ({ publisher?, repo?, id }) to pin to their current versions' },
      app: { type: 'string', description: 'Which app publishes it, when several follow the repo' },
      payment: { type: 'string', description: 'A signed x402 payment (the PAYMENT-SIGNATURE value) for a publish past the plan' },
    } },
  },
  {
    name: 'my_search',
    description: "Search the person's private `me` repo on Fangorn by meaning: their files, notes and records, opened for them. Each hit has id, type and payload (a file's title, mime and size; my_get returns the file itself).",
    inputSchema: { type: 'object', required: ['query'], properties: {
      query: { type: 'string', description: 'What to look for, in your own words' },
      type: { type: 'string', description: 'Only records of this type' },
      k: { type: 'integer', minimum: 1, maximum: 50, description: 'How many results (default 10)' },
    } },
  },
  {
    name: 'my_get',
    description: "One record from the person's private `me` repo, opened, with its file decrypted inline (JSON as itself, anything else as { base64, mime }; up to 5 MB).",
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string', description: "The record's id (from my_search)" } } },
  },
  { name: 'whoami', description: "The person's address on Fangorn, their plan, and their apps (each with its MCP URL).", inputSchema: { type: 'object', properties: {} } },
  { name: 'usage', description: "This month's publishes and storage against the person's plan, and their recent payments.", inputSchema: { type: 'object', properties: {} } },
  ...APP_TOOLS,
];
const OURS = new Set(TOOLS.map((t) => t.name));
const needsToken = (site = 'https://fangorn.network') => `This needs your Fangorn token: make one at ${site}/#/account, and add this server with the header Authorization: Bearer <token>.`;
const INSTRUCTIONS = ' With the person\'s Fangorn token as this server\'s bearer: `my_search` and `my_get` read their private `me` repo, `publish` adds to it (or to their public repos), `whoami` and `usage` show their account, and `create_app`, `update_app` and `remove_app` run their apps.';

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
    if (msg.method === 'tools/list') body.result.tools = [...(body.result.tools ?? []).filter((t) => !OURS.has(t.name)), ...TOOLS];
    else body.result.instructions = `${body.result.instructions ?? ''}${INSTRUCTIONS}`;
    return ctx.json(body);
  }
  if (msg.method !== 'tools/call' || !OURS.has(msg.params?.name)) return ctx.registry(req);

  const token = bearer(req), args = msg.params.arguments ?? {};
  if (!token) return reply(error(needsToken(ctx.site)));
  try {
    if (msg.params.name === 'whoami') {
      const m = await ctx.me(token);
      return reply(text({ address: m.address, plan: m.plan, paidThrough: m.paidThrough, apps: m.apps.map((a) => ({ name: a.name, mcp: a.mcp, follow: a.config.follow, paused: a.config.paused })) }));
    }
    if (APP_TOOL_NAMES.has(msg.params.name)) return reply(text(await ctx.appTool(token, msg.params.name, args)));
    if (msg.params.name === 'my_search') {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      if (!query) return reply(error('query: what to look for'));
      return reply(await ctx.personal(token, 'search', { query, ...(typeof args.type === 'string' && { type: args.type }), ...(args.k != null && { k: args.k }) }));
    }
    if (msg.params.name === 'my_get') {
      if (typeof args.id !== 'string' || !args.id) return reply(error('id: a record id from my_search'));
      return reply(await ctx.personal(token, 'get', { id: args.id }));
    }
    if (msg.params.name === 'usage') {
      const m = await ctx.me(token);
      return reply(text({ plan: m.plan, month: m.month, usage: m.usage, limits: m.limits, payments: m.payments }));
    }
    // publish: through the gateway, as if POSTed to /api/publish, with the payment (if any) as its header.
    const { payment, ...body } = args;
    const inner = new Request(new URL('/mcp', req.url), { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(payment && { 'payment-signature': payment }) }, body: JSON.stringify(body) });
    const res = await ctx.publish(token, body, inner), out = await res.json().catch(() => ({}));
    if (res.status === 402) return reply(error({ ...out, paymentRequired: requiredOf(res) }));
    if (!res.ok) return reply(error(out));
    return reply(text(out));
  } catch (e) {
    return reply(error({ error: e?.message ?? String(e), ...(e?.body && typeof e.body === 'object' ? e.body : {}) }));
  }
}
