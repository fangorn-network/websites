// Test doubles for the portal's Worker modules: a KV, a pool that behaves like westmarch's admin API (owners, routes,
// app routes), and an x402 buyer.
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

export const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); }, m }; };
export const storage = () => { const m = new Map(); return { get: async (k) => structuredClone(m.get(k)), put: async (k, v) => { m.set(k, structuredClone(v)); } }; };

export { fakePool } from './mockpool.js';

/** A facilitator that accepts every payment (as westmarch's paywall tests have it). */
export const fakeFacilitator = (network) => {
  const f = { verified: [], settled: [] };
  f.getSupported = async () => ({ kinds: [{ x402Version: 2, scheme: 'exact', network }], extensions: [], signers: {} });
  f.verify = async (p, r) => { f.verified.push(r); return { isValid: true, payer: p.payload?.authorization?.from }; };
  f.settle = async (p, r) => { f.settled.push(r); return { success: true, transaction: '0xpaid', network: r.network, payer: p.payload?.authorization?.from }; };
  return f;
};
const buyer = new x402HTTPClient(new x402Client().register('eip155:*', new ExactEvmScheme(privateKeyToAccount(generatePrivateKey()))));
/** A 402 → the PAYMENT-SIGNATURE value paying what it asks. */
export async function payFor(res) {
  const required = buyer.getPaymentRequiredResponse((h) => res.headers.get(h), await res.clone().json());
  const headers = buyer.encodePaymentSignatureHeader(await buyer.createPaymentPayload(required)); // { "PAYMENT-SIGNATURE": "…" }
  return { required, headers, signature: Object.values(headers)[0] };
}
