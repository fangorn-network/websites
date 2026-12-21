// Fangorn's own charges (publishes and views past the free tier), paid from the person's wallet. There is no balance to
// top up: the USDC in their wallet is the only money. What they use adds up as an amount owed (worker/meter.js), and
// once it's worth a transaction it's collected: their wallet signs a USDC transferWithAuthorization for exactly that
// (x402 `exact`, through Privy, the signer the MCP `buy` tool uses), and the facilitator settles it to PAY_TO.
//
// Nothing is taken from someone who hasn't set a monthly limit, and use past the limit isn't charged (the views pause).
//
// Never twice: the payment's nonce is kept (meter.hold) before it's sent. A payment that failed to verify was never
// settled, so its hold goes. One that verified and then didn't answer may have landed: its hold stays, nothing else is
// collected, and the next pass asks the USDC contract whether that nonce was used.
//
// ctx: { meterOf(address), signerOf(address) → { address, signTypedData }, usdcOf(address) → USD,
//        nonceUsed(address, nonce) → boolean, charge(req, price, handler) → Response (worker/x402.js), site, network, now? }

import { createPublicClient, erc20Abi, formatUnits, http } from 'viem';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { SupportedNetworks } from '@fangorn-network/sdk/lib/config.js';
import { askOf } from './buy.js';
import { receiptOf } from './gateway.js';
import { usd } from './meter.js';

export const COLLECT_AT = 0.1;  // USD owed before it's worth collecting
export const LEAST = 0.01;      // the least ever collected (from someone whose last collection found too little USDC)
const GRACE = 60;               // seconds past a payment's validBefore before an unused nonce counts as never sent

/** Collects what `address` owes. → { status: 'ok' | 'unfunded' | 'waiting', paid? (USD), reason? }. Doesn't throw. */
export async function collect(ctx, address) {
  try { return await attempt(ctx, address); }
  catch (e) { return { status: 'waiting', reason: e?.message ?? String(e) }; }
}

async function attempt(ctx, address) {
  const m = ctx.meterOf(address), now = ctx.now ?? Date.now;
  let a = await m.account();
  if (a.hold) {
    if (await ctx.nonceUsed(address, a.hold.nonce)) await m.settled(a.hold.nonce, { tx: null, network: ctx.network });
    else if (now() > (Number(a.hold.validBefore) + GRACE) * 1000) await m.unhold(a.hold.nonce);
    else return { status: 'waiting', reason: 'the last payment is still settling' };
    a = await m.account();
  }
  if (a.limit == null) return { status: 'ok' };
  if (a.owed < (a.unfunded ? LEAST : COLLECT_AT)) {
    if (a.unfunded) await m.setUnfunded(false);
    return { status: 'ok' };
  }
  const amount = a.owed;
  if (await ctx.usdcOf(address) < amount) { await m.setUnfunded(true); return { status: 'unfunded' }; }

  const post = (headers = {}) => new Request(`${ctx.site}/api/usage`, { method: 'POST', headers });
  const first = await ctx.charge(post(), usd(amount), async () => new Response('{}'));
  const ask = askOf(first, await first.clone().json().catch(() => ({})));
  if (!ask || Math.abs(ask.price - amount) > 1e-6) throw new Error(`the facilitator didn't ask for ${usd(amount)} (${first.status})`);
  const signer = await ctx.signerOf(address);
  const client = new x402HTTPClient(new x402Client().setSpendControls({ maxAmountPerPayment: amount }).register('eip155:*', new ExactEvmScheme(signer)));
  const payment = await client.createPaymentPayload(ask.required);
  const { nonce, validBefore } = payment.payload.authorization;
  if (!await m.hold({ usd: amount, nonce, validBefore: Number(validBefore) })) return { status: 'waiting', reason: 'already being collected' };

  let verified = false;
  const res = await ctx.charge(post(client.encodePaymentSignatureHeader(payment)), usd(amount), async () => { verified = true; return new Response('{}'); });
  if (res.ok) {
    const receipt = receiptOf(res);
    await m.settled(nonce, { tx: receipt?.transaction ?? null, network: receipt?.network ?? ctx.network });
    return { status: 'ok', paid: amount };
  }
  const reason = refusalOf(res) ?? `the facilitator answered ${res.status}`;
  if (verified) return { status: 'waiting', reason }; // it may have landed: the hold stays
  await m.unhold(nonce);
  if (reason === 'insufficient_funds') { await m.setUnfunded(true); return { status: 'unfunded' }; }
  return { status: 'waiting', reason };
}

const refusalOf = (res) => { try { return JSON.parse(atob(res.headers.get('payment-required') ?? '')).error ?? null; } catch { return null; } };

const USDC = { 8453: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 84532: '0x036CbD53842c5426634e7929541eC2318f3dCF7e' };
const NONCE_ABI = [{ type: 'function', name: 'authorizationState', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'bytes32' }], outputs: [{ type: 'bool' }] }];
const clients = {};

/** USDC on `network` (CAIP-2), read from the chain: { usdcOf(address) → USD, nonceUsed(address, nonce) }. */
export function usdcOn(network) {
  const id = Number(network.split(':')[1]), net = Object.values(SupportedNetworks).find((n) => n.chain.id === id);
  if (!net || !USDC[id]) throw new Error(`no USDC on ${network}`);
  const client = (clients[id] ??= createPublicClient({ chain: net.chain, transport: http(net.rpcUrl) }));
  const read = (abi, functionName, args) => client.readContract({ address: USDC[id], abi, functionName, args });
  return {
    usdcOf: async (address) => Number(formatUnits(await read(erc20Abi, 'balanceOf', [address]), 6)),
    nonceUsed: (address, nonce) => read(NONCE_ABI, 'authorizationState', [address, nonce]),
  };
}
