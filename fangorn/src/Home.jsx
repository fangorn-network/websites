import { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { CopyButton } from './CopyButton';
import { Cmd } from './Cmd';
import styles from './Home.module.css';
import { useAuth } from './authContext';
import { DEFAULT_NET } from './fangorn';
import { truncate, explorer, formatBytes } from './format';
import { useApi } from './Apps';
import { MyData } from './MyData';
import { Tokens, useNewToken, SITE_MCP } from './Agents';
import { Views } from './Views';

// #/account: an interface to the protocol, not the product. Most people make a token here and come back rarely, so the
// MCP endpoint and New token sit on top. Below, three tabs: Data (what you've added, searchable), Views (what you own
// over it: your private view, made at sign-in by POST /api/me/app, and any others), Tokens (one per agent).
// Wallet, usage and the CLI are in Settings.

function Field({ label, children }) {
  return (
    <div className={styles.field}>
      <div className={styles.fieldLabel}>{label}</div>
      {children}
    </div>
  );
}

/** Their account, with their personal app made if it isn't there: { me, ready, error, refresh }. */
function useMe() {
  const api = useApi();
  const [me, setMe] = useState(null);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    // POST, not GET: the first visit makes the app. Every visit after, it's already there and this just reads.
    api('POST', '/api/me/app').then((m) => { if (!cancelled) { setMe(m); setError(null); } }, (e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [api, tick]);
  const ready = Boolean(me?.apps?.some((a) => a.name === me.personal));
  return { me, ready, error, refresh: () => setTick((n) => n + 1) };
}

function Meter({ label, used, limit, format = (n) => n.toLocaleString() }) {
  const pct = Math.min(100, (used / limit) * 100);
  return (
    <div className={styles.usageItem}>
      <div className={styles.meterTrack}><div className={`${styles.meterFill} ${pct >= 100 ? styles.meterFull : ''}`} style={{ width: `${pct}%` }} /></div>
      <span className={styles.controlNote}>{format(used)} of {format(limit)} {label}</span>
    </div>
  );
}

const CLI = `npm i -g @fangorn-network/sdk
fangorn init`;

function Settings({ open, onClose, wallet, me }) {
  const { exportKey } = useAuth();
  return (
    <Modal open={open} onClose={onClose} title="Settings" side>
      {me && (
        <Field label="This month">
          <Meter label="uploads" used={Math.min(me.usage.commits, me.limits.commits)} limit={me.limits.commits} />
          <Meter label="storage" used={Math.min(me.usage.bytes, me.limits.bytes)} limit={me.limits.bytes} format={formatBytes} />
          <span className={styles.controlNote}>Free. Past that, uploads start again next month.</span>
        </Field>
      )}
      <Field label="Wallet">
        <div className={styles.inlineValue}>
          <span className={styles.fieldValueMono}>{truncate(wallet, 8, 6)}</span>
          <CopyButton text={wallet} className={styles.ghostBtnSm} />
        </div>
        <a className={styles.resLink} href={explorer(wallet, DEFAULT_NET)} target="_blank" rel="noreferrer">View on Basescan ↗</a>
      </Field>
      <Field label="Command line">
        <p className={styles.colText}>For developers: the CLI signs with your wallet’s key. Anyone with the key controls your wallet, so paste it only into your own terminal.</p>
        <Cmd text={CLI} />
        {exportKey
          ? <button className={styles.ghostBtnSm} type="button" onClick={() => exportKey().catch(() => {})}>Copy my private key</button>
          : <p className={styles.colText}>You signed in with your own wallet: export the key from it.</p>}
      </Field>
    </Modal>
  );
}

export default function Home() {
  const { user, walletReady } = useAuth();
  // Nothing on the page calls the account service until the wallet is made and injected (fresh email logins).
  if (!user?.wallet?.address || !walletReady) return <main className={styles.main}><p className={styles.accountNotice} role="status">Connecting your wallet…</p></main>;
  return <Account key={user.wallet.address} />; // a new person (the sandbox switch) starts fresh
}

function Account() {
  const { user, sandbox } = useAuth();
  const wallet = user?.wallet?.address;
  const { me, ready, error, refresh } = useMe();
  const [settings, setSettings] = useState(false);
  const [tab, setTab] = useState('data');
  const [made, setMade] = useState(0); // tokens made from the top bar: the Tokens tab reloads its list
  const newToken = useNewToken(() => setMade((n) => n + 1));
  const TABS = [['data', 'Data'], ['views', 'Views'], ['tokens', 'Tokens']];

  return (
    <main className={`${styles.main} ${styles.account}`}>
      <div className={styles.accountBar}>
        {sandbox && (
          <select className={styles.input} value={sandbox.as} onChange={(e) => sandbox.switchTo(e.target.value)} aria-label="Sandbox account">
            {sandbox.names.map((n) => <option key={n} value={n}>sandbox: {n}</option>)}
          </select>
        )}
        <button className={styles.ghostBtnSm} type="button" onClick={() => setSettings(true)}>Settings</button>
      </div>
      <div className={styles.connectStrip}>
        <div className={styles.inlineValue}>
          <span className={styles.fieldLabel}>MCP</span>
          <span className={styles.fieldValueMono}>{SITE_MCP}</span>
          <CopyButton text={SITE_MCP} className={styles.ghostBtnSm} />
        </div>
        <button className={styles.primaryBtn} type="button" onClick={newToken.open}>New token</button>
      </div>
      <nav className={styles.tabs} role="tablist" aria-label="Account">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={`${styles.tab} ${tab === k ? styles.tabOn : ''}`} onClick={() => setTab(k)}>{label}</button>
        ))}
      </nav>
      {error && (
        <div className={styles.accountNotice} role="alert">
          <p>Couldn’t set up your space. {error}</p>
          <button className={styles.ghostBtnSm} type="button" onClick={refresh}>Try again</button>
        </div>
      )}
      {tab === 'data' && !error && !ready && <p className={styles.pending} role="status">Setting up your space…</p>}
      {tab === 'data' && ready && <MyData />}
      {tab === 'views' && <Views key={ready} />}
      {tab === 'tokens' && <Tokens tick={made} onNew={newToken.open} />}
      {newToken.dialog}
      <Settings open={settings} onClose={() => setSettings(false)} wallet={wallet} me={me} />
    </main>
  );
}
