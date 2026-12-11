// node worker/network.test.mjs: with FANGORN_NETWORK=base, what this Worker makes, publishes and lists is on Base.
import assert from 'node:assert/strict';
import { deployedNetwork } from '@fangorn-network/westmarch/core/network';
import { setNetwork, network } from './network.js';
import { personalName, personalConfig } from './gateway.js';
import { cardFor } from './cards.js';
import { updateFor } from './grants.js';
import { apps } from './apps.js';
import { poolOf } from './pool.js';
import { fakePool } from './testing.mjs';

const ME = '0xE0d75d9ef26174E2bf2b4B7BD54c6d2DEEA9e7a8', me = ME.toLowerCase();
assert.equal(network(), 'baseSepolia');
assert.throws(() => setNetwork('bsae'), /FANGORN_NETWORK/);
assert.equal(network(), 'baseSepolia', 'a refused name changes nothing');
const testnetName = personalName(ME);
assert.match(testnetName, /-sepolia$/);

setNetwork('base');
assert.equal(personalName(ME), testnetName.replace('-sepolia', ''));
assert.equal(personalConfig(ME).network, 'base');

// What /api/sign signs: Base's chain id and DataRegistry, also with an upload worker laid over it.
const net = deployedNetwork(network(), JSON.stringify({ signedUrlWorker: 'https://storage.example.com' }));
const h = `0x${'0'.repeat(64)}`;
const t = updateFor({ address: ME, repos: ['kelp'] }, { publisher: ME, repo: 'kelp', epoch: '1', parent: h, diff: h, root: h, car: '0x' }, net);
assert.deepEqual([t.domain.chainId, t.domain.verifyingContract], [8453, '0x543D559Cf7583FE7003d4A19E26BF3A4DB75fbC8']);

// A new app: on Base, publishing, following its card repo; its card names Base's registry.
const a = apps({ pool: poolOf({ fetcher: fakePool().fetcher, token: 'admin' }), balance: async () => 0, payToFor: async () => ({ payTo: ME }), x402: { network: 'eip155:8453' } });
const made = await a.create(ME, { name: 'kelp', network: 'base', follow: [`${me}/kelp`] });
assert.deepEqual([made.name, made.config.network], ['kelp', 'base']);
assert.ok(made.config.publishPerDay > 0 && made.config.follow.includes(`${me}/kelp`));
const card = cardFor({ name: 'kelp', owner: me, config: made.config }, { site: 'https://fangorn.network', network: net });
assert.equal(card.capabilities.extensions[0].params.chainId, 8453);
assert.equal(cardFor({ name: 'kelp-sepolia', owner: me, config: { ...made.config, network: 'baseSepolia' } }, { site: 'x', network: net }), null);

setNetwork(undefined);
assert.equal(network(), 'baseSepolia');
console.log('network ok');
