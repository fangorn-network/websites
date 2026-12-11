// The network this deployment publishes on: Base Sepolia, unless FANGORN_NETWORK says `base` (production). Set from env
// at each entry (worker/index.js), like the tiers: one Worker serves one network. The site's own is VITE_NETWORK, and
// the two must agree (ops' infra sets both from the environment's manifest).
import { NETWORKS } from '../src/deploy.js';

export const DEFAULT = 'baseSepolia';
let current = DEFAULT;

/** Throws on a name that isn't a network: a typo must not quietly sign for another chain. */
export function setNetwork(name) {
  if (name && !Object.hasOwn(NETWORKS, name)) throw new Error(`FANGORN_NETWORK: one of ${Object.keys(NETWORKS).join(', ')}, not "${name}"`);
  return (current = name || DEFAULT);
}
export const network = () => current;
