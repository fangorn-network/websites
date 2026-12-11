import { useState } from 'react';
import styles from './Landing.module.css';
import home from './Home.module.css';
import { CopyButton } from './CopyButton';
import { useAuth } from './authContext';
import { ensureSigner, SIGNER } from './signer';

// #/connect?app=<url>&repos=<a,b,prefix*>[&perDay=<n>][&name=<shown name>][&mcp=<MCP url>]: let an app publish to some of your repos.
// A repo ending in * is a prefix (every repo of yours whose name starts with it); perDay is the most updates a day
// the app may have signed (100 if it doesn't say).
//
// Any app links here; there's nothing to register. The first time, Fangorn becomes a signer on your embedded wallet
// (one key, limited by policy to Fangorn Data updates). Then /api/grants gives this app a token covering only the
// repos below, which it uses to ask /api/sign for each update. A new token for the same app replaces the old one.

const paramsOf = () => new URLSearchParams(location.hash.split('?')[1] ?? '');
const linkBtn = { font: 'inherit', background: 'none', border: 0, padding: 0, color: 'inherit', textDecoration: 'underline', cursor: 'pointer' };

export default function Connect() {
  const { configured, ready, authenticated, login, signers, getAccessToken } = useAuth();
  const [state, setState] = useState({ busy: false, token: null, error: null, done: null });

  const p = paramsOf();
  let app = null;
  try { const u = new URL(p.get('app') ?? ''); if (/^https?:$/.test(u.protocol)) app = u.origin; } catch { /* shown below */ }
  const repos = (p.get('repos') ?? '').split(',').map((r) => r.trim()).filter(Boolean);
  const name = p.get('name') || app;
  const perDay = p.get('perDay') || undefined;
  const shownRepos = repos.map((r) => r.endsWith('*') ? `any repo starting with “${r.slice(0, -1)}”` : r).join(', ');
  let mcp = null;
  try { const u = new URL(p.get('mcp') ?? ''); if (u.origin === app) mcp = u.href; } catch { /* no MCP command then */ }

  const call = async (method, body) => {
    const res = await fetch('/api/grants', {
      method, headers: { 'content-type': 'application/json', authorization: `Bearer ${await getAccessToken()}` }, body: JSON.stringify(body),
    });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || `answered ${res.status}`);
    return out;
  };
  const run = (fn) => async () => {
    setState({ busy: true, token: null, error: null, done: null });
    try { setState({ busy: false, error: null, token: null, done: null, ...(await fn()) }); }
    catch (e) { setState({ busy: false, token: null, error: e?.message ?? String(e), done: null }); }
  };
  const connect = run(async () => {
    await ensureSigner(signers);
    return { token: (await call('POST', { app, repos, perDay })).token };
  });
  const revoke = run(async () => { await call('DELETE', { app }); return { done: `${name} can no longer publish for you.` }; });
  const removeAll = run(async () => { await signers.removeAll(); return { done: 'Fangorn can no longer sign for your wallet, for any app.' }; });

  const shown = state.token && (mcp
    ? `claude mcp add --transport http ${new URL(app).hostname.split('.')[0]} ${mcp} --header "Authorization: Bearer ${state.token}"`
    : state.token);

  let body;
  if (!app || !repos.length) body = <p className={styles.sectionSub}>This link is missing the app or the repositories it requested. Ask the app for a new link.</p>;
  else if (!configured || !SIGNER) body = <p className={styles.sectionSub}>Connecting apps isn't available on this build yet.</p>;
  else if (!ready) body = <p className={styles.sectionSub} aria-busy="true">Loading…</p>;
  else if (!authenticated) body = (
    <>
      <p className={styles.sectionSub}>Sign in with email to review the app’s publishing request. If you’re new, Fangorn creates a wallet for you.</p>
      <button className="appSplashBtn" onClick={login} type="button">Sign in</button>
    </>
  );
  else if (!signers) body = (
    <p className={styles.sectionSub}>
      App publishing requires a wallet created by Fangorn. Sign in with email to use a Fangorn wallet, or use your own wallet with the CLI.
    </p>
  );
  else body = (
    <>
      <p className={styles.sectionSub}><strong>{name}</strong> is asking to publish updates signed by your wallet.</p>
      <dl className={`${home.recordFields} ${home.publishNotice}`}>
        <div><dt>App address</dt><dd>{app}</dd></div>
        <div><dt>Wallet</dt><dd>{signers.address.slice(0, 6)}…{signers.address.slice(-4)}</dd></div>
        <div><dt>Repositories</dt><dd>{shownRepos}</dd></div>
        <div><dt>Daily limit</dt><dd>{Number(perDay ?? 100).toLocaleString()} updates</dd></div>
      </dl>
      <p className={styles.sectionSub}>This permission only covers publishing updates to the repositories listed above.</p>
      {!state.token && <button className="appSplashBtn" onClick={connect} disabled={state.busy} type="button">{state.busy ? 'Connecting…' : `Allow ${name}`}</button>}
      {shown && (
        <>
          <p className={styles.sectionSub}>{mcp ? 'Paste this into a terminal. Your agent can publish from then on.' : `Give this to ${name}:`}</p>
          <div className={styles.cmd}><pre>{shown}</pre></div>
          <CopyButton className={styles.copy} text={shown} label={mcp ? 'Copy command' : 'Copy token'} />
          <p className={styles.sectionSub}>
            It's shown once. Keep it like a password: whoever has it can publish to {shownRepos} as you.
            Allowing {name} again makes a new one, and the old one stops working.
          </p>
        </>
      )}
      {state.error && <p className={styles.sectionSub} role="alert">Couldn't connect: {state.error}</p>}
      {state.done && <p className={styles.sectionSub} role="status">{state.done}</p>}
      <p className={`${styles.sectionSub} ${home.repoActions}`}>
        <button type="button" style={linkBtn} onClick={revoke} disabled={state.busy}>Disconnect {name}</button>
        {' · '}
        <button type="button" style={linkBtn} onClick={removeAll} disabled={state.busy}>Stop Fangorn signing for every app</button>
      </p>
    </>
  );

  return (
    <main>
      <section className={`${styles.section} ${styles.connect}`}>
        <h1 className={styles.h2}>Connect an app</h1>
        {body}
      </section>
    </main>
  );
}
