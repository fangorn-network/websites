// A capability URL authorizes one upload to one repo. Only the parent grant's hash is stored.
import { authorizePublisher, authorizeRepos, publish } from './gateway.js';
import { forAudience, grantRef, SITE_AUD } from './grants.js';

const MAX_BYTES = 8 * 1024 * 1024;
const ROWS = 500; // westmarch MAX_RECORDS per commit
const fail = (status, message) => Object.assign(new Error(message), { status });
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
export const uploadStub = (uploads, id) => uploads.get(uploads.idFromName(id));

export async function prepareBulk(uploads, grants, site, token, args) {
  const { repo, file_bulk, app, pin, ...extra } = args;
  if (typeof repo !== 'string' || !repo.trim() || file_bulk?.format !== 'json-array' ||
      Object.keys(file_bulk).length !== 1 || Object.keys(extra).length ||
      (app !== undefined && typeof app !== 'string') ||
      (pin !== undefined && !(Array.isArray(pin) && pin.every(k => typeof k === 'string')))) {
    throw fail(400, 'use repo, file_bulk: { format: "json-array" }, and optional app or pin');
  }
  const parent = await grants.ofFor(token, SITE_AUD);
  authorizePublisher(parent, site);
  authorizeRepos(parent, [repo], site);
  const id = crypto.randomUUID(), expires = Date.now() + 15 * 60 * 1000;
  await uploadStub(uploads, id).prepare({ repo, app, pin, hash: await grantRef(token), expires });
  return { uploadUrl: site + '/api/publish-uploads/' + id, method: 'PUT', expires: new Date(expires).toISOString(),
    instructions: 'PUT the local JSON file as the raw request body. GET this URL to check progress. Keep the URL private.' };
}

async function recordsOf(req) {
  const tooLarge = () => fail(413, 'dataset exceeds 8 MiB');
  if (Number(req.headers.get('content-length')) > MAX_BYTES) throw tooLarge();
  const reader = req.body?.getReader();
  if (!reader) throw fail(400, 'send a JSON dataset');
  const decoder = new TextDecoder('utf-8', { fatal: true }), parts = [];
  let size = 0, data;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) { await reader.cancel(); throw tooLarge(); }
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
    data = JSON.parse(parts.join(''));
  } catch (e) {
    throw e.status ? e : fail(400, 'expected a UTF-8 JSON dataset');
  }
  const records = Array.isArray(data) ? data : data?.records;
  if (!Array.isArray(records) || !records.length) throw fail(400, 'expected a nonempty record array or {"records":[...]}');
  for (const [i, r] of records.entries()) {
    if (typeof r?.id !== 'string' || !r.id || typeof r.type !== 'string' || !r.type ||
        (r.payload !== undefined && (!r.payload || typeof r.payload !== 'object' || Array.isArray(r.payload)))) {
      throw fail(400, 'invalid record at array index ' + i + ': expected id, type, and optional object payload');
    }
  }
  return records;
}

export async function handleBulk(req, storage, gateway, send = publish) {
  const ticket = await storage.get('ticket');
  if (!ticket) return reply({ error: 'unknown upload' }, 404);
  const prior = await storage.get('progress');
  if (req.method === 'GET') return reply(prior ?? { state: Date.now() < ticket.expires ? 'ready' : 'expired', confirmed: 0 });
  if (req.method !== 'PUT') return reply({ error: 'use PUT to upload or GET for status' }, 405);
  if (prior) return reply(prior, 409);
  const { repo, app, pin, hash, expires } = ticket;
  const grant = async () => {
    const g = await gateway.grants.ofHash(hash);
    authorizePublisher(g && forAudience(g, SITE_AUD) ? g : null, gateway.site);
    authorizeRepos(g, [repo], gateway.site);
    return g;
  };
  let progress;
  try {
    if (Date.now() >= expires) throw fail(410, 'upload expired');
    await grant();
    const records = await recordsOf(req);
    const initial = { state: 'publishing', repo, confirmed: 0, total: records.length, transactions: [] };
    const claimed = await storage.transaction(async tx => {
      if (await tx.get('progress')) return false;
      if (Date.now() >= expires) throw fail(410, 'upload expired');
      await tx.put('progress', initial);
      return true;
    });
    if (!claimed) return reply(await storage.get('progress'), 409);
    progress = initial;
    // The upload URL and caller headers must never be forwarded as publish credentials or payment.
    const inner = new Request(new URL('/api/publish', req.url), { method: 'POST' });
    while (progress.confirmed < records.length) {
      const batch = records.slice(progress.confirmed, progress.confirmed + ROWS);
      const res = await send(gateway, await grant(), { repo, app, pin, records: batch }, inner);
      const out = await res.json();
      if (!res.ok) throw fail(res.status, out.error ?? 'publish refused');
      if (!out.txHash) throw fail(502, 'missing transaction receipt');
      progress.confirmed += batch.length;
      progress.transactions.push(out.txHash);
      if (progress.confirmed === records.length) progress.state = 'complete';
      await storage.put('progress', progress);
    }
    return reply(progress);
  } catch (e) {
    const status = e.status ?? 502;
    if (!progress) return reply({ error: e.message }, status);
    progress.state = status >= 500 ? 'unconfirmed' : 'stopped';
    progress.error = e.message;
    await storage.put('progress', progress);
    return reply(progress, status);
  }
}
