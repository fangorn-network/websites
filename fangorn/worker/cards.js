// Agent cards for the apps people make, so Fangorn's registry (fangorn.network/mcp find) lists each one by what it's about.
//
// A card is bound to a repo (the SDK's setCard: a `@card` record whose payload.url is the card), and the registry keeps
// it only when its FANGORN_REPO_EXTENSION names that same publisher, repo, chain and DataRegistry
// (westmarch src/search/repos.js cardOf). A pooled app follows rules, not a repo of its own, so each app's card is bound
// to its owner's repo of the app's short name (kelp-sepolia → <owner>/kelp), which the app follows and relays itself
// (worker/apps.js): the free personal app takes only <owner>/me.
//
//   GET /apps/<name>/.well-known/agent-card.json   the card, made from the app's config as it is now (this Worker
//                                                  answers it; the rest of /apps/<name>/… goes to the pool)
//   bindCard(…)                                    on create: commits the `@card` record through /api/publish's path,
//                                                  signed on the owner's wallet, gas Fangorn's, not metered
//
// Only apps on this deployment's network (worker/network.js): that's where relayed publishes go (the personal app).
// ponytail: the registry re-reads a card when its repo's head moves, so a later title or instructions change shows
// in the served card at once but in the registry only after the next commit to that repo.

import { fromPoolFollow } from './apps.js';
import { CARD_RECORD, FANGORN_REPO_EXTENSION } from '@fangorn-network/sdk';
import { followKind } from '../src/deploy.js';
import { network as here } from './network.js';

export const CARD_PATH = '/.well-known/agent-card.json';
const CARD_URL = /^\/apps\/([a-z0-9-]+)\/\.well-known\/agent-card\.json$/;

/** The app name a card path is for, or null. */
export const cardPathOf = (path) => path.match(CARD_URL)?.[1] ?? null;

/** The repo an app's card is bound to: the app's short name. */
export const cardRepoOf = (name) => name.replace(/-sepolia$/, '');

/** What an app follows, in words: "kelp from anyone", "everything 0xabc… publishes", "0xabc…/kelp". */
function followText(rule) {
  const k = followKind(rule);
  if (k.kind === 'publisher') return `everything ${k.publisher} publishes`;
  if (k.kind === 'name') return `${k.repo} repos from anyone`;
  if (k.kind === 'prefix') return `repos named ${k.prefix}* from anyone`;
  if (k.kind === 'publisherPrefix') return `${k.publisher}'s repos named ${k.prefix}*`;
  return `${k.publisher}/${k.repo}`;
}

/**
 * The A2A agent card for pooled app `s` (the pool's status: name, owner, config). `site`: this site's origin; `network`:
 * { caip2, dataRegistryContractAddress } of the chain its card repo is on. → the card, or null for an app on another chain.
 */
export function cardFor(s, { site, network }) {
  if (s?.config?.network !== here() || !s.owner || s.name.startsWith('u-')) return null;
  const url = `${site}/apps/${s.name}`, follow = fromPoolFollow(s.config.follow ?? []);
  const title = s.config.name || s.name;
  const about = follow.map(followText).join(', ');
  const tags = [...new Set(follow.map((f) => { const k = followKind(f); return k.repo ?? k.prefix; }).filter(Boolean))];
  const prices = Object.entries(s.config.x402?.routes ?? {}).map(([route, p]) => `${route} ${typeof p === 'object' ? p.price : p}`);
  const paid = prices.length ? ` Paid over x402 (USDC): ${prices.join(', ')}; connecting and listing tools are free.` : '';
  return {
    protocolVersion: '0.3.0',
    name: title,
    description: (s.config.instructions || `Search and an MCP server over ${about}, on Fangorn.`) + paid,
    url,
    version: '1.0.0',
    preferredTransport: 'JSONRPC',
    additionalInterfaces: [{ url: `${url}/mcp`, transport: 'MCP' }],
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['application/json'],
    // The MCP tools the pool serves this app (westmarch src/indexer/mcp.js baseTools): an agent reads the card as the
    // full list, so a tool missing here goes unused.
    skills: [
      ...(s.config.index === 'repos' ? [] : [
        { id: 'gist', name: 'Gist', description: `What this app holds, at a glance: its records clustered by meaning, biggest first, with each cluster's distinguishing terms and exemplar records. Start here. The gist tool at ${url}/mcp (an MCP tool, not a web page; always free).`, tags },
      ]),
      { id: 'search', name: 'Search', description: `Search ${about} by meaning: GET ${url}/search?q=, or the search tool at ${url}/mcp.`, tags },
      ...(s.config.index === 'repos' ? [] : [
        { id: 'repos', name: 'Repos', description: `Every repo in the index, with its publisher and record count: the repos tool at ${url}/mcp.`, tags },
      ]),
      { id: 'get', name: 'Get a record', description: `One record by publisher, repo and id, with its file: the get tool at ${url}/mcp.`, tags },
      ...(s.config.publishPerDay ? [
        { id: 'publish', name: 'Publish', description: `Publish a record into your own repo, signed by your wallet: the publish tool at ${url}/mcp, with this app's grant from fangorn.network as the bearer.`, tags },
      ] : []),
    ],
    capabilities: {
      extensions: [{
        uri: FANGORN_REPO_EXTENSION,
        params: { chainId: network.caip2, dataRegistry: network.dataRegistryContractAddress, publisher: s.owner.toLowerCase(), repo: cardRepoOf(s.name) },
      }],
    },
  };
}

/**
 * Binds app `s`'s card: one `@card` record in its owner's card repo, pointing at the card this site serves.
 * `publish(body)` → Response: the gateway's publish as the signed-in owner (worker/gateway.js), unmetered.
 * → { repo, url, txHash } or null when the app gets no card (another chain).
 */
export async function bindCard(s, { site, publish }) {
  if (s?.config?.network !== here() || s.name.startsWith('u-')) return null;
  const repo = cardRepoOf(s.name), url = `${site}/apps/${s.name}${CARD_PATH}`;
  const res = await publish({ app: s.name, repo, record: { id: CARD_RECORD, type: 'card', payload: { url } } });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`binding ${s.name}'s agent card: ${out.error ?? res.status}`), { status: res.status });
  return { repo, url, txHash: out.txHash ?? null };
}

/**
 * Unbinds app `s`'s card, before the app is removed: a `@card` record with no url in its card repo. That moves the
 * repo's head, so the registry reads the card again, finds none, and lists the repo without it (westmarch
 * src/search/repos.js cardOf). Otherwise it keeps the card it read, pointing at an app that's gone. The publish goes
 * through the app itself, so this must run while it still exists. → { repo, txHash } or null when it had no card.
 */
export async function unbindCard(s, { publish }) {
  if (s?.config?.network !== here() || s.name.startsWith('u-') || s.config.private) return null;
  const repo = cardRepoOf(s.name);
  const res = await publish({ app: s.name, repo, record: { id: CARD_RECORD, type: 'card', payload: {} } });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`unbinding ${s.name}'s agent card: ${out.error ?? res.status}`), { status: res.status });
  return { repo, txHash: out.txHash ?? null };
}
