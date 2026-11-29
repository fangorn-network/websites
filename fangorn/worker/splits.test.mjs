// Run: node worker/splits.test.mjs
import assert from 'node:assert';
import { paramsOf, splits, SCALE, PUSH_SPLIT_FACTORY, SALT } from './splits.js';

import { getAddress } from 'viem';
const OWNER = getAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'), TREASURY = getAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
const p = paramsOf(OWNER, TREASURY, 1000);
assert.deepEqual(p.recipients, [TREASURY, OWNER]); // sorted ascending
assert.deepEqual(p.allocations, [100_000n, 900_000n]);
assert.equal(p.totalAllocation, SCALE);
assert.throws(() => paramsOf(OWNER, TREASURY, 10_000), /fee/);

const calls = [];
let deployed = false;
const clients = {
  reader: {
    readContract: async (c) => { calls.push(c.functionName); assert.equal(c.address, PUSH_SPLIT_FACTORY); assert.equal(c.args[2], SALT); return ['0x5911111111111111111111111111111111111111', deployed]; },
    waitForTransactionReceipt: async () => ({ status: 'success' }),
  },
  writer: { account: { address: '0xcreator' }, writeContract: async (c) => { calls.push(c.functionName); deployed = true; return '0xmade'; } },
};
const s = splits({ treasury: TREASURY, clients });
assert.deepEqual(await s.payToFor(OWNER), { payTo: '0x5911111111111111111111111111111111111111', split: '0x5911111111111111111111111111111111111111', created: '0xmade' });
assert.deepEqual(await s.payToFor(OWNER), { payTo: '0x5911111111111111111111111111111111111111', split: '0x5911111111111111111111111111111111111111' });
assert.deepEqual(calls, ['isDeployed', 'createSplitDeterministic', 'isDeployed']);
assert.deepEqual(await s.payToFor(TREASURY.toLowerCase()), { payTo: TREASURY }); // Fangorn's own apps: no split
await assert.rejects(splits({ treasury: TREASURY, clients: { reader: { readContract: async () => ['0x1', false] }, writer: null } }).payToFor(OWNER), /SPLITS_KEY/);
console.log('splits ok');
