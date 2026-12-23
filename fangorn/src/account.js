// The account hub's data: a publisher's repos, whether Fangorn lists them, and publishing
// a file as a repo from the browser.
//
// A publisher is a wallet, the same one in the browser and in the CLI (the user
// exports the Privy key into `fangorn init`).
import { refusalOf } from './x402.js';
import { useCallback, useEffect, useState } from 'react';
import { createWalletClient, formatLog, http, numberToHex, pad, parseEventLogs, toEventSelector } from 'viem';
import { getLogsInWindows } from '@fangorn-network/sdk/lib/contracts/logs.js';
import { UPDATED_V0 } from '@fangorn-network/sdk/lib/contracts/data-registry/index.js';
import { DATA_REGISTRY_ABI } from '@fangorn-network/sdk/lib/contracts/data-registry/abi.js';
import { NETWORK, NETWORKS, DEFAULT_NET, isNet, clientOf } from './fangorn.js';

/** Where people find everything published: this site's registry page (worker/registry.js behind it). */
export const EXPLORE_URL = '#/explore';

// Both versions of the DataRegistry's Updated event: it was upgraded in place, so entries from
// before the upgrade carry the old one (no index or timestamp).
const UPDATED = [UPDATED_V0, DATA_REGISTRY_ABI.find((i) => i.type === 'event' && i.name === 'Updated')];
const UPDATED_TOPICS = UPDATED.map((e) => toEventSelector(e));

// Log scans resume where the last one stopped. Each browser keeps the logs a scan found and the
// block it reached, so a reload asks the chain only for the blocks since: a scan from a deploy block
// is ~150 eth_getLogs on testnet, and the public RPC rate-limits a page that runs a few on every load.
// ponytail: per browser, in localStorage (a scan that won't fit just runs again); an indexer is the upgrade.
const REREAD = 300n; // the last minute of blocks is read again, in case the chain reorganised it
const trim = (l) => ({ blockNumber: l.blockNumber, args: l.args }); // all any caller reads
const tag = (_, v) => (typeof v === 'bigint' ? { $n: v.toString() } : v);
const untag = (_, v) => (v && typeof v === 'object' && typeof v.$n === 'string' && Object.keys(v).length === 1 ? BigInt(v.$n) : v);

/** Every log `fetchWindow` finds on `net` since its deploy block, resuming the last scan under `key`. */
async function resumable(key, net, fetchWindow) {
  const store = `fangorn-logs:v1:${net}:${key}`;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(store) ?? 'null', untag); } catch { /* none kept, or no storage */ }
  const { fromBlock, logWindow } = NETWORKS[net];
  const head = await clientOf(net).getBlockNumber();
  const from = saved && saved.to - REREAD > fromBlock ? saved.to - REREAD : fromBlock;
  const fresh = (await getLogsInWindows(clientOf(net), from, head, fetchWindow, logWindow)).map(trim);
  const logs = [...(saved?.logs ?? []).filter((l) => l.blockNumber < from), ...fresh];
  try { localStorage.setItem(store, JSON.stringify({ to: head, logs }, tag)); } catch { /* full or blocked */ }
  return logs;
}

/** `event` logs from `address` on `net`, narrowed by `args`: [{ blockNumber, args }]. */
export const scan = (address, event, args, net = DEFAULT_NET) =>
  resumable(`${address}:${event.name}:${JSON.stringify(args ?? {}, tag)}`, net, (fromBlock, toBlock) =>
    clientOf(net).getLogs({ address, event, args, fromBlock, toBlock }));

/**
 * One window of `publisher`'s Updated logs on `net`, both versions, decoded. One eth_getLogs matching
 * either version's topic: a query per version would double the calls, and the public RPC rate-limits
 * a burst (the SDK's ChainRegistry.log also reads a block per old entry, all at once).
 */
const updatesIn = (publisher, net) => async (fromBlock, toBlock) => decodeUpdates(await clientOf(net).request({ method: 'eth_getLogs', params: [{
  address: NETWORKS[net].dataRegistryContractAddress,
  topics: [UPDATED_TOPICS, pad(publisher.toLowerCase())],
  fromBlock: numberToHex(fromBlock),
  toBlock: numberToHex(toBlock),
}] }));
/** Raw eth_getLogs Updated logs of either version → viem logs with `args`. Pure, so the self-check drives it. */
export const decodeUpdates = (raw) => parseEventLogs({ abi: UPDATED, logs: raw.map(formatLog) });

