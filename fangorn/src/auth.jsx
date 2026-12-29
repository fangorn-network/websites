import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  usePrivy,
  useLogin,
  useDepositFunds,
  useWallets,
  useExportWallet,
  useSigners,
  getEmbeddedConnectedWallet,
} from '@privy-io/react-auth';
import { AuthContext } from './authContext';
import { CHAIN, USDC_ADDRESS } from './fangorn.js';

// sessionStorage is per-tab and cleared when the tab closes, but survives a
// reload — exactly the "re-auth on tab close, stay signed in on refresh"
// semantics we want. Privy itself persists in localStorage, so on the first
// ready after load we check for this tab's marker: no marker + a restored
// session means a freshly opened tab → force re-auth.
const TAB_KEY = 'privy-tab-session';

/**
 * Bridges Privy's usePrivy() into our AuthContext. Must be rendered *inside*
 * PrivyProvider. Keeping every consumer on our own useAuth() hook means no
 * component calls usePrivy() directly, so nothing throws when Privy is absent.
 */
export function PrivyAuthBridge({ children }) {
  const { ready, authenticated, user, logout, getAccessToken } = usePrivy();
  // A login made in this tab lands on the account page. A session Privy restores
  // on load isn't a login (wasAlreadyAuthenticated), so a refresh stays put.
  const { login } = useLogin({
    onComplete: ({ wasAlreadyAuthenticated }) => {
      // Keep the requested account page, public repository, or app connection after sign-in.
      if (!wasAlreadyAuthenticated && !['#/account', '#/data/', '#/connect', '#/oauth'].some((p) => location.hash.startsWith(p))) location.hash = '#/account';
    },
  });
  const { depositFunds } = useDepositFunds();
  const { wallets } = useWallets();
  const { exportWallet } = useExportWallet();
  const { addSigners, removeSigners } = useSigners();

  // Decide synchronously at the first ready render whether the session Privy
  // restored belongs to this tab. Doing it in render (not an effect) means a
  // stale session never reaches App as authenticated, so Home never flashes.
  const [stale, setStale] = useState(null); // null until Privy is ready and it's decided
  let isStale = stale ?? false;
  if (ready && stale === null) {
    isStale = authenticated && !sessionStorage.getItem(TAB_KEY);
    setStale(isStale);
  } else if (stale && !authenticated) {
    // The logout below landed: clear the latch so a fresh in-tab login is treated normally.
    isStale = false;
    setStale(false);
  }
  const effectiveAuthenticated = authenticated && !isStale;

  useEffect(() => {
    if (!ready) return;
    if (isStale) {
      // Tear the restored session down (stale means authenticated: see above).
      logout();
      return;
    }
    if (authenticated) sessionStorage.setItem(TAB_KEY, '1');
    else sessionStorage.removeItem(TAB_KEY);
  }, [ready, authenticated, isStale, logout]);

  // The user's wallet: the one they signed in with, or the embedded wallet Privy
  // mints for an email login. Briefly null on that path while Privy creates it.
  // fangorn.js's walletClientFor() turns it into a viem client for chain writes.
  const wallet = useMemo(
    () => wallets.find((w) => w.address === user?.wallet?.address) ?? wallets[0] ?? null,
    [wallets, user?.wallet?.address],
  );

  // Open Privy's card and bank flow to buy USDC on the site's chain for the signed-in user's wallet. Stripe first:
  // MoonPay won't sell under $20. Where Stripe has no quote (outside the US and EU, New York), Privy picks another
  // provider. Card onramps have to be on in the Privy dashboard (Funding).
  // `amount`: USD the buyer starts from, and can change. → { status: 'submitted' | 'confirmed' }, or undefined with no
  // wallet; rejects when the user closes it.
  const fund = useCallback(
    ({ amount = '10' } = {}) => {
      const address = user?.wallet?.address;
      if (!address) {
        console.warn('No wallet to fund yet.');
        return Promise.resolve();
      }
      return depositFunds({
        destination: { wallet: address, chain: `eip155:${CHAIN.id}`, asset: USDC_ADDRESS },
        fiat: { source: { defaultAsset: 'usd' }, environment: 'production', defaultAmount: amount, preferredProvider: 'stripe' },
      });
    },
    [depositFunds, user?.wallet?.address],
  );

  // Only an embedded wallet has a key Privy can hand back — a user who signed in
  // with MetaMask already holds theirs. `null` when there's nothing to export, so
  // callers gate the UI on it rather than re-deriving "is this embedded?".
  // The key is shown in Privy's own cross-domain iframe; this app never sees it.
  const embedded = useMemo(() => getEmbeddedConnectedWallet(wallets), [wallets]);
  // Ready to call the account service: there's an address, and if it's an embedded wallet, Privy has finished making
  // it and injected it (it's in `wallets`). A fresh email login has user.wallet a moment before that.
  const walletReady = Boolean(user?.wallet?.address) && (!(user.wallet.connectorType === 'embedded' || user.wallet.walletClientType?.startsWith('privy')) || Boolean(embedded));
  const exportKey = useMemo(
    // Not passing the click event straight through: exportWallet also accepts a
    // MouseEvent, and handing it one skips the address argument.
    () => (embedded ? () => exportWallet({ address: embedded.address }) : null),
    [exportWallet, embedded],
  );

  // Signers on the embedded wallet: keys a server (the slop store) may sign with, within their policies. Like
  // export, only an embedded wallet has them. removeAll takes off every signer, not one.
  const signers = useMemo(
    () => (embedded ? {
      address: embedded.address,
      add: (list) => addSigners({ address: embedded.address, signers: list }),
      removeAll: () => removeSigners({ address: embedded.address }),
    } : null),
    [addSigners, removeSigners, embedded],
  );

  return (
    <AuthContext.Provider
      value={{
        configured: true,
        ready,
        authenticated: effectiveAuthenticated,
        user,
        wallet,
        walletReady,
        login,
        logout,
        fundWallet: fund,
        exportKey,
        signers,
        getAccessToken,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

/** Fallback provider used when VITE_PRIVY_APP_ID is unset — login is a no-op. */
export function DisabledAuthProvider({ children }) {
  const value = {
    configured: false,
    ready: true,
    authenticated: false,
    user: null,
    wallet: null,
    walletReady: false,
    login: () =>
      console.warn('Login unavailable: set VITE_PRIVY_APP_ID in .env.local.'),
    logout: () => {},
    fundWallet: () => {
      console.warn('Funding unavailable: set VITE_PRIVY_APP_ID in .env.local.');
      return Promise.resolve();
    },
    exportKey: null,
    signers: null,
    getAccessToken: async () => null,
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/**
 * `npm run local:sandbox` (scripts/local.mjs): sign in as one of the sandbox's funded keys, no Privy. VITE_SANDBOX_USERS is
 * JSON { name: address }. The local Worker takes the caller from x-local-address and signs with that name's key
 * (worker/index.js sandboxOf), so the page needs no access token and no signer. Never set on a deployed build.
 */
export function SandboxAuthProvider({ users, children }) {
  const names = Object.keys(users);
  const [as, setAs] = useState(() => {
    const saved = sessionStorage.getItem('sandbox-as');
    return saved && users[saved] ? saved : null;
  });
  const login = useCallback((name = names[0]) => {
    if (!users[name]) return;
    sessionStorage.setItem('sandbox-as', name);
    setAs(name);
    if (!location.hash.startsWith('#/account')) location.hash = '#/account';
  }, [users, names]);
  const logout = useCallback(() => { sessionStorage.removeItem('sandbox-as'); setAs(null); }, []);
  const address = as ? users[as] : null;
  const value = {
    configured: true, ready: true, authenticated: Boolean(as), sandbox: { as, names, switchTo: login },
    user: address ? { wallet: { address } } : null, wallet: null, walletReady: Boolean(address),
    login: () => login(), logout, fundWallet: () => Promise.resolve(), exportKey: null, signers: null,
    getAccessToken: async () => 'sandbox',
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
