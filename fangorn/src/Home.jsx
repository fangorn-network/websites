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
import { Agents } from './Agents';
import { Made } from './Made';

// #/account: your stuff. A search over everything you've added, the things themselves, the agents you've connected, and
// what they've made for you. Apps, repos, plans and keys aren't on the page: an agent handles those when asked
// (worker/mcp.js), and the technical bits sit in Settings.
// Your personal app, which holds it all (privately, in your `me` repo), is made at sign-in: worker/index.js POST /api/me/app.

function friendlyError(err) {
  const msg = err?.shortMessage || err?.message || String(err);
  return /rejected|denied|closed/i.test(msg) ? 'Cancelled.' : msg;
}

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
  const api = useApi();
  const [note, setNote] = useState(null);
  async function revoke() {
    if (!confirm('Disconnect every agent? Each one needs connecting again.')) return;
    try { await api('DELETE', '/api/tokens'); setNote('Done. Reload to see it.'); } catch (e) { setNote(friendlyError(e)); }
  }
  return (
    <Modal open={open} onClose={onClose} title="Settings" side>
      {me && (
        <Field label="This month">
          <Meter label="uploads" used={Math.min(me.usage.commits, me.limits.commits)} limit={me.limits.commits} />
          <Meter label="storage" used={Math.min(me.usage.bytes, me.limits.bytes)} limit={me.limits.bytes} format={formatBytes} />
          <span className={styles.controlNote}>Free. Past that, uploads start again next month.</span>
        </Field>
      )}
      <Field label="Agents">
        <button className={styles.ghostBtnSm} type="button" onClick={revoke}>Disconnect all</button>
        <span className={styles.controlNote}>If a token leaked and you don’t know which.</span>
        {note && <span className={styles.controlNote} role="status">{note}</span>}
      </Field>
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
      {error && (
        <div className={styles.accountNotice} role="alert">
          <p>Couldn’t set up your space. {error}</p>
          <button className={styles.ghostBtnSm} type="button" onClick={refresh}>Try again</button>
        </div>
      )}
      {!error && !ready && <p className={styles.pending} role="status">Setting up your space…</p>}
      {ready && <MyData />}
      <Agents />
      <Made />
      <Settings open={settings} onClose={() => setSettings(false)} wallet={wallet} me={me} />
    </main>
  );
}
