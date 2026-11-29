// Fangorn's share of what an app's owner sells over x402, split on chain: the app's payTo is an 0xSplits v2 Push split
// (owner: 100% minus the fee, Fangorn's treasury: the fee). Buyers pay the split; anyone can call distribute() to push
// each side its share. Immutable (the split's owner is the zero address), so neither party can change it, and Fangorn
// never holds the owner's money. No Fangorn contract is involved.
//
// One split per (owner, treasury, fee): made deterministically (CREATE2, a fixed salt), so its address is known before
// it exists and asking twice reuses it. Made by SPLITS_KEY on Base mainnet (a few cents of gas per owner, once).
//
// Addresses and ABI from @0xsplits/splits-sdk 6.7.0 (SplitV2o2, the SDK's default; the same address on every chain).

import { createPublicClient, createWalletClient, http, keccak256, toHex, getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base, baseSepolia } from 'viem/chains';

export const PUSH_SPLIT_FACTORY = '0x8E8eB0cC6AE34A38B67D5Cf91ACa38f60bc3Ecf4';
export const SCALE = 1_000_000n; // allocations are out of 1e6 (0xSplits' PERCENTAGE_SCALE)
export const FEE_BPS = 1000; // 10% (placeholder)
export const SALT = keccak256(toHex('fangorn.network split v1'));
const ZERO = '0x0000000000000000000000000000000000000000';
const CHAINS = { 'eip155:8453': base, 'eip155:84532': baseSepolia };

const PARAMS = { type: 'tuple', name: '_splitParams', components: [
  { type: 'address[]', name: 'recipients' }, { type: 'uint256[]', name: 'allocations' },
  { type: 'uint256', name: 'totalAllocation' }, { type: 'uint16', name: 'distributionIncentive' },
] };
export const FACTORY_ABI = [
  { type: 'function', name: 'isDeployed', stateMutability: 'view', inputs: [PARAMS, { type: 'address', name: '_owner' }, { type: 'bytes32', name: '_salt' }], outputs: [{ type: 'address' }, { type: 'bool' }] },
  { type: 'function', name: 'createSplitDeterministic', stateMutability: 'nonpayable', inputs: [PARAMS, { type: 'address', name: '_owner' }, { type: 'address', name: '_creator' }, { type: 'bytes32', name: '_salt' }], outputs: [{ type: 'address' }] },
];

/** The split's params: recipients sorted ascending (0xSplits' convention), the fee in bps of 10,000. */
export function paramsOf(owner, treasury, feeBps = FEE_BPS) {
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps >= 10_000) throw new Error('fee: 0 to 9,999 bps');
  const fee = (SCALE * BigInt(feeBps)) / 10_000n;
  const parts = [[getAddress(owner), SCALE - fee], [getAddress(treasury), fee]].filter(([, a]) => a > 0n)
    .sort(([a], [b]) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1));
  return { recipients: parts.map(([r]) => r), allocations: parts.map(([, a]) => a), totalAllocation: SCALE, distributionIncentive: 0 };
}

/**
 * Splits on `network` (CAIP-2). `clients` for tests: { reader: { readContract, waitForTransactionReceipt }, writer: { writeContract, account } }.
 * → { payToFor(owner) → { payTo, split?, created?: txHash } }
 */
export function splits({ key, treasury, feeBps = FEE_BPS, network = 'eip155:8453', rpcUrl, clients } = {}) {
  if (!treasury) throw new Error('splits: a treasury address (PAY_TO)');
  const chain = CHAINS[network];
  const { reader, writer } = clients ?? (() => {
    if (!chain) throw new Error(`splits: no chain for ${network}`);
    const transport = http(rpcUrl);
    return {
      reader: createPublicClient({ chain, transport }),
      writer: key ? createWalletClient({ account: privateKeyToAccount(key), chain, transport }) : null,
    };
  })();
  return {
    /** Where an owner's sales go: their split (made if missing), or the treasury itself when the owner is Fangorn. */
    async payToFor(owner) {
      if (owner.toLowerCase() === treasury.toLowerCase() || feeBps === 0) return { payTo: getAddress(owner) };
      const params = paramsOf(owner, treasury, feeBps);
      const [split, deployed] = await reader.readContract({ address: PUSH_SPLIT_FACTORY, abi: FACTORY_ABI, functionName: 'isDeployed', args: [params, ZERO, SALT] });
      if (deployed) return { payTo: split, split };
      if (!writer) throw Object.assign(new Error('selling is not set up yet (SPLITS_KEY)'), { status: 503 });
      const hash = await writer.writeContract({ address: PUSH_SPLIT_FACTORY, abi: FACTORY_ABI, functionName: 'createSplitDeterministic', args: [params, ZERO, writer.account.address, SALT], chain });
      await reader.waitForTransactionReceipt({ hash });
      return { payTo: split, split, created: hash };
    },
  };
}
