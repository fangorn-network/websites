// Buying a file someone sells on Fangorn, from an agent, with the buyer's own money (the MCP `buy` tool).
//
// A seller puts a file in a repo followed by a priced app (usually a private one: the file is sealed, and the app opens it
// for whoever pays). The app sells GET /file/<publisher>/<repo>/<id> over x402 (worker/apps.js PRICED). Here:
//   1. The apps that serve the repo come from the pool (routes), so a store needs no agent card to be bought from.
//   2. Each is asked for the file. A 402 names the price; above the buyer's max_usd it stops, asking for nothing.
//   3. The buyer's own wallet signs the payment (a USDC transferWithAuthorization for exactly that price, `exact`
//      scheme): Privy, with Fangorn's signer on their embedded wallet. Fangorn holds nothing: the buyer needs USDC in
//      that wallet, and the seller is paid by the facilitator straight from it. The app settles only once it answered.
//   4. The file comes back once, opened. It's kept for DOWNLOAD_TTL under a random key (KV `purchase:<key>`), so the
//      agent hands its person a link instead of megabytes of base64: GET /api/purchases/<key>.
//
// ctx: { pool: { routes(publisher, repo), app(name, path, init) }, signer(grant) → { address, signTypedData(args) },
//        keep(key, bytes, meta, ttl), site, network? }

import { x402Client, x402HTTPClient } from '@x402/core/client';
import { ExactEvmScheme } from '@x402/evm/exact/client';

export const DOWNLOAD_TTL = 24 * 60 * 60; // seconds a purchase's download link works
export const MAX_FILE = 25 * 1024 * 1024; // KV takes 25 MiB a value

const fail = (status, message, body) => Object.assign(new Error(message), { status, ...(body && { body }) });
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** USDC base units (6 decimals) → dollars. */
const dollars = (amount) => Number(amount) / 1e6;

/** A 402 → { required, price (USD), payTo, network }, or null when it isn't a v2 x402 402. */
export function askOf(res, body) {
  const probe = new x402HTTPClient(new x402Client());
  let required;
  try { required = probe.getPaymentRequiredResponse((h) => res.headers.get(h), body); } catch { return null; }
  const a = required?.accepts?.find((x) => x.scheme === 'exact');
  if (!a) return null;
  return { required, price: dollars(a.amount ?? a.maxAmountRequired), payTo: a.payTo, network: a.network };
}

/** content-disposition → its filename, if any. */
const filenameOf = (h) => {
  const star = /filename\*=UTF-8''([^;]+)/i.exec(h ?? '')?.[1];
  if (star) { try { return decodeURIComponent(star); } catch { /* fall through */ } }
  return /filename="([^"]*)"/i.exec(h ?? '')?.[1] ?? null;
};

/** The PAYMENT-RESPONSE header, decoded: { transaction, network, payer, success }, or null. */
const receiptOf = (res) => {
  const h = res.headers.get('payment-response') ?? res.headers.get('x-payment-response');
  if (!h) return null;
  try { return JSON.parse(atob(h)); } catch { return null; }
};

const randomKey = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Buys { publisher, repo, id } for at most `max_usd`, paid by the grant's wallet. → { title, mime, bytes, price_usd,
 * download_url, expires, receipt, via }. Throws with a status and a message an agent can act on.
 */
