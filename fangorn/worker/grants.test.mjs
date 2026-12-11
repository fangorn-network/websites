// Run: node worker/grants.test.mjs
// Grants: issued per person per app, kept hashed, a new one revokes the old, capped per day; and /api/sign's check
// signs only an Update to a granted repo, by the grant's address, on Fangorn's own domain.
import assert from 'node:assert';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { recoverTypedDataAddress } from 'viem';
import { BaseSepoliaConfig } from '@fangorn-network/sdk/lib/config.js';
import { grants, appOf, reposOf, updateFor, sha256, PER_DAY, covers, perDayOf, MAX_PER_DAY } from './grants.js';

const kv = new Map(), KV = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => void kv.set(k, v), delete: async (k) => void kv.delete(k) };
const store = grants(KV), alice = privateKeyToAccount(generatePrivateKey());
const who = { address: alice.address, wallet: 'w1', user: 'did:privy:alice' };

assert.equal(appOf('https://store.example/x?y'), 'https://store.example');
assert.throws(() => appOf('javascript:alert(1)'), /http/);
assert.deepEqual(reposOf('arcade, notes,arcade'), ['arcade', 'notes']);
assert.throws(() => reposOf(''), /repo/);
assert.throws(() => reposOf(['../x']), /repo/);
// Prefixes: an app that makes repos as it goes (one per stream) names them once.
assert.deepEqual(reposOf('lb-*,notes'), ['lb-*', 'notes']);
assert.throws(() => reposOf('*'), /repo/, 'no grant covers every repo');
assert.throws(() => reposOf('lb*x'), /repo/, '* only at the end');
assert.ok(covers(['lb-*'], 'lb-storms') && covers(['notes'], 'notes'));
assert.ok(!covers(['lb-*'], 'lb') && !covers(['lb-*'], 'notes') && !covers(['lb-*'], 'lb-*') && !covers(['notes'], 'notes2'));
assert.equal(perDayOf(undefined), PER_DAY);
assert.equal(perDayOf('5000'), 5000);
assert.throws(() => perDayOf(MAX_PER_DAY + 1), /perDay/);
assert.throws(() => perDayOf(1.5), /perDay/);

const first = await store.issue(who, 'https://store.example', ['arcade']);
const token = await store.issue(who, 'https://store.example', ['arcade']);
assert.equal(await store.of(first), null, 'a new grant for the same app revokes the old');
assert.equal((await store.of(token)).address, alice.address);
assert.ok(![...kv.keys(), ...kv.values()].some((x) => x.includes(token)), 'only the hash is kept');
assert.ok(kv.has(`grant:${await sha256(token)}`));
const other = await store.issue(who, 'https://other.example', ['notes']);
assert.ok(await store.of(other), 'grants for different apps live side by side');
await store.revoke(who.user, 'https://other.example');
assert.equal(await store.of(other), null);

