// Fangorn's signer on a person's embedded wallet: one key, limited by policy to Fangorn Data updates. fangorn.network
// signs a relayed publish with it (worker/index.js /api/sign), so it has to be on the wallet before the first one.
// Privy asks the person once; adding it again fails with "already", which is fine.
export const SIGNER = import.meta.env?.VITE_FANGORN_SIGNER_ID; // Fangorn's key quorum id, from the Privy dashboard
export const POLICY = import.meta.env?.VITE_FANGORN_SIGNER_POLICY_ID; // optional: the policy that limits it

/** `signers` from useAuth() → resolves once Fangorn can sign for the wallet. */
export async function ensureSigner(signers) {
  if (import.meta.env?.VITE_LOCAL_MOCKS === '1') return; // `pnpm run local`: the local Worker signs nothing
  if (!signers) throw new Error('Publishing needs a Fangorn wallet: sign in with email.');
  if (!SIGNER) throw new Error('Publishing is not set up on this build (VITE_FANGORN_SIGNER_ID).');
  await signers.add([{ signerId: SIGNER, policyIds: POLICY ? [POLICY] : [] }]).catch((e) => { if (!/already/i.test(e?.message ?? '')) throw e; });
}
