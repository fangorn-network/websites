import { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { CopyButton } from './CopyButton';
import { Cmd } from './Cmd';
import styles from './Home.module.css';
import { useAuth } from './authContext';
import { DEFAULT_NET, USDC_ADDRESS, fundingOptions, isNet, useBalances } from './fangorn';
import { formatUnits } from 'viem';
import { truncate, explorer, txExplorer, formatBytes } from './format';
import { limitFrom, useApi, useLimit, useRates } from './appsApi';
import { MyData } from './MyData';
import { Tokens, ConnectDialog } from './Agents';
import { SITE_MCP } from './clients';
import { Views } from './Views';
import { AddFunds, LimitInput, RatesNote } from './Apps';
import { usePublisher } from './account';

// #/account: an interface to the protocol, not the product. Most people make a token here and come back rarely, so the
// MCP endpoint and New token sit on top. Below, three tabs: Data (what you've added, searchable), Views (what you own
// over it: your private view, made at sign-in by POST /api/me/app, and any others), Tokens (one per agent).
// Data is a file explorer over every repo you have, private and public (MyData.jsx); #/account/data/<net>/<repo> opens one.
// Pay as you go (where payments are on), wallet, usage against the free tier (src/tiers.js) and the CLI are in Settings.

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

const usd = (n) => `$${(n ?? 0).toFixed(2)}`;
const PAID_FOR = { usage: 'Use past the free tier', topup: 'Top-up', publish: 'Publishes' };

/**
 * Use past the free tier, where payments are on (BILLING=metered): paid from the wallet's USDC up to a monthly limit they
 * set here. This month's use, views paused by the limit or a short wallet, and the last few payments.
 */
function PayAsYouGo({ me, onChanged }) {
  const rates = useRates();
  const [limit, setLimit] = useState(me.limit != null ? String(me.limit) : '');
  const { save, busy, error } = useLimit(onChanged);
  const spend = Object.entries(me.spend ?? {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const payments = (me.payments ?? []).slice(0, 5);
  const typed = limitFrom(limit);
  return (
    <Field label="Pay as you go">
      <span className={styles.controlNote}>Publishes and views past the free ones are paid from your wallet’s USDC. {me.limit == null && 'Nothing is taken until you set a limit.'}</span>
      <LimitInput id="monthly-limit" value={limit} onChange={setLimit} disabled={busy} />
      <button className={styles.ghostBtnSm} type="button" disabled={busy || typed == null || typed === me.limit} onClick={() => save(typed)}>{busy ? 'Saving…' : 'Save limit'}</button>
      {error && <p className={styles.formError} role="alert">{error}</p>}
      <RatesNote rates={rates} />
      {me.stopped?.length > 0 && (
        <p className={styles.formError} role="alert">Paused: {me.stopped.join(', ')}. {me.unfunded ? 'Add USDC to your wallet' : 'Raise your monthly limit'}, and they resume within a few minutes.</p>
      )}
      {spend.length > 0 && (
        <span className={styles.controlNote}>This month: {spend.map(([name, v]) => `${name} ${usd(v)}`).join(' · ')}{me.owed > 0 && ` · ${usd(me.owed)} not collected yet`}</span>
      )}
      {me.credit > 0 && <span className={styles.controlNote}>{usd(me.credit)} left from an earlier top-up is used first.</span>}
      {payments.length > 0 && (
        <div className={styles.colText}>
          {payments.map((p) => (
            <div key={p.at + (p.tx ?? '')} className={styles.controlNote}>
              {new Date(p.at).toLocaleDateString()} · {PAID_FOR[p.kind] ?? p.kind} {usd(p.usd)}
              {p.tx && <> · <a className={styles.resLink} href={txExplorer(p.tx, DEFAULT_NET)} target="_blank" rel="noreferrer">tx ↗</a></>}
            </div>
          ))}
        </div>
      )}
    </Field>
  );
}

function Settings({ open, onClose, wallet, me, onChanged }) {
  const { exportKey } = useAuth();
  const { balances, loading, refresh } = useBalances();
  const usdc = balances?.usdc != null ? Number(formatUnits(balances.usdc, 6)) : null;
  const options = fundingOptions(DEFAULT_NET, USDC_ADDRESS, balances);
  const t = me?.tier;
  return (
    <Modal open={open} onClose={onClose} title="Settings" side>
      {t?.metered && <PayAsYouGo me={me} onChanged={onChanged} />}
      {me?.limits?.publishesPerMonth != null && (
        <Field label="Free tier">
          <Meter label="publishes this month" used={Math.min(me.usage.commits ?? 0, me.limits.publishesPerMonth)} limit={me.limits.publishesPerMonth} />
          <Meter label="storage" used={Math.min(me.usage.stored ?? 0, me.limits.storageBytes)} limit={me.limits.storageBytes} format={formatBytes} />
          {t && <Meter label="views" used={Math.min(t.views, t.free)} limit={t.free} />}
          <span className={styles.controlNote}>
            Publishes start again next month. {t?.metered ? 'Past the free tier you pay as you go.' : 'Pay as you go isn’t on the test network.'} <a className={styles.resLink} href="#/pricing">Pricing</a>
          </span>
        </Field>
      )}
      <Field label="Wallet">
        <div className={styles.inlineValue}>
          <span className={styles.fieldValueMono}>{truncate(wallet, 8, 6)}</span>
          <CopyButton text={wallet} className={styles.ghostBtnSm} />
        </div>
        <div className={styles.inlineValue}>
          {usdc != null && <span className={styles.controlNote}>{usdc.toFixed(2)} USDC</span>}
          <AddFunds onFunded={refresh} />
        </div>
        {DEFAULT_NET === 'base' && !loading && !balances && (
          <button type="button" className={styles.ghostBtnSm} onClick={refresh}>Recheck wallet balance</button>
        )}
        {options.length > 0 && (
          <details className={styles.controlNote}>
            <summary>Already have crypto?</summary>
            <p>Review a quote on Bitpont, a third party that may charge fees. Use the Base wallet above as the destination and check the minimum USDC received.</p>
            {options.map(({ label, href }) => (
              <p key={href}><a className={styles.resLink} href={href} target="_blank" rel="noopener noreferrer">{label} ↗</a></p>
            ))}
            <button type="button" className={styles.ghostBtnSm} onClick={refresh}>Recheck wallet balance</button>
          </details>
        )}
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

/** The repo #/account/data/<net>/<repo> names (older links: #/account/data/<repo>), or null: `me`. */
function openRepo(path) {
  if (path[0] !== 'data') return null;
  const rest = path.slice(isNet(path[1]) && path[2] != null ? 2 : 1).join('/');
  try { return rest ? decodeURIComponent(rest) : null; } catch { return rest; }
}

export default function Home({ path = [] }) {
  const { user, walletReady } = useAuth();
  // Nothing on the page calls the account service until the wallet is made and injected (fresh email logins).
  if (!user?.wallet?.address || !walletReady) return <main className={styles.main}><p className={styles.accountNotice} role="status">Connecting your wallet…</p></main>;
  return <Account key={user.wallet.address} path={path} />; // a new person (the sandbox switch) starts fresh
}

function Account({ path }) {
  const { user, sandbox } = useAuth();
  const wallet = user?.wallet?.address;
  const publisher = usePublisher(wallet, DEFAULT_NET);
  const repoName = openRepo(path);
  const { me, ready, error, refresh } = useMe();
  const [settings, setSettings] = useState(false);
  const [tab, setTab] = useState('data');
  const [opened, setOpened] = useState(repoName);
  if (repoName !== opened) { setOpened(repoName); if (repoName != null) setTab('data'); } // a link to a repo opens Data
  const [made, setMade] = useState(0); // tokens made from the top bar: the Tokens tab reloads its list
  const [newToken, setNewToken] = useState(false); // the New token dialog, opened from the top bar or the Tokens tab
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
        <button className={styles.primaryBtn} type="button" onClick={() => setNewToken(true)}>New token</button>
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
      {tab === 'data' && ready && <MyData wallet={wallet} me={me} publisher={publisher} selected={repoName} onChanged={refresh} />}
      {tab === 'views' && <Views key={ready} />}
      {tab === 'tokens' && <Tokens tick={made} onNew={() => setNewToken(true)} />}
      {newToken && <ConnectDialog onClose={() => setNewToken(false)} onMade={() => setMade((n) => n + 1)} />}
      <Settings open={settings} onClose={() => setSettings(false)} wallet={wallet} me={me} onChanged={refresh} />
    </main>
  );
}