const g = await store.of(token), H = (b) => '0x' + b.repeat(32);
const message = { publisher: alice.address, repo: 'arcade', epoch: '490000', parent: H('00'), diff: H('22'), root: H('11'), car: '0x0155' };
const typed = updateFor(g, message, BaseSepoliaConfig);
assert.equal(typed.domain.verifyingContract, BaseSepoliaConfig.dataRegistryContractAddress, "Fangorn's registry, whatever the caller says");
assert.equal(typed.domain.chainId, 84532);
const signature = await alice.signTypedData(typed);
assert.equal(await recoverTypedDataAddress({ ...typed, signature }), alice.address, 'what it builds signs and recovers');
assert.throws(() => updateFor(g, { ...message, repo: 'notes' }), /doesn't cover/);
assert.throws(() => updateFor(g, { ...message, publisher: privateKeyToAccount(generatePrivateKey()).address }), /address/);
assert.throws(() => updateFor(g, { ...message, root: '0x12' }), /32 bytes/);
assert.throws(() => updateFor(g, { ...message, epoch: '-1' }), /epoch/);

for (let i = 0; i < PER_DAY; i++) await store.spend(token, await store.of(token));
await assert.rejects(store.spend(token, await store.of(token)), /a day/);

// A grant with its own cap, over a prefix, spent in batches.
const streams = await store.issue(who, 'https://logbook.example', ['lb-*'], 120);
const sg = await store.of(streams);
assert.equal(sg.perDay, 120);
assert.equal(updateFor(sg, { ...message, repo: 'lb-storms' }, BaseSepoliaConfig).message.repo, 'lb-storms');
assert.throws(() => updateFor(sg, { ...message, repo: 'arcade' }, BaseSepoliaConfig), /doesn't cover/);
await store.spend(streams, sg, 100);
await assert.rejects(store.spend(streams, await store.of(streams), 21), /120 signatures a day/, 'a batch that would pass the cap is refused whole');
await store.spend(streams, await store.of(streams), 20);
await assert.rejects(store.spend(streams, await store.of(streams)), /a day/);
console.log('ok: grants');

// Global and derived grants.
{
  const kv = (() => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); }, m }; })();
  const { grants: G, updateFor: U } = await import('./grants.js');
  const store = G(kv), who = { address: '0xAbC0000000000000000000000000000000000001', wallet: 'w1', user: 'u1' };
  const g1 = await store.issueGlobal(who), g2 = await store.issueGlobal(who);
  assert.match(g2, /^fgn_g_/);
  assert.equal(await store.of(g1), null); // the new one revokes the old
  const global = await store.of(g2);
  assert.equal(global.kind, 'global');
  const msg = { publisher: who.address, repo: 'notes', epoch: '1', parent: '0x' + '0'.repeat(64), diff: '0x' + '1'.repeat(64), root: '0x' + '2'.repeat(64), car: '0x' };
  assert.throws(() => U(global, msg, { chain: { id: 84532 }, dataRegistryContractAddress: '0x' + '3'.repeat(40) }), /signs nothing/);
  const d = await store.derive(global, 'https://x.fangorn.network', ['notes'], 1);
  const derived = await store.of(d);
  assert.deepEqual([derived.kind, derived.repos, derived.perDay, derived.address], ['derived', ['notes'], 1, who.address]);
  assert.ok(U(derived, msg, { chain: { id: 84532 }, dataRegistryContractAddress: '0x' + '3'.repeat(40) }));
  await assert.rejects(store.derive(derived, 'x', ['notes'], 1), /only a Fangorn token/);
  await store.spend(d, derived, 1);
  await assert.rejects(store.spend(d, await store.of(d), 1), /1 signatures a day/);
  // expired
  const e = await store.derive(global, 'x', ['notes'], 1, -1);
  assert.equal(await store.of(e), null);
  await store.drop(d);
  assert.equal(await store.of(d), null);
  await store.revokeGlobal('u1');
  assert.equal(await store.of(g2), null);
  console.log('ok: global and derived grants');

  // Scopes: two presets, one live token each; a token from before scopes is a full agent
  const { scopesOf, allows, SCOPES } = await import('./grants.js');
  const agent = await store.issueGlobal(who, 'agent'), data = await store.issueGlobal(who, 'data');
  assert.deepEqual(scopesOf(await store.of(agent)), ['me', 'publish', 'apps']);
  assert.deepEqual(scopesOf(await store.of(data)), ['me']);
  assert.ok(allows(await store.of(data), 'me') && !allows(await store.of(data), 'apps'));
  const data2 = await store.issueGlobal(who, 'data');
  assert.equal(await store.of(data), null, 'a new data token replaces the old one');
  assert.ok(await store.of(agent), "but not the agent's");
  await assert.rejects(store.issueGlobal(who, 'root'), /preset/);
  assert.deepEqual(scopesOf({ kind: 'global', address: who.address }), SCOPES); // before scopes, or a signed-in session
  assert.deepEqual(scopesOf({ address: who.address, app: 'https://x', repos: ['a'] }), []); // an app's grant: none
  await store.revokeGlobal('u1', 'data');
  assert.equal(await store.of(data2), null);
  assert.ok(await store.of(agent));
  await store.revokeGlobal('u1');
  assert.equal(await store.of(agent), null);
  console.log('ok: token scopes');
}

