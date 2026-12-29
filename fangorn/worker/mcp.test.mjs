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
  me: async (token) => ({ address: '0xme', month: '2026-11', usage: { commits: 3 }, limits: { commits: 1000 }, usdc: 4.5, owed: 0.02, limit: 1, payments: [], apps: [{ name: 'u-x', mcp: 'https://m', config: { follow: ['0xme/*'], paused: false } }] }),
};
const personal = [];
ctx.personal = async (token, tool, args) => { personal.push({ token, tool, args }); return { content: [{ type: 'text', text: JSON.stringify({ tool }) }] }; };
const rpc = async (method, params, token) => (await (await mcp(new Request('https://fangorn.network/mcp', { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params }) }), ctx)).json());

const listed = (await rpc('tools/list')).result.tools;
assert.equal(listed.find(t => t.name === 'find').securitySchemes[0].type, 'noauth');
assert.deepEqual(listed.find(t => t.name === 'whoami').securitySchemes, [{ type: 'oauth2', scopes: ['fangorn'] }]);
assert.deepEqual(listed.map((t) => t.name), ['find', 'read', ...TOOLS.map((t) => t.name)]);
assert.match((await rpc('initialize', {})).result.instructions, /^An index of repos\. With the person's Fangorn token/);
assert.equal((await rpc('tools/call', { name: 'find', arguments: { query: 'x' } })).result.content[0].text, 'found');
assert.deepEqual(forwarded, ['tools/list', 'initialize', 'find']);

// ours: the token, or a clear error
let r = await rpc('tools/call', { name: 'publish', arguments: { repo: 'notes', record: { id: 'a', type: 'note' } } });
assert.equal(r.result.isError, true);
assert.match(r.result.content[0].text, /Fangorn token/);
ctx.site = 'https://sepolia.fangorn.network';
assert.match((await rpc('tools/call', { name: 'whoami' })).result.content[0].text, /codex mcp login fangorn-sepolia/);
delete ctx.site;
r = await rpc('tools/call', { name: 'publish', arguments: { repo: 'notes', record: { id: 'a', type: 'note' } } }, 'fgn_g_t');
assert.deepEqual(JSON.parse(r.result.content[0].text), { cids: { a: 'bafy' }, txHash: '0xt', via: { app: 'u-x' } });
assert.deepEqual(published[0], { token: 'fgn_g_t', body: { repo: 'notes', record: { id: 'a', type: 'note' } }, payment: null });
assert.equal(JSON.parse((await rpc('tools/call', { name: 'whoami' }, 'fgn_g_t')).result.content[0].text).apps[0].mcp, 'https://m');
const usage = JSON.parse((await rpc('tools/call', { name: 'usage' }, 'fgn_g_t')).result.content[0].text);
assert.deepEqual([usage.usage.commits, usage.wallet_usdc, usage.owed, usage.monthly_limit, 'balance' in usage], [3, 4.5, 0.02, 1, false]);

// my_search / my_get: their personal app's own tools, with their token, me pinned for get
r = await rpc('tools/call', { name: 'my_search', arguments: { query: 'receipt' } });
assert.match(r.result.content[0].text, /Fangorn token/);
assert.equal(personal.length, 0);
r = await rpc('tools/call', { name: 'my_search', arguments: { query: ' receipt from may ', k: 3, type: 'file', extra: 'dropped' } }, 'fgn_g_t');
assert.deepEqual(personal.at(-1), { token: 'fgn_g_t', tool: 'search', args: { query: 'receipt from may', type: 'file', k: 3 } });
assert.deepEqual(JSON.parse(r.result.content[0].text), { tool: 'search' });
r = await rpc('tools/call', { name: 'my_get', arguments: { id: 'k1', publisher: '0xsomeoneelse', repo: 'theirs' } }, 'fgn_g_t');
assert.deepEqual(personal.at(-1), { token: 'fgn_g_t', tool: 'get', args: { id: 'k1', repo: 'theirs' } }, 'the id and the repo go through: whose is fixed (worker/mine.js personalCall)');
for (const [name, a] of [['my_search', {}], ['my_search', { query: '  ' }], ['my_get', {}], ['my_get', { id: 3 }]]) {
  const n = personal.length;
  assert.equal((await rpc('tools/call', { name, arguments: a }, 'fgn_g_t')).result.isError, true, name);
  assert.equal(personal.length, n);
}
ctx.personal = async () => { throw Object.assign(new Error('not a Fangorn token for fangorn.network'), { status: 401 }); };
r = await rpc('tools/call', { name: 'my_get', arguments: { id: 'k1' } }, 'fgn_g_t');
assert.equal(r.result.isError, true);
assert.match(r.result.content[0].text, /not a Fangorn token/);

// app tools: to ctx.appTool with the token; refusals come back as errors
const appCalls = [];
ctx.appTool = async (token, tool, args) => { appCalls.push({ token, tool, args }); if (tool === 'remove_app') throw Object.assign(new Error("this token can't manage or pay for apps"), { status: 403 }); return { name: 'kelp-sepolia' }; };
r = await rpc('tools/call', { name: 'create_app', arguments: { name: 'Kelp', follow: ['kelp'] } });
assert.match(r.result.content[0].text, /Fangorn token/);
assert.equal(appCalls.length, 0);
r = await rpc('tools/call', { name: 'create_app', arguments: { name: 'Kelp', follow: ['kelp'] } }, 'fgn_g_t');
assert.deepEqual(appCalls[0], { token: 'fgn_g_t', tool: 'create_app', args: { name: 'Kelp', follow: ['kelp'] } });
assert.deepEqual(JSON.parse(r.result.content[0].text), { name: 'kelp-sepolia' });
r = await rpc('tools/call', { name: 'remove_app', arguments: { app: 'kelp-sepolia' } }, 'fgn_g_t');
assert.equal(r.result.isError, true);
assert.match(r.result.content[0].text, /manage or pay for apps/);
assert.ok(['create_app', 'update_app', 'remove_app'].every((n) => TOOLS.some((t) => t.name === n)));

// past the plan: isError with what to pay; again with `payment`, it's sent as the header
next = () => new Response(JSON.stringify({ error: 'pay $0.01', price: '$0.01' }), { status: 402, headers: { 'payment-required': btoa(JSON.stringify({ x402Version: 2, accepts: [{ amount: '10000' }] })) } });
r = await rpc('tools/call', { name: 'publish', arguments: { repo: 'notes', record: { id: 'b', type: 'note' } } }, 'fgn_g_t');
assert.equal(r.result.isError, true);
assert.deepEqual(JSON.parse(r.result.content[0].text).paymentRequired.accepts, [{ amount: '10000' }]);
next = () => json({ txHash: '0xpaid' });
await rpc('tools/call', { name: 'publish', arguments: { repo: 'notes', record: { id: 'b', type: 'note' }, payment: 'sig' } }, 'fgn_g_t');
assert.equal(published.at(-1).payment, 'sig');
assert.equal(published.at(-1).body.payment, undefined);
// delete and delete_repo: a publish that deletes, through the same gateway
r = await rpc('tools/call', { name: 'delete', arguments: { repo: 'notes', ids: ['a', 'b'], records: [{ id: 'x', type: 'y' }] } }, 'fgn_g_t');
assert.deepEqual(published.at(-1).body, { repo: 'notes', deletes: ['a', 'b'] }, 'only the delete is sent on');
r = await rpc('tools/call', { name: 'delete_repo', arguments: { repo: 'notes', app: 'kelp-sepolia' } }, 'fgn_g_t');
assert.deepEqual(published.at(-1).body, { repo: 'notes', app: 'kelp-sepolia', replace: true });
const sentSoFar = published.length;
for (const args of [{ repo: 'notes' }, { repo: 'notes', ids: [] }, { ids: ['a'] }, { repo: 'notes', ids: [1] }]) {
  r = await rpc('tools/call', { name: 'delete', arguments: args }, 'fgn_g_t');
  assert.equal(r.result.isError, true, JSON.stringify(args));
}
assert.equal(published.length, sentSoFar, 'a bad delete publishes nothing');
r = await rpc('tools/call', { name: 'delete_repo', arguments: { repo: 'notes' } });
assert.match(r.result.content[0].text, /Fangorn token/);

// buy: listed, needs the token, goes to ctx.buy with the arguments as given; its refusal comes back as a tool error
{
  const bought = [];
  ctx.buy = async (token, args) => { bought.push({ token, args }); if (args.max_usd < 1) throw Object.assign(new Error('it costs $1.5, more than max_usd ($0.5)'), { status: 402, body: { price_usd: 1.5 } }); return { download_url: 'https://fangorn.network/api/purchases/k' }; };
  assert.ok(TOOLS.some((t) => t.name === 'buy'));
  const a = { publisher: '0x' + 'ab'.repeat(20), repo: 'r', id: 'x', max_usd: 1.5 };
  assert.match((await rpc('tools/call', { name: 'buy', arguments: a })).result.content[0].text, /Fangorn token/);
  assert.equal(JSON.parse((await rpc('tools/call', { name: 'buy', arguments: a }, 'fgn_g_t')).result.content[0].text).download_url, 'https://fangorn.network/api/purchases/k');
  const no = (await rpc('tools/call', { name: 'buy', arguments: { ...a, max_usd: 0.5 } }, 'fgn_g_t')).result;
  assert.equal(no.isError, true);
  assert.deepEqual(JSON.parse(no.content[0].text), { error: 'it costs $1.5, more than max_usd ($0.5)', price_usd: 1.5 });
  assert.deepEqual(bought.map((b) => b.args.max_usd), [1.5, 0.5]);
}

console.log('mcp ok');

// create_repo: a private repo beside `me`, made through the gateway with their token; the name is trimmed and lowercased
{
  const asked = [];
  ctx.createRepo = async (token, name) => { asked.push([token, name]); return ['me', name]; };
  const out = await rpc('tools/call', { name: 'create_repo', arguments: { name: ' Recipes ' } }, 'fgn_g_t');
  assert.deepEqual([asked, JSON.parse(out.result.content[0].text)], [[['fgn_g_t', 'recipes']], { privateRepos: ['me', 'recipes'] }]);
  assert.equal((await rpc('tools/call', { name: 'create_repo', arguments: { name: 'x' } })).result.isError, true, 'needs the token');
  console.log('mcp create_repo ok');
}
