import { callbackClient } from '../oauthClients';
import { useState } from 'react';
import { useApi } from './appsApi';
import { useAuth } from './authContext';
import { ensureSigner } from './signer';
import styles from './Home.module.css';

export default function OAuth({ query }) {
  const { ready, configured, authenticated, login, user, signers, walletReady } = useAuth();
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const callback = new URLSearchParams(query).get('redirect_uri');
  const client = callbackClient(callback);
  if (!client) return <main className="appSplash">Unsupported callback. Start again from your app.</main>;
  if (window.top !== window.self) return <main className="appSplash">Open the login link in a new tab.</main>;

  async function decide(allow) {
    setBusy(true);
    try {
      if (allow) {
        // Check even a directly opened hash route before asking Privy for a signer.
        const preview = await api('POST', '/oauth/consent', { query, preview: true });
        if (preview.callback !== callback) throw new Error('Login link changed. Start again from your app.');
        await ensureSigner(signers);
      }
      const { redirect } = await api('POST', '/oauth/consent', { query, allow });
      location.replace(redirect);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <main className="appSplash">
      <section className="signIn" style={{ maxWidth: '32rem', overflowWrap: 'anywhere' }}>
        <h1>Connect to Fangorn</h1>
        <p>Continue only if you started this login {client === 'Local CLI' ? 'from a trusted app on this computer' : `in ${client}`}. The login code will go to</p>
        <code>{callback}</code>
        <p>For 30 days this app can read your private data, publish and delete records, manage views, and spend funds from your wallet on purchases and paid services. You can revoke access in your account.</p>
        {!ready ? <p>Loading…</p> : authenticated ? <>
          <code>{user?.wallet?.address}</code>
          <button className="appSplashBtn" disabled={busy || !walletReady} onClick={() => decide(true)}>Allow access</button>
        </> : configured ? <button className="appSplashBtn" disabled={busy} onClick={() => login()}>Sign in</button> : <p>Sign-in is unavailable on this build.</p>}
        <button className={styles.ghostBtnSm} disabled={busy} onClick={() => decide(false)}>Cancel</button>
        {error && <p role="alert">{error}</p>}
      </section>
    </main>
  );
}
