import assert from 'node:assert/strict';
import { prepareBulk, handleBulk } from './bulk.js';
import { grants } from './grants.js';
import { kv, storage } from './testing.mjs';

const site = 'https://fangorn.network', store = grants(kv());
const owner = { user: 'alice', address: '0xalice', wallet: 'wallet' };
const token = await store.issueGlobal(owner, 'agent', { aud: ['site'] });
const base = { repo: 'rules', file_bulk: { format: 'json-array' } };
const rows = Array.from({ length: 1859 }, (_, i) => ({ id: String(i), type: 'rule', payload: { title: null, subrules: [{ text: 'π' }] } }));

// Serialize transactions the way DO storage does, including overlapping PUTs.
async function setup(args = base, auth = token) {
  const data = storage();
  let pending = Promise.resolve();
  data.transaction = fn => pending = pending.then(() => fn(data));
  const uploads = { idFromName: id => id, get: () => ({ prepare: t => data.put('ticket', t) }) };
  const { uploadUrl } = await prepareBulk(uploads, store, site, auth, args);
  const upload = (body, send, method = 'PUT') => handleBulk(new Request(uploadUrl, { method, body }), data, { grants: store, site }, send);
  return { data, upload };
}

const own = await setup({ ...base, app: 'my-app', pin: ['ref'] });
const sent = [];
async function send(_ctx, grant, body) {
  assert.equal(grant.address, owner.address);
  assert.equal(body.repo, base.repo);
  assert.equal(body.app, 'my-app');
  assert.deepEqual(body.pin, ['ref']);
  sent.push(body.records);
  return Response.json({ txHash: 'tx' + sent.length });
}
const file = JSON.stringify({ records: rows });
const both = await Promise.all([own.upload(file, send), own.upload(file, send)]);
assert.deepEqual(both.map(r => r.status).sort(), [200, 409]);
assert.deepEqual(sent.map(b => b.length), [500, 500, 500, 359]);
assert.deepEqual(sent.flat(), rows);
const receipt = await (await own.upload(undefined, send, 'GET')).json();
assert.deepEqual(receipt, { state: 'complete', total: 1859, confirmed: 1859, repo: 'rules', transactions: ['tx1', 'tx2', 'tx3', 'tx4'] });

const bad = await setup();
for (const s of ['{', '[]', '{"records":[]}', JSON.stringify([...rows, { id: 'bad' }])]) {
  assert.equal((await bad.upload(s, send)).status, 400);
}
assert.equal((await bad.upload(' '.repeat(8 * 1024 * 1024 + 1), send)).status, 413);
assert.equal(await bad.data.get('progress'), undefined);
const ticket = await bad.data.get('ticket');
await bad.data.put('ticket', { ...ticket, expires: Date.now() - 1 });
assert.equal((await bad.upload(file, send)).status, 410);

const partial = await setup();
let calls = 0;
const refusal = await partial.upload(JSON.stringify(rows), async () => ++calls === 1 ? Response.json({ txHash: 'tx' }) : Response.json({ error: 'quota' }, { status: 402 }));
assert.equal(refusal.status, 402);
assert.equal((await refusal.json()).confirmed, 500);
assert.equal((await partial.upload(file, send)).status, 409);
assert.equal(calls, 2);
const lost = await setup();
assert.equal((await lost.upload(file, () => { throw Error('lost response'); })).status, 502);
assert.equal((await (await lost.upload(undefined, send, 'GET')).json()).state, 'unconfirmed');

const dataToken = await store.issueGlobal(owner, 'data', { aud: ['site'] });
await assert.rejects(setup(base, dataToken), { status: 403 });
const revoked = await setup({ ...base, repo: 'me' }, dataToken);
await store.revokeGlobal(owner.user, 'data');
assert.equal((await revoked.upload(file, send)).status, 401);
await assert.rejects(setup({ ...base, records: [] }), { status: 400 });
await assert.rejects(setup(base, 'bogus'), { status: 401 });
console.log('bulk publish ok');
