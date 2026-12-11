// x402 v2 for fangorn.network's own endpoints. The paywall is westmarch's (@fangorn-network/westmarch/worker/paywall,
// the same code every app runs); this adds priced(): one route whose price is set per request, which /api/publish (pay
// as you go) and /api/balance (top-ups) use. Payments: USDC, `exact` scheme, on X402_NETWORK (default Base mainnet,
// eip155:8453), to PAY_TO, verified and settled by X402_FACILITATOR (default PayAI, which serves Base mainnet without
// keys). Settled only when the handler answered without error.

import { paywallOf } from '@fangorn-network/westmarch/worker/paywall';

export { PAYMENT_HEADERS } from '@fangorn-network/westmarch/worker/paywall';

export const NETWORK = 'eip155:8453';
export const FACILITATOR_MAINNET = 'https://facilitator.payai.network';

const prices = new WeakMap();
/**
 * One priced route, `METHOD /path`, whose price is given per request: { charge(req, price, handler, { body? }) }.
 * `price`: "$0.01" (USD). `payTo`, `network`, `facilitator`, `description` as in CONFIG.x402. `facilitatorClient`: tests.
 */
export function priced(route, { payTo, network = NETWORK, facilitator = FACILITATOR_MAINNET, description, facilitatorClient } = {}) {
  if (!payTo) return null;
  const wall = paywallOf({ payTo, network, facilitator, routes: { [route]: { price: (ctx) => prices.get(ctx.adapter.req), ...(description && { description }) } } }, network, { facilitator: facilitatorClient });
  return {
    charge(req, price, handler, { body } = {}) {
      prices.set(req, price);
      return wall.charge(req, handler, { paths: [new URL(req.url).pathname], body });
    },
  };
}
