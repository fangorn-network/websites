import { useCallback, useEffect, useState } from 'react';
import { createPublicClient, createWalletClient, custom, http, getAddress, erc20Abi } from 'viem';
import { BaseSepoliaConfig, BaseConfig } from '@fangorn-network/sdk/lib/config.js';
import { useAuth } from './authContext.js';

// The deployments the site reads: chain, RPC, registry addresses and the RPC's getLogs
// window, all from the SDK so the site can't drift from what the CLI uses. Deep imports on
// purpose: the SDK root entry pulls the graph engine, Pinata and the ZK gadgets (bb.js/noir
// WASM) into the bundle, and the hub's reads need none of it.
//
// The site runs on one network, set at build time by VITE_NETWORK (baseSepolia, the default,
// or base): the account, publishing, balances and apps all use it. A repo's link still names
// its network (#/data/<net>/…), so a link to a repo on the other one still reads.
// Base mainnet has a DataRegistry and no upload worker yet, so publishing there would be refused.
//
// Every getLogs window is one eth_getLogs, and both chains make a block every 0.2s
// (432k a day), so a 50k window (what publicnode takes; base.org takes 200) is about
// three hours of chain. VITE_RPC_URL / VITE_BASE_RPC_URL and the LOG_WINDOW pair point the
// site at a keyed RPC.
// ponytail: a full scan per read, ~150 calls on testnet now; an indexer (or a keyed RPC
// with no range cap) is the upgrade.
const env = import.meta.env ?? {}; // undefined under plain node (the self-check)
export const NETWORKS = {
  baseSepolia: { ...BaseSepoliaConfig, rpcUrl: env.VITE_RPC_URL || BaseSepoliaConfig.rpcUrl, logWindow: BigInt(env.VITE_LOG_WINDOW || 50_000) },
  base: { ...BaseConfig, rpcUrl: env.VITE_BASE_RPC_URL || BaseConfig.rpcUrl, logWindow: BigInt(env.VITE_BASE_LOG_WINDOW || 50_000) },
};
export const isNet = (net) => Object.hasOwn(NETWORKS, net);
export const DEFAULT_NET = isNet(env.VITE_NETWORK) ? env.VITE_NETWORK : 'baseSepolia'; // vite.config.js refuses any other value

// The site's network, for everything that isn't per repo.
export const NETWORK = NETWORKS[DEFAULT_NET];
export const CHAIN = NETWORK.chain;

// USDC, for the balance display: Circle's USDC on the site's network.
const USDC = { baseSepolia: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', base: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' };
export const USDC_ADDRESS = env.VITE_USDC_ADDRESS || USDC[DEFAULT_NET];

// These markets deliver Circle USDC on Base only. A test deployment can override
// the token even when it uses the mainnet chain.
export function fundingOptions(net, token, balances) {
  if (net !== 'base' || token?.toLowerCase() !== USDC.base.toLowerCase() || balances?.usdc !== 0n) return [];
  const options = [];
  if (balances.eth > 0n) {
    options.push({ label: 'Swap ETH on Base', href: 'https://www.bitpont.com/swap/base/eth/usdc/#swap-workspace' });
  }
  options.push({ label: 'Bridge USDC from Solana', href: 'https://www.bitpont.com/bridge/solana/usdc/base/usdc/#bridgeTicket' });
  return options;
}

// Reads go through a client per network on the SDK's chain/RPC, so they hit the right
// network regardless of the wallet's current one. Multicall batching folds the
// reads issued in one tick (five per app, every app at once) into a single eth_call:
// the public RPC refuses a burst of separate ones ("Request exceeds defined limit").
const clients = {};
export const clientOf = (net = DEFAULT_NET) => (clients[net] ??= createPublicClient({
  chain: NETWORKS[net].chain,
  // A rate-limited call is retried after 1, 2, 4 and 8 seconds (viem's default waits 150ms, then gives up).
  transport: http(NETWORKS[net].rpcUrl, { retryCount: 4, retryDelay: 1000 }),
  batch: { multicall: true },
}));
export const publicClient = clientOf();

/**
 * The Privy wallet (embedded or injected) as a viem WalletClient, switched to
 * the SDK's chain first so the tx can't land on the wrong network.
 *
 * This is also exactly what the SDK wants for a browser signer — it takes
 * `privateKey` OR `walletClient`, so a Privy user drives it without ever
 * holding a key: `Fangorn.create({ walletClient, storage: { signedUrl: {} } })`.
 * `account` must be set for that path: the signed-url backend signs the upload
 * worker's ownership challenge through it.
 */
export async function walletClientFor(wallet, address) {
  await wallet.switchChain(CHAIN.id);
  return createWalletClient({
    account: getAddress(address),
    chain: CHAIN,
    transport: custom(await wallet.getEthereumProvider()),
  });
}

/** The wallet's native ETH (wei) on `net`, and its USDC (6-decimal base units) on the site's network, raw. */
export async function readBalances(address, net = DEFAULT_NET) {
  const account = getAddress(address), client = clientOf(net);
  const [eth, usdc] = await Promise.all([
    client.getBalance({ address: account }),
    net === DEFAULT_NET ? client.readContract({ address: USDC_ADDRESS, abi: erc20Abi, functionName: 'balanceOf', args: [account] }) : undefined,
  ]);
  return { eth, usdc };
}

/**
 * The signed-in wallet's balances on `net`. `balances` is null while loading.
 * `refresh()` re-reads them — creating an app moves the balance.
 */
export function useBalances(net = DEFAULT_NET) {
  const { user } = useAuth();
  const address = user?.wallet?.address;

  const [balances, setBalances] = useState(null);
  const [loading, setLoading] = useState(Boolean(address));
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => {
    setBalances(null);
    setLoading(Boolean(address));
    setTick((n) => n + 1);
  }, [address]);

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    readBalances(address, net)
      .then((b) => !cancelled && setBalances(b))
      .catch((err) => !cancelled && console.warn('Balance lookup failed:', err))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [address, net, tick]);

  return { balances, loading, refresh };
}