/** Fangorn's registry (this site's /api/repos → registry-sepolia), as it answers, or null when it doesn't. */
const registry = (params) => fetch(`/api/repos?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(10_000) })
  .then((r) => (r.ok ? r.json() : null)).catch(() => null);
const listingOf = (r) => ({ name: r.name, description: r.description, publisher: r.publisher, repo: r.repo, head: r.head, card: r.card_url, updated: r.updated, records: r.records, holds: r.holds });

/**
 * The publisher's repos on `nets`, newest update first: [{ repo, net, head, updated, listing }],
 * `updated` unix seconds. On testnet the registry lists them (`listing`), and the chain's last
 * window adds what it hasn't listed yet: it runs a minute behind. Elsewhere, or when the registry
 * doesn't answer, a (resumable) scan of the chain; `listing` is undefined where nothing lists.
 * Testnet failing is the caller's error; another network failing leaves its repos out, with a warning.
 */
export async function readRepos(publisher, nets = Object.keys(NETWORKS)) {
  const found = await Promise.all(nets.map(async (net) => {
    try {
      const listed = net === DEFAULT_NET && await registry({ publisher, k: '1000' });
      const head = await clientOf(net).getBlock();
      const at = (l) => (l.args.timestamp != null ? Number(l.args.timestamp) : blockTime(head, l.blockNumber));
      const rows = new Map();
      let logs;
      if (listed) {
        for (const r of listed.repos.filter((r) => r.publisher.toLowerCase() === publisher.toLowerCase())) {
          rows.set(r.repo, { repo: r.repo, net, head: r.head, updated: Date.parse(r.updated) / 1000, listing: listingOf(r) });
        }
        const { fromBlock, logWindow } = NETWORKS[net];
        const from = head.number - logWindow + 1n > fromBlock ? head.number - logWindow + 1n : fromBlock;
        logs = await updatesIn(publisher, net)(from, head.number);
      } else {
        logs = await resumable(`${publisher.toLowerCase()}:Updated`, net, updatesIn(publisher, net));
      }
      for (const l of logs) {
        const was = rows.get(l.args.repo);
        rows.set(l.args.repo, { repo: l.args.repo, net, head: l.args.head, updated: at(l), listing: listed ? was?.listing ?? null : undefined });
      }
      return [...rows.values()];
    } catch (err) {
      if (net === DEFAULT_NET) throw err;
      console.warn(`Reading repos on ${net} failed:`, err);
      return [];
    }
  }));
  return found.flat().sort((a, b) => b.updated - a.updated);
}

/** Base (both chains) makes a block every 0.2s, so a block's time is the head's less 0.2s a block. */
// ponytail: an estimate, right for every block since the registries were deployed; read block timestamps if the rate changes again.
const BLOCK_SECONDS = 0.2;
/** A block's unix time, from the chain head: { number, timestamp } as viem's getBlock gives them. */
export const blockTime = (head, block) => Math.round(Number(head.timestamp) - Number(head.number - block) * BLOCK_SECONDS);


/**
 * Fangorn's registry (this site's /api/repos), as a map `<publisher lowercased>/<repo>` →
 * { name, description, publisher, repo, card, updated }. `q` ranks by meaning; `publisher` narrows.
 * Empty when it doesn't answer.
 */
export async function readListings({ q, publisher, k = 100, requireResponse = false } = {}) {
  const out = await registry({ k: String(k), ...(q ? { q } : {}), ...(publisher ? { publisher } : {}) });
  if (requireResponse && !Array.isArray(out?.repos)) throw new Error('Explore index unavailable.');
  return new Map((out?.repos ?? []).map((r) => [`${r.publisher}/${r.repo}`, listingOf(r)]));
}

// One read per page load, for the landing page.
let listings = null;
export function useListings() {
  const [value, setValue] = useState(null);
  useEffect(() => {
    listings ??= readListings();
    let cancelled = false;
    listings.then((l) => !cancelled && setValue(l));
    return () => { cancelled = true; };
  }, []);
  return value;
}

/** A Fangorn client on `net` that only reads. Loaded on use: the SDK root pulls the engine and ZK WASM. */
export async function reader(publisher, net = DEFAULT_NET) {
  const { Fangorn } = await import('@fangorn-network/sdk/lib/fangorn.js');
  const config = NETWORKS[net];
  // The wallet client is never asked to sign.
  const walletClient = createWalletClient({ account: publisher, chain: config.chain, transport: http(config.rpcUrl) });
  // The engine wants storage even to read; reads go through the gateway and never upload
  // (on a network with no upload worker, an upload would be refused).
  return Fangorn.create({ walletClient, config, storage: { signedUrl: {} } });
}

// ── A repo's page ───────────────────────────────────────────────────────────

/** One repo's public page, as a hash route: #/data/<net>/<publisher>/<repo>. */
export const repoHref = (publisher, repo, net = DEFAULT_NET) => `#/data/${net}/${publisher}/${encodeURIComponent(repo)}`;
/** The page a publisher shares for one repo, on this site. */
export const repoLink = (publisher, repo, net) => `${location.origin}${location.pathname}${repoHref(publisher, repo, net)}`;

/**
 * A #/data/… hash → { net, publisher, repo }. Links made before repos had a network
 * (#/data/<publisher>/<repo>) are testnet ones.
 */
export function parseRepoHash(hash) {
  const parts = hash.replace(/^#\/data\//, '').split('/');
  const net = isNet(parts[0]) ? parts.shift() : DEFAULT_NET;
  return { net, publisher: parts[0] ?? '', repo: decodeURIComponent(parts.slice(1).join('/')) };
}

/** A stored record as its page shows it: { id, title, type, fields }. Pure, so the self-check drives it. */
export function toListing({ id, type, payload }) {
  const fields = { ...payload };
  const title = [fields.title, fields.name].find((t) => typeof t === 'string' && t) ?? id;
  const kind = typeof fields.mime === 'string' ? fields.mime : type ?? 'record';
  return { id, title, type: kind, fields };
}

/** A repo's records as listings, less its own (`@card`, `@deposit/…`). Null tip: no such repo. */
export async function readRepoPage(publisher, repo, net = DEFAULT_NET) {
  const { tip, contents } = await (await reader(publisher, net)).readRepo(publisher, repo);
  return { tip, records: contents.records.filter((r) => !r.id.startsWith('@')).map(toListing) };
}

// ── Apps ────────────────────────────────────────────────────────────────────

/**
 * Which of `publisher`'s repos on `net` are apps: repo → { card, name, site } for each repo whose
 * `@card` record binds an agent card (`setCard` / `registerAgent` in the SDK). A card that doesn't load
 * still marks the repo an app, with no name or site.
 */
export async function readApps(publisher, repos, net = DEFAULT_NET) {
  const fangorn = await reader(publisher, net);
  const found = await Promise.all(repos.map(async (repo) => {
    const card = await fangorn.cardOf(publisher, repo).catch(() => undefined);
    if (!card || !/^https?:\/\//.test(card)) return null;
    const json = await fetch(card, { signal: AbortSignal.timeout(10_000) }).then((r) => r.json()).catch(() => null);
    const site = typeof json?.url === 'string' && /^https?:\/\//.test(json.url) ? json.url : null;
    return [repo, { card, name: typeof json?.name === 'string' ? json.name : null, site }];
  }));
  return new Map(found.filter(Boolean));
}

// ── Files → records ─────────────────────────────────────────────────────────

/** A record id the SDK takes: printable ASCII, no spaces, at most 256 characters. */
export const recordId = (s) => String(s).replace(/[^\x21-\x7e]+/g, '-').slice(0, 256) || '-';

/**
 * A random record id. Ids go on chain in the clear even when the payload is sealed, so in `me` (private) a record's id
 * must say nothing: its name lives in the payload (westmarch docs/SECURITY_AUDIT.md H3).
 */
export const opaqueId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
/** Records with random ids, for a private repo. A row's own `id` column stays in its payload. */
export const withOpaqueIds = (records) => records.map((r) => ({ ...r, id: opaqueId() }));

/** CSV text → rows of strings. Quoted fields may hold commas, newlines and "" escapes. */
export function parseCsv(text) {
  const rows = [[]];
  let field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { rows.at(-1).push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      rows.at(-1).push(field); field = ''; rows.push([]);
    } else field += c;
  }
  rows.at(-1).push(field);
  return rows.filter((r) => r.some((f) => f !== ''));
}

/**
 * A file's text → { records, columns }. JSON (an array of objects, or { records: [...] }),
 * JSON lines, or CSV with a header row. A row's `id` column is its record id when every
 * row has a distinct one; otherwise rows are numbered. Throws on anything else.
 */
export function parseRecords(text, filename = '') {
  let rows;
  const trimmed = text.trim();
  if (/\.csv$/i.test(filename) || !/^[[{]/.test(trimmed)) {
    const [header, ...body] = parseCsv(trimmed);
    if (!header || !body.length) throw new Error('The CSV needs a header row and at least one row.');
    rows = body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), r[i] ?? ''])));
  } else {
    try {
      const json = JSON.parse(trimmed);
      rows = Array.isArray(json) ? json : json.records;
    } catch {
      rows = trimmed.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
    }
    // A CLI commit file's records carry their row under `payload`.
    rows = rows?.map((r) => (r && typeof r.payload === 'object' && r.type ? { id: r.id, ...r.payload } : r));
  }
  if (!Array.isArray(rows) || !rows.length || rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) {
    throw new Error('Expected a list of rows: a JSON array of objects, JSON lines, or a CSV with a header.');
  }
  const ids = rows.map((r) => (r.id == null || r.id === '' ? '' : recordId(r.id)));
  const keep = ids.every(Boolean) && new Set(ids).size === ids.length;
  const records = rows.map((r, i) => ({ id: keep ? ids[i] : String(i + 1), type: 'record', payload: r }));
  const columns = [...new Set(rows.flatMap(Object.keys))].filter((c) => c !== 'id');
  return { records, columns };
}

