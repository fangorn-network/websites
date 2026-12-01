// Run: node worker/mcp.test.mjs
// /mcp (worker/mcp.js): the registry's tools plus publish, whoami and usage; ours need the Fangorn token; a publish
// past the plan comes back with the x402 requirements; everything else goes to the registry untouched.
import assert from 'node:assert';
import { mcp, TOOLS } from './mcp.js';

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const forwarded = [];
const registry = async (req) => {
  const msg = await req.json(); forwarded.push(msg.method === 'tools/call' ? msg.params.name : msg.method);
  if (msg.method === 'tools/list') return json({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'find' }, { name: 'read' }] } });
  if (msg.method === 'initialize') return json({ jsonrpc: '2.0', id: msg.id, result: { instructions: 'An index of repos.' } });
  return json({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'found' }] } });
};
const published = [];
let next = () => json({ cids: { a: 'bafy' }, txHash: '0xt', via: { app: 'u-x' } });
const ctx = {
  registry, json,
  publish: async (token, body, req) => { published.push({ token, body, payment: req.headers.get('payment-signature') }); return next(); },
  me: async (token) => ({ address: '0xme', plan: 'free', paidThrough: null, month: '2026-11', usage: { commits: 3 }, limits: { commits: 1000 }, payments: [], apps: [{ name: 'u-x', mcp: 'https://m', config: { follow: ['0xme/*'], paused: false } }] }),
};
const rpc = async (method, params, token) => (await (await mcp(new Request('https://fangorn.network/mcp', { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }) }), ctx)).json());

assert.deepEqual((await rpc('tools/list')).result.tools.map((t) => t.name), ['find', 'read', ...TOOLS.map((t) => t.name)]);
assert.match((await rpc('initialize', {})).result.instructions, /^An index of repos\. To publish/);
assert.equal((await rpc('tools/call', { name: 'find', arguments: { query: 'x' } })).result.content[0].text, 'found');
assert.deepEqual(forwarded, ['tools/list', 'initialize', 'find']);

// ours: the token, or a clear error
let r = await rpc('tools/call', { name: 'publish', arguments: { repo: 'notes', record: { id: 'a', type: 'note' } } });
assert.equal(r.result.isError, true);
assert.match(r.result.content[0].text, /Fangorn token/);
r = await rpc('tools/call', { name: 'publish', arguments: { repo: 'notes', record: { id: 'a', type: 'note' } } }, 'fgn_g_t');
assert.deepEqual(JSON.parse(r.result.content[0].text), { cids: { a: 'bafy' }, txHash: '0xt', via: { app: 'u-x' } });
assert.deepEqual(published[0], { token: 'fgn_g_t', body: { repo: 'notes', record: { id: 'a', type: 'note' } }, payment: null });
assert.equal(JSON.parse((await rpc('tools/call', { name: 'whoami' }, 'fgn_g_t')).result.content[0].text).apps[0].mcp, 'https://m');
assert.equal(JSON.parse((await rpc('tools/call', { name: 'usage' }, 'fgn_g_t')).result.content[0].text).usage.commits, 3);

// past the plan: isError with what to pay; again with `payment`, it's sent as the header
next = () => new Response(JSON.stringify({ error: 'pay $0.01', price: '$0.01' }), { status: 402, headers: { 'payment-required': btoa(JSON.stringify({ x402Version: 2, accepts: [{ amount: '10000' }] })) } });
r = await rpc('tools/call', { name: 'publish', arguments: { repo: 'notes', record: { id: 'b', type: 'note' } } }, 'fgn_g_t');
assert.equal(r.result.isError, true);
assert.deepEqual(JSON.parse(r.result.content[0].text).paymentRequired.accepts, [{ amount: '10000' }]);
next = () => json({ txHash: '0xpaid' });
await rpc('tools/call', { name: 'publish', arguments: { repo: 'notes', record: { id: 'b', type: 'note' }, payment: 'sig' } }, 'fgn_g_t');
assert.equal(published.at(-1).payment, 'sig');
assert.equal(published.at(-1).body.payment, undefined);
console.log('mcp ok');
