import { Buffer } from 'buffer';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

// The Fangorn SDK's engine reconstructs commit CIDs with node's Buffer
// (hexToRootCid). Browsers have no global Buffer, so shim it before any import
// that touches the engine runs.
globalThis.Buffer ??= Buffer;
import { PrivyProvider } from '@privy-io/react-auth';
// Fonts bundled from npm and served from this origin: no request to Google Fonts.
import '@fontsource-variable/bricolage-grotesque/opsz.css';
import '@fontsource-variable/figtree';
import '@fontsource-variable/jetbrains-mono';
import './index.css';
import App from './App.jsx';
import { PrivyAuthBridge, DisabledAuthProvider, SandboxAuthProvider } from './auth.jsx';
import { CHAIN } from './fangorn.js';

// A tab opened before a deploy asks for chunk hashes the deploy removed, and the SPA
// fallback answers with index.html: the lazy import (x402, the SDK) fails. Reload once
// onto the new build; the sessionStorage stamp stops a loop if the chunk is truly gone.
window.addEventListener('vite:preloadError', (event) => {
  try {
    if (Date.now() - Number(sessionStorage.getItem('chunk-reload') || 0) < 10_000) return;
    sessionStorage.setItem('chunk-reload', String(Date.now()));
  } catch { /* storage blocked: still reload once */ }
  event.preventDefault();
  location.reload();
});

const privyAppId = import.meta.env.VITE_PRIVY_APP_ID;
// `npm run local:sandbox` only (a dev server): sign in as a sandbox key instead of through Privy.
const sandboxUsers = import.meta.env.DEV && import.meta.env.VITE_SANDBOX_USERS ? JSON.parse(import.meta.env.VITE_SANDBOX_USERS) : null;

if (!privyAppId) {
  console.warn(
    'VITE_PRIVY_APP_ID is not set. Login is disabled until you add it to .env.local ' +
    '(create an app at https://dashboard.privy.io).',
  );
}

// Privy throws if instantiated without an app ID, so only wrap the tree when it
// is configured. The marketing site still renders fully without it — login just
// stays disabled.
const tree = sandboxUsers ? (
  <SandboxAuthProvider users={sandboxUsers}>
    <App />
  </SandboxAuthProvider>
) : privyAppId ? (
  <PrivyProvider
    appId={privyAppId}
    config={{
      appearance: {
        // ponytail: read once at load; a toggle mid-session reaches Privy on the next reload.
        theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
        accentColor: '#2f7d55',
        logo: '/favicon.svg',
      },
      // The terms and privacy policy inside the login modal: where we collect the email/wallet
      // address. The explicit "I agree" step is a Privy dashboard setting (require users to accept terms).
      legal: {
        termsAndConditionsUrl: 'https://fangorn.network/terms.html',
        privacyPolicyUrl: 'https://fangorn.network/privacy.html',
      },
      defaultChain: CHAIN,
      // Email login has no wallet of its own, so Privy has to mint one or the
      // user lands authenticated-but-wallet-less and every on-chain action
      // fails. 'users-without-wallets' leaves an injected-wallet login alone.
      embeddedWallets: {
        ethereum: { createOnLogin: 'users-without-wallets' },
      },
      loginMethods: ['email', 'wallet'],
      supportedChains: [CHAIN]
    }}
  >
    <PrivyAuthBridge>
      <App />
    </PrivyAuthBridge>
  </PrivyProvider>
) : (
  <DisabledAuthProvider>
    <App />
  </DisabledAuthProvider>
);

createRoot(document.getElementById('root')).render(
  <StrictMode>{tree}</StrictMode>,
);