/** Files that read as rows: each row is its own record. Anything else is one record per file. */
const TABULAR = /\.(csv|json|jsonl|ndjson)$/i;
/** ponytail: a file is read whole into memory. Stream past this. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024; // the relay's limit (westmarch MAX_FILE)

/**
 * Picked files → { records, columns }. A CSV or JSON file of rows becomes one record a row;
 * any other file (or one that doesn't parse as rows) one record of
 * { title, mime, size, file }, `file` holding the File until relayPublish uploads it.
 * With several files, row ids are prefixed by their file's name so they can't collide.
 */
export async function readFiles(files) {
  const records = [];
  for (const f of files) {
    if (f.size > MAX_FILE_BYTES) throw new Error(`${f.name} is over ${MAX_FILE_BYTES / 1024 / 1024} MiB.`);
    let rows = null;
    if (TABULAR.test(f.name)) {
      try { rows = parseRecords(await f.text(), f.name).records; } catch { /* not rows: publish the file itself */ }
    }
    if (rows) records.push(...(files.length > 1 ? rows.map((r) => ({ ...r, id: recordId(`${f.name}/${r.id}`) })) : rows));
    else records.push({ id: recordId(f.name), type: 'file', payload: { title: f.name, mime: f.type || 'application/octet-stream', size: f.size, file: f } });
  }
  const ids = new Set(records.map((r) => r.id));
  if (ids.size !== records.length) throw new Error('Two files share a name (spaces and accents count as dashes). Rename one.');
  const columns = [...new Set(records.flatMap((r) => Object.keys(r.payload)))].filter((c) => c !== 'id');
  return { records, columns };
}

