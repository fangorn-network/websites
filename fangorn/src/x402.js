// Paying an x402 v2 402 from the browser with the signed-in wallet (Privy's embedded one, or a linked one): the wallet
// signs a USDC transferWithAuthorization for exactly what's asked, and the facilitator submits it, so the payer needs
// USDC on the network but no ETH. For fangorn.network's own v2 routes (/api/publish, pay as you go); the deploy page's v1
// payment is src/pay.js.
import { createPublicClient, createWalletClient, custom, erc20Abi, formatUnits, http } from 'viem';
import { base, baseSepolia } from 'viem/chains';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { ExactEvmScheme } from '@x402/evm/exact/client';

const CHAINS = { 'eip155:8453': base, 'eip155:84532': baseSepolia };
// Circle's USDC on each network (6 decimals): what the x402 `exact` payments here are made in.
const USDC = { 'eip155:8453': '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'eip155:84532': '0x036CbD53842c5426634e7929541eC2318f3dCF7e' };

/** `address`'s USDC on `network` (CAIP-2), in USD. */
export async function usdcIn(network, address) {
  if (!CHAINS[network]) throw new Error(`no USDC on ${network}`);
  const client = createPublicClient({ chain: CHAINS[network], transport: http() });
  return Number(formatUnits(await client.readContract({ address: USDC[network], abi: erc20Abi, functionName: 'balanceOf', args: [address] }), 6));
}

/**
 * A 402 Response → { required, headers } (the payment's headers to send again with), signed by `wallet` at `address`.
 * `maxUsd`: the most this payment may be. The x402 client refuses anything over $1 unless told otherwise, so a top-up
 * passes the amount the person picked.
 */
export async function pay402(res, wallet, address, { maxUsd = 1 } = {}) {
  const probe = new x402HTTPClient(new x402Client());
  const required = probe.getPaymentRequiredResponse((h) => res.headers.get(h), await res.clone().json().catch(() => ({})));
  const chain = CHAINS[required.accepts?.[0]?.network];
  if (!chain) throw new Error(`can't pay on ${required.accepts?.[0]?.network}`);
  await wallet.switchChain(chain.id);
  const wc = createWalletClient({ account: address, chain, transport: custom(await wallet.getEthereumProvider()) });
  const signer = { address, signTypedData: (args) => wc.signTypedData({ account: address, ...args }) };
  const client = new x402HTTPClient(new x402Client().setSpendControls({ maxAmountPerPayment: maxUsd }).register('eip155:*', new ExactEvmScheme(signer)));
  return { required, headers: client.encodePaymentSignatureHeader(await client.createPaymentPayload(required)) };
}

/**
 * Why a 402 refused a payment, or null when it's a first ask. x402 v2 puts it in the PAYMENT-REQUIRED header (base64
 * JSON, `error`): "insufficient_funds", "invalid_exact_evm_payload_signature", … The body's own `error` otherwise.
 */
export async function refusalOf(res) {
  try {
    const h = res.headers.get('payment-required');
    const reason = h && JSON.parse(atob(h)).error;
    if (reason && reason !== 'Payment required') return reason;
  } catch { /* not v2 */ }
  const body = await res.clone().json().catch(() => ({}));
  return body.error ?? null;
}
