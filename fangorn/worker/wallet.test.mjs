// Run: node worker/wallet.test.mjs
// Collecting what someone owes from their wallet (worker/wallet.js): their wallet signs exactly that, once. The paywall,
// the x402 client and the signature are the real ones; the facilitator and the chain are fakes.
import assert from 'node:assert';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { collect } from './wallet.js';
import { meter } from './meter.js';
import { priced } from './x402.js';
import { storage, fakeFacilitator } from './testing.mjs';

const NET = 'eip155:8453', PAY_TO = '0x000000000000000000000000000000000000dEaD';

/** A meter as its Durable Object runs it: one call at a time (input gates), so calls from two passes don't interleave. */
const oneAtATime = (m) => {
  let last = Promise.resolve();
  return new Proxy(m, { get: (t, k) => (...a) => (last = last.catch(() => {}).then(() => t[k](...a))) });
};

/** Someone who owes `owed`, with `usdc` in the wallet. */
async function someone({ owed = 0.25, limit = 5, usdc = 1.02 } = {}) {
  const account = privateKeyToAccount(generatePrivateKey()), s = storage(), m = oneAtATime(meter(s)), fac = fakeFacilitator(NET), used = new Set();
  await s.put('balance', -owed);
  if (limit != null) await m.setLimit(limit);
  const wall = priced('POST /api/usage', { payTo: PAY_TO, network: NET, facilitatorClient: fac });
  const w = { m, s, fac, used, address: account.address, usdc, signed: 0, at: Date.now() };
  w.ctx = {
    meterOf: () => m, site: 'https://fangorn.network', network: NET, now: () => w.at, charge: (...a) => wall.charge(...a),
    signerOf: async () => ({ address: account.address, signTypedData: (d) => { w.signed++; w.message = d.message; return account.signTypedData(d); } }),
    usdcOf: async () => w.usdc, nonceUsed: async (_a, n) => used.has(n),
  };
  w.collect = () => collect(w.ctx, account.address);
  w.owed = async () => (await m.account()).owed;
  return w;
}

{ // a dollar in the wallet and no balance anywhere: it pays exactly what's owed, to Fangorn, once
  const w = await someone();
  assert.deepEqual(await w.collect(), { status: 'ok', paid: 0.25 });
  assert.deepEqual([w.fac.settled.length, w.fac.settled[0].amount, w.fac.settled[0].payTo, w.fac.settled[0].network], [1, '250000', PAY_TO, NET]);
  assert.equal(w.message.from.toLowerCase(), w.address.toLowerCase());
  const st = await w.m.state();
  assert.deepEqual([st.owed, st.credit, st.hold, st.payments.map((p) => [p.kind, p.usd, p.tx])], [0, 0, null, [['usage', 0.25, '0xpaid']]]);
  await w.collect();
  assert.equal(w.fac.settled.length, 1);
}
{ // nothing without their agreement, and nothing for a few cents
  for (const o of [{ limit: null }, { owed: 0.09 }]) {
    const w = await someone(o);
    assert.deepEqual([await w.collect(), w.signed], [{ status: 'ok' }, 0]);
  }
}
{ // a short wallet signs nothing; funded again, it pays
  const w = await someone({ usdc: 0.1 });
  assert.deepEqual([await w.collect(), w.signed, (await w.m.account()).unfunded], [{ status: 'unfunded' }, 0, true]);
  w.usdc = 1;
  assert.equal((await w.collect()).paid, 0.25);
  assert.equal((await w.m.account()).unfunded, false);
}
{ // refused before it verified: nothing was sent, still owed; only a lack of funds says the wallet is short
  for (const [reason, status] of [['insufficient_funds', 'unfunded'], ['invalid_exact_evm_payload_signature', 'waiting']]) {
    const w = await someone();
    w.fac.verify = async () => ({ isValid: false, invalidReason: reason });
    assert.equal((await w.collect()).status, status);
    const a = await w.m.account();
    assert.deepEqual([a.owed, a.hold, a.unfunded, w.fac.settled.length], [0.25, null, status === 'unfunded', 0]);
  }
}
{ // the facilitator dies while settling, and the payment had landed: found on chain, not charged again
  const w = await someone();
  w.fac.settle = async () => { throw new Error('gateway timeout'); };
  assert.equal((await w.collect()).status, 'waiting');
  const { hold } = await w.m.account();
  assert.equal(hold.usd, 0.25);
  assert.equal((await w.collect()).status, 'waiting'); // not known yet: no second payment
  assert.equal(w.signed, 1);
  w.used.add(hold.nonce);
  assert.equal((await w.collect()).status, 'ok');
  assert.deepEqual([await w.owed(), w.signed, (await w.m.account()).hold], [0, 1, null]);
}
{ // …and it hadn't: tried again only once the first can't be used any more
  const w = await someone(), settle = w.fac.settle;
  w.fac.settle = async () => { throw new Error('gateway timeout'); };
  await w.collect();
  w.fac.settle = settle;
  w.at = ((await w.m.account()).hold.validBefore + 30) * 1000;
  assert.equal((await w.collect()).status, 'waiting');
  w.at += 60_000;
  assert.equal((await w.collect()).paid, 0.25);
  assert.deepEqual([w.signed, w.fac.settled.length, await w.owed()], [2, 1, 0]);
}
{ // two passes at once: one payment
  const w = await someone();
  const got = await Promise.all([w.collect(), w.collect()]);
  assert.equal(w.fac.settled.length, 1, JSON.stringify(got));
  assert.equal(await w.owed(), 0);
}
{ // the chain or the signer can't be reached: nothing sent, nobody marked short
  for (const k of ['usdcOf', 'signerOf']) {
    const w = await someone();
    w.ctx[k] = async () => { throw new Error('down'); };
    assert.deepEqual(await w.collect(), { status: 'waiting', reason: 'down' });
    const a = await w.m.account();
    assert.deepEqual([a.owed, a.hold, a.unfunded], [0.25, null, false]);
  }
}
{ // use that arrives while a payment settles stays owed
  const w = await someone(), settle = w.fac.settle;
  w.fac.settle = async (...a) => { await w.m.reserve({ commits: 1e6, bytes: 0, onAccount: true }); await w.s.put('balance', (await w.s.get('balance')) - 0.03); return settle(...a); };
  await w.collect();
  assert.equal(await w.owed(), 0.03);
}
console.log('wallet ok');