// ── Publishing ──────────────────────────────────────────────────────────────

// The SDK's FANGORN_REPO_EXTENSION, copied so the hub needn't load the SDK root for it.
// fangorn.test.mjs checks the global index (worker/registry.js) accepts what cardFor makes.
const REPO_EXTENSION = 'https://fangorn.network/a2a/repo/v1';

/**
 * A repo's card: what the global index searches besides the repo's name. Its extension
 * must name this publisher, repo and registry, or the index ignores the card.
 */
export function cardFor({ publisher, repo, description }) {
  return {
    name: repo,
    description,
    capabilities: { extensions: [{ uri: REPO_EXTENSION, params: {
      chainId: NETWORK.caip2, dataRegistry: NETWORK.dataRegistryContractAddress, publisher, repo,
    } }] },
  };
}

// The relay (westmarch's publisher) takes one file per call, up to 25 MiB, and up to 500 records in a commit.
export const RELAY_ROWS = 500;

const base64Of = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

/** A publish past the free tier, with no way to pay given. `over`: 'publishes' | 'storage'; `price`: what that one call costs ("$0.01"), where payments are on. */
export class PlanUsedError extends Error {}
/** What to tell someone at the free tier's limit (worker/meter.js reserve's `over`). */
export const limitMessage = (over) => (over === 'storage' ? 'Your free storage is full.' : 'This month’s free publishes are used up. They start again next month.');

