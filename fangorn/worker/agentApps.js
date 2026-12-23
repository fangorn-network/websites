// Apps, made and run by an agent: MCP tools on fangorn.network/mcp (worker/mcp.js) over the same apps API the account page
// uses (worker/apps.js), so the same policy holds: the free tier's limits, balances, agent cards. They need a
// token that can do "Everything" (scope apps). An app's name in these tools is its pool name, as whoami lists it (<name>-sepolia on Base Sepolia).
//
// ponytail: an agent can make an app that costs money without a human click. Fine on the free tier (staging); before
// BILLING=metered with real payments, paid actions should come back as a link the person approves.

import { network } from './network.js';

/** The routes a per-call price applies to, as the account page sets them (src/Apps.jsx PAID_ROUTES). */
// GET /file/*: a record's file (westmarch src/indexer/reads.js), decrypted by a private app: what `buy` pays for (worker/buy.js).
export const PAID_ROUTES = ['GET /search', 'POST /mcp/*', 'GET /view.json', 'GET /file/*'];

const fail = (status, message) => Object.assign(new Error(message), { status });
const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

/** A per-call price in USD → the apps API's prices; null (free) for null. Throws on anything else. */
export function pricesOf(usd) {
  if (usd === null) return null;
  const n = Number(usd);
  if (typeof usd !== 'number' || !Number.isFinite(n) || n < 0.001 || n > 100) throw fail(400, 'price: dollars a call, from 0.001 to 100, or null for free');
  return Object.fromEntries(PAID_ROUTES.map((r) => [r, `$${Number(n.toFixed(6))}`]));
}

const FOLLOW = {
  type: 'array', items: { type: 'string' }, minItems: 1,
  description: 'What it serves, as rules: "<0x publisher>/<repo>" one repo; "<0x publisher>/*" everything a publisher publishes; "<0x publisher>/<prefix>*" their repos starting with prefix; "<repo>" every repo with that name, from anyone; "<prefix>*" every repo starting with prefix, from anyone. The person\'s own address is in whoami.',
};

const LIMIT = { type: 'number', description: "The most the person agreed their wallet may pay Fangorn a month, in dollars, for everything past the free tier (all their apps and publishes, not this app alone). Needed the first time an app past the free ones is made or resumed; it replaces the limit they had. Only pass a number they said yes to" };

export const APP_TOOLS = [
  {
    name: 'create_app',
    description: "Make an app (a view) on Fangorn for the person: semantic search, an MCP server and a link to share, over the repos it follows (theirs, or anyone's), listed in Fangorn's registry so agents can find it, or private to the person. Needs a token that can do everything (scope apps). Outside the free tier an app costs what it uses, paid from the USDC in the person's wallet up to a monthly limit: tell them first, and pass the limit they agree to as max_usd_month. This is also how to start a new repo of the person's: follow \"<their address>/<new repo>\" (or add it to an app they have, with update_app), then publish into it; the repo exists from its first publish, and is private or public as the app is. The answer has its name (use that in update_app and remove_app), URL and MCP URL.",
    inputSchema: { type: 'object', required: ['name', 'follow'], properties: {
      name: { type: 'string', description: 'A short title, e.g. "Kelp surveys". Its URL name is made from it' },
      follow: FOLLOW,
      description: { type: 'string', description: 'What it is, for agents that connect to it and for its registry listing (up to 500 characters)' },
      price: { type: 'number', description: 'Optional: dollars (USDC) per search, MCP call, view export or file download, paid to the person over x402. Omit for a free app' },
      max_usd_month: LIMIT,
      private: { type: 'boolean', description: "Optional: true makes it private. What's published through it is sealed, and it isn't listed in the registry. The person reads it free (with their Fangorn token as the bearer on its MCP). Without a price nobody else reads it; with one, anyone who pays a call's price gets that call's answer, opened. Fixed once made" },
    } },
  },
  {
    name: 'update_app',
    description: 'Change one of the person\'s apps: what it follows, its description, its price, or pause and resume it. Only what you pass changes.',
    inputSchema: { type: 'object', required: ['app'], properties: {
      app: { type: 'string', description: 'Its name, as whoami lists it' },
      follow: { ...FOLLOW, description: `The whole new list of rules (replaces the old). ${FOLLOW.description}` },
      description: { type: 'string' },
      price: { type: ['number', 'null'], description: 'Dollars a call, or null to make it free' },
      max_usd_month: LIMIT,
      paused: { type: 'boolean', description: 'true pauses it (its link and MCP stop answering), false resumes it' },
    } },
  },
  {
    name: 'remove_app',
    description: "Remove one of the person's apps: its link and MCP server stop working. Their data stays. Confirm with them first.",
    inputSchema: { type: 'object', required: ['app'], properties: { app: { type: 'string', description: 'Its name, as whoami lists it' } } },
  },
];
export const APP_TOOL_NAMES = new Set(APP_TOOLS.map((t) => t.name));

const followOf = (f) => {
  if (!Array.isArray(f) || !f.length || !f.every((r) => typeof r === 'string' && r.trim())) throw fail(400, 'follow: a list of rules, at least one');
  return f.map((r) => r.trim());
};
const appNameOf = (a) => {
  if (typeof a !== 'string' || !/^[a-z0-9-]+$/.test(a)) throw fail(400, 'app: its name, as whoami lists it');
  return a;
};
const about = (d) => {
  if (d == null) return undefined;
  if (typeof d !== 'string') throw fail(400, 'description: text');
  return d.trim().slice(0, 500);
};

/** What an app looks like to an agent. */
const shown = (a) => ({ name: a.name, url: a.url ?? null, mcp: a.mcp ?? null, follow: a.config?.follow, private: Boolean(a.config?.private), paused: Boolean(a.config?.paused ?? a.paused), ...(a.cardError && { cardError: a.cardError }) });

/**
 * One app tool, for `owner`, over `apps` (worker/apps.js's apps(): create, update, remove). → what the agent gets.
 * Throws a status error on bad arguments or a refusal (the free tier's limit, no monthly limit or USDC, not theirs).
 */
export async function runAppTool(apps, owner, tool, args = {}) {
  if (tool === 'create_app') {
    const title = typeof args.name === 'string' ? args.name.trim() : '';
    const name = slug(title);
    if (!name) throw fail(400, 'name: a short title, with some letters or digits');
    const description = about(args.description);
    if (args.private != null && typeof args.private !== 'boolean') throw fail(400, 'private: true or false');
    const made = await apps.create(owner, {
      name, title, network: network(), follow: followOf(args.follow),
      ...(description && { instructions: description }), ...(args.price != null && { prices: pricesOf(args.price) }),
      ...(args.private && { private: true }), ...(args.max_usd_month != null && { monthlyLimit: args.max_usd_month }),
    });
    return shown(made);
  }
  if (tool === 'update_app') {
    const name = appNameOf(args.app), input = {};
    if ('follow' in args) input.follow = followOf(args.follow);
    if ('description' in args) input.instructions = about(args.description);
    if ('price' in args) input.prices = pricesOf(args.price);
    if ('paused' in args) {
      if (typeof args.paused !== 'boolean') throw fail(400, 'paused: true or false');
      input.paused = args.paused;
    }
    if (!Object.keys(input).length) throw fail(400, 'nothing to change: pass follow, description, price or paused');
    if (args.max_usd_month != null) input.monthlyLimit = args.max_usd_month;
    return shown(await apps.update(owner, name, input));
  }
  if (tool === 'remove_app') {
    const name = appNameOf(args.app);
    await apps.remove(owner, name);
    return { removed: name };
  }
  throw fail(404, `no tool ${tool}`);
}