export async function buy(ctx, grant, args) {
  const publisher = String(args?.publisher ?? ''), repo = String(args?.repo ?? ''), id = String(args?.id ?? '');
  const max = Number(args?.max_usd);
  if (!ADDRESS.test(publisher)) throw fail(400, 'publisher: the seller\'s 0x address (from the listing)');
  if (!repo || !id) throw fail(400, 'repo and id: what to buy (from the listing\'s buy.arguments)');
  if (!Number.isFinite(max) || max <= 0) throw fail(400, 'max_usd: the most the person agreed to pay, in dollars (the listing\'s price)');
  if (!grant?.wallet) throw fail(403, 'this token has no wallet to pay with: sign in at fangorn.network and connect again');

  const routes = (await ctx.pool.routes(publisher, repo)) ?? [];
  if (!routes.length) throw fail(404, `nothing on Fangorn sells ${publisher}/${repo}: check the listing's buy.arguments`);
  const path = `/file/${publisher}/${encodeURIComponent(repo)}/${id.split('/').map(encodeURIComponent).join('/')}`;

  let last = null;
  for (const route of routes) {
    const first = await ctx.pool.app(route.name, path, { method: 'GET' });
    if (first.ok) return deliver(ctx, first, { route, price: 0, receipt: null, publisher, repo, id }); // free to them (theirs, or unpriced)
    if (first.status !== 402) { last = `${route.name} answered ${first.status}: ${(await first.text().catch(() => '')).slice(0, 300)}`; continue; }

    const ask = askOf(first, await first.clone().json().catch(() => ({})));
    if (!ask) { last = `${route.name} asked for a payment this can't make`; continue; }
    if (ctx.network && ask.network !== ctx.network) { last = `${route.name} wants payment on ${ask.network}`; continue; }
    if (ask.price > max + 1e-9) throw fail(402, `it costs $${ask.price}, more than max_usd ($${max}): ask the person before paying that`, { price_usd: ask.price, max_usd: max });

    const signer = await ctx.signer(grant);
    const client = new x402HTTPClient(new x402Client().setSpendControls({ maxAmountPerPayment: max }).register('eip155:*', new ExactEvmScheme(signer)));
    const headers = client.encodePaymentSignatureHeader(await client.createPaymentPayload(ask.required));
    const paid = await ctx.pool.app(route.name, path, { method: 'GET', headers });
    if (!paid.ok) {
      const reason = (() => { try { return JSON.parse(atob(paid.headers.get('payment-required') ?? '')).error; } catch { return null; } })();
      const msg = reason === 'insufficient_funds'
        ? `not enough USDC in your Fangorn wallet (${signer.address}) on ${ask.network}: add some at ${ctx.site}/#/account and try again. Nothing was charged.`
        : `the payment didn't go through (${reason ?? `${paid.status} ${(await paid.text().catch(() => '')).slice(0, 200)}`}). Nothing was charged.`;
      throw fail(402, msg, { price_usd: ask.price, wallet: signer.address });
    }
    return deliver(ctx, paid, { route, price: ask.price, receipt: receiptOf(paid), publisher, repo, id });
  }
  throw fail(502, last ?? `couldn't buy ${publisher}/${repo}/${id}`);
}

async function deliver(ctx, res, { route, price, receipt, publisher, repo, id }) {
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_FILE) throw fail(502, `the file is ${bytes.length} bytes, over what a download link holds (${MAX_FILE})`);
  const mime = res.headers.get('content-type') ?? 'application/octet-stream';
  const title = filenameOf(res.headers.get('content-disposition')) ?? id;
  const key = randomKey();
  await ctx.keep(key, bytes, { mime, title, publisher, repo, id }, DOWNLOAD_TTL);
  return {
    title, mime, bytes: bytes.length, price_usd: price,
    download_url: `${ctx.site}/api/purchases/${key}`,
    expires: new Date(Date.now() + DOWNLOAD_TTL * 1000).toISOString(),
    receipt, via: { app: route.name, publisher, repo, id },
  };
}

/** KV-backed keep/serve for purchases. `kv`: a KV namespace. */
export function purchases(kv) {
  return {
    keep: (key, bytes, meta, ttl) => kv.put(`purchase:${key}`, bytes, { expirationTtl: ttl, metadata: meta }),
    /** GET /api/purchases/<key> → the file, as an attachment, or a 404 once it's gone. */
    async serve(key) {
      if (!/^[0-9a-f]{48}$/.test(key)) return null;
      const { value, metadata } = await kv.getWithMetadata(`purchase:${key}`, { type: 'arrayBuffer' });
      if (!value) return null;
      const name = String(metadata?.title ?? 'download').replace(/[^\x20-\x7e]|["\\]/g, '_').slice(0, 200);
      return new Response(value, { headers: {
        'content-type': metadata?.mime ?? 'application/octet-stream', 'content-length': String(value.byteLength),
        'content-disposition': `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(String(metadata?.title ?? 'download').slice(0, 200))}`,
        'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'private, no-store',
        'access-control-allow-origin': '*',
      } });
    },
  };
}