// Audiences and named tokens (westmarch docs/SECURITY_AUDIT.md H1).
{
  const m = new Map(), kv = { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } };
  const { grants: G, forAudience, tokenName, SITE_AUD, MAX_NAMED } = await import('./grants.js');
  const store = G(kv), who = { address: '0xAbC0000000000000000000000000000000000002', wallet: 'w2', user: 'u2' };
  const aud = [SITE_AUD, 'pool:u-abc'];

  // A token is good only for its audience; one with none recorded (from before audiences) is good anywhere.
  const t = await store.issueGlobal(who, 'data', { aud });
  assert.deepEqual((await store.of(t)).aud, aud);
  assert.ok(await store.ofFor(t, SITE_AUD));
  assert.ok(await store.ofFor(t, 'pool:u-abc'));
  assert.equal(await store.ofFor(t, 'pool:shop'), null);
  assert.equal(await store.ofFor(t, 'https://evil.example'), null);
  const old = await store.issueGlobal(who, 'agent');
  assert.ok(await store.ofFor(old, 'pool:anything'));
  assert.ok(forAudience({ app: 'https://x', repos: ['a'] }, SITE_AUD)); // an app's grant has no aud: unaffected
  await assert.rejects(store.issueGlobal(who, 'data', { aud: [] }), /aud/);
  await assert.rejects(store.issueGlobal(who, 'data', { aud: 'site' }), /aud/);
  await assert.rejects(store.issueGlobal(who, 'data', { aud: [''] }), /aud/);

  // Named tokens: several at once, each revoked on its own, never replacing another.
  const laptop = await store.issueGlobal(who, 'data', { aud, name: '  Claude Code · laptop ' });
  const cursor = await store.issueGlobal(who, 'data', { aud, name: 'Cursor' });
  assert.ok(await store.of(laptop) && await store.of(cursor), 'a second named token leaves the first working');
  assert.ok(await store.of(t), "and leaves the preset's token alone");
  const listed = await store.listGlobal('u2');
  assert.deepEqual(listed.filter((x) => !x.legacy).map((x) => [x.name, x.preset]), [['Claude Code · laptop', 'data'], ['Cursor', 'data']]);
  assert.deepEqual(listed.filter((x) => x.legacy).map((x) => x.id).sort(), ['preset:agent', 'preset:data']);
  assert.ok(listed.every((x) => !('hash' in x)), 'the list never carries a hash');
  assert.ok(!JSON.stringify(listed).includes(laptop), 'nor a token');
  const laptopId = listed.find((x) => x.name.startsWith('Claude')).id;
  await store.revokeNamed('u2', laptopId);
  assert.equal(await store.of(laptop), null);
  assert.ok(await store.of(cursor), 'revoking one leaves the other');
  await assert.rejects(store.revokeNamed('u2', laptopId), /no such token/);
  await assert.rejects(store.revokeNamed('u2', 'nope'), /no such token/);
  await store.revokeNamed('u2', 'preset:data');
  assert.equal(await store.of(t), null);

  // A named token that fell out of its owner's list (a race) doesn't work: it fails closed.
  const orphan = await store.issueGlobal(who, 'data', { aud, name: 'orphan' });
  m.set('user:u2:tokens', JSON.stringify((await store.named('u2')).filter((x) => x.name !== 'orphan')));
  assert.equal(await store.of(orphan), null);
  // Nor does one another person's list happens to name (the list is per user, the grant names its user).
  const other = { address: '0xAbC0000000000000000000000000000000000003', wallet: 'w3', user: 'u3' };
  const theirs = await store.issueGlobal(other, 'data', { name: 'mine' });
  m.set('user:u2:tokens', JSON.stringify([...(await store.named('u2')), ...(await store.named('u3'))]));
  m.delete('user:u3:tokens');
  assert.equal(await store.of(theirs), null, "a token is checked against its own user's list only");

  // Names are checked; the cap holds; revoking everything takes named tokens too.
  assert.equal(tokenName('  x '), 'x');
  assert.throws(() => tokenName(''), /name/);
  assert.throws(() => tokenName('a'.repeat(61)), /name/);
  assert.throws(() => tokenName('bad\nname'), /name/);
  assert.throws(() => tokenName(42), /name/);
  m.delete('user:u2:tokens');
  const many = [];
  for (let i = 0; i < MAX_NAMED; i++) many.push(await store.issueGlobal(who, 'data', { name: `agent ${i}` }));
  await assert.rejects(store.issueGlobal(who, 'data', { name: 'one too many' }), new RegExp(`${MAX_NAMED} tokens`));
  await store.revokeGlobal('u2');
  for (const tok of [...many, cursor, old]) assert.equal(await store.of(tok), null);
  assert.deepEqual(await store.listGlobal('u2'), []);
  console.log('ok: audiences and named tokens');
}

// GET /api/grant's answer, by audience.
{
  const { grantView, PER_DAY } = await import('./grants.js');
  const A = '0xAbC0000000000000000000000000000000000004';
  const bound = { kind: 'global', address: A, scopes: ['me'], aud: ['site', 'pool:u-abc'] };
  assert.equal(grantView(null, 'pool:u-abc').status, 401);
  assert.deepEqual(grantView(bound, 'pool:u-abc'), { status: 200, body: { address: A, kind: 'global', scopes: ['me'], aud: ['site', 'pool:u-abc'], app: null, repos: [], perDay: 0 } });
  assert.equal(grantView(bound, 'pool:shop').status, 401, 'another app');
  assert.equal(grantView(bound, null).status, 401, 'an app that does not say who it is');
  // an app its holder owns (the site asked the pool): good there too, and the audience says so (westmarch checks it again)
  assert.deepEqual(grantView(bound, 'pool:diary-sepolia', { owned: true }).body.aud, ['site', 'pool:u-abc', 'pool:diary-sepolia']);
  assert.equal(grantView(bound, '').status, 401);
  const old = { kind: 'global', address: A };
  assert.equal(grantView(old, null).status, 200, 'a token from before audiences answers as before');
  assert.equal(grantView(old, 'pool:anything').status, 200);
  assert.deepEqual(grantView({ address: A, app: 'https://x', repos: ['a'] }, null).body, { address: A, app: 'https://x', repos: ['a'], perDay: PER_DAY });
  console.log('ok: /api/grant by audience');
}