/**
 * Publish `records` into `repo` (made if new) through fangorn.network's relay (/api/publish, worker/gateway.js), as
 * the signed-in person: their wallet signs, Fangorn pays the gas, their personal app indexes it. Metered against their
 * plan. Each file is its own call (its bytes become payload.src); rows go RELAY_ROWS at a time. → { count }
 */
// Past the free allowance, and what the balance covers, each call answers 402 with its price: `pay(res, price)` → the payment's headers (src/x402.js
// pay402), or null to stop. The call is then sent again with them, so an upload carries on where it was.
export async function relayPublish(getAccessToken, { repo, records }, onStep = () => {}, extraHeaders = {}, { pay } = {}) {
  const post = async (body, headers = {}) => fetch('/api/publish', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await getAccessToken()}`, ...extraHeaders, ...headers },
    body: JSON.stringify(body),
  });
  const send = async (body) => {
    let res = await post(body);
    if (res.status === 402) {
      const { price, over } = await res.clone().json().catch(() => ({}));
      if (!pay) throw Object.assign(new PlanUsedError(limitMessage(over)), { price, over });
      const headers = await pay(res, price);
      if (!headers) throw new Error('Cancelled.');
      res = await post(body, headers);
      if (res.status === 402) throw new Error(`The payment didn’t go through: ${await refusalOf(res) ?? 'the facilitator refused it'}.`);
    }
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `Publishing failed (${res.status}).`);
    return out;
  };
  const files = records.filter((r) => r.type === 'file'), rows = records.filter((r) => r.type !== 'file');
  let done = 0;
  for (const r of files) {
    onStep(`Uploading ${r.payload.title} (${++done} of ${files.length})…`);
    const { file, ...payload } = r.payload;
    await send({ repo, record: { ...r, payload }, file: { base64: await base64Of(file), mime: payload.mime } });
  }
  for (let i = 0; i < rows.length; i += RELAY_ROWS) {
    onStep(`Publishing rows ${i + 1}–${Math.min(i + RELAY_ROWS, rows.length)} of ${rows.length}…`);
    await send({ repo, records: rows.slice(i, i + RELAY_ROWS) });
  }
  return { count: records.length };
}

/**
 * The publisher's repos on `net` and Fangorn's listing of them.
 * `repos` is null while loading: [{ repo, net, updated, listing }], listing null until Fangorn
 * lists it (a minute or two), undefined on a network Fangorn doesn't index yet (mainnet).
 */
export function usePublisher(address, net = DEFAULT_NET) {
  const [repos, setRepos] = useState(null);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => { listings = null; setTick((n) => n + 1); }, []);

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    // Apps come after the list: each is a read from IPFS. Each repo is looked up once.
    const looked = new Set();
    const patch = (repo, p) => !cancelled && setRepos((cur) => cur?.map((r) => (r.repo === repo ? { ...r, ...p } : r)));
    const lookupApps = (rs) => {
      const todo = rs.map((r) => r.repo).filter((repo) => !looked.has(repo));
      for (const repo of todo) looked.add(repo);
      return todo.length && readApps(address, todo, net).then((apps) => {
        for (const [repo, app] of apps) patch(repo, { app });
      }, (err) => console.warn('App lookup failed:', err));
    };

    readRepos(address, [net])
      .then((rs) => {
        if (cancelled) return;
        setRepos((cur) => {
          const prev = new Map((cur ?? []).map((r) => [r.repo, r]));
          return rs.map((r) => ({ ...r, app: prev.get(r.repo)?.app ?? null }));
        });
        setError(null);
        lookupApps(rs);
      })
      .catch((err) => { if (!cancelled) { setError(err.shortMessage ?? err.message); setRepos((cur) => cur ?? []); } });
    return () => { cancelled = true; };
  }, [address, net, tick]);

  return { repos, error, refresh };
}

// #/account/data/<net>/<repo>: one of your repos, opened. Bare: your account, on `me`.
export const dataHref = (r) => (r ? `#/account/data/${r.net}/${encodeURIComponent(r.repo)}` : '#/account');
