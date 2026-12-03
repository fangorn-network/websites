import { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { CopyButton } from './CopyButton';
import { Cmd } from './Cmd';
import styles from './Home.module.css';
import { useAuth } from './authContext';
import { DEFAULT_NET, isNet } from './fangorn';
import { truncate, explorer, formatBytes } from './format';
import { usePublisher } from './account';
import { useApi, useRates } from './Apps';
import { MyData, useMine } from './MyData';
import { Agents } from './Agents';
import { YourApps } from './YourApps';
import { RepoTable, RepoView, dataHref } from './PublicRepos';
import { AddDataModal } from './AddData';

// #/account: one screen, in the order people use it.
//   Your data   your private `me` repo, opened: search, preview, download, add (MyData.jsx; read through worker/mine.js)
//   Agents      one server and one token per agent (Agents.jsx); an agent does the rest by asking, apps included
//   Your apps   apps over the data you pick (YourApps.jsx): the one thing that costs money past the free tier
//   Public repos, if you have any (PublicRepos.jsx), then your plan. Wallet, CLI and revoke-all are in Settings.
// Your personal app (which holds `me`) is made at sign-in: worker/index.js POST /api/me/app.
// Testnet only for now: uploads are relayed (Fangorn pays the gas), so there's no wallet funding here.

const PERSONAL = 'me';

// A failure, said plainly. viem attaches .shortMessage; Privy's rejections say "rejected"/"denied".
function friendlyError(err) {
  const msg = err?.shortMessage || err?.message || String(err);
  if (/rejected|denied|closed/i.test(msg)) return 'Cancelled.';
  return msg;
}

function Field({ label, children }) {
  return (
    <div className={styles.field}>
      <div className={styles.fieldLabel}>{label}</div>
      {children}
    </div>
  );
}

// ── The account (/api/me) ───────────────────────────────────────────────────

/** Their account, with their personal app made if it isn't there: { me, app, error, refresh }. */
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
  const app = me?.apps?.find((a) => a.name === me.personal) ?? null;
  return { me, app, error, refresh: () => setTick((n) => n + 1) };
}

// ── Plan ────────────────────────────────────────────────────────────────────

function Meter({ label, used, limit, format = (n) => n.toLocaleString() }) {
  const pct = Math.min(100, (used / limit) * 100);
  return (
    <div className={styles.usageItem}>
      <div className={styles.meterTrack}><div className={`${styles.meterFill} ${pct >= 100 ? styles.meterFull : ''}`} style={{ width: `${pct}%` }} /></div>
      <span className={styles.controlNote}>{format(used)} of {format(limit)} {label}</span>
    </div>
  );
}

// Pay as you go: a free allowance each month, then each publish is paid for when it's made (worker/meter.js PRICES,
// over x402). A comped Pro account (COMP_ADDRESSES, testnet) shows Pro's bigger allowance.
function PlanStrip({ me }) {
  const rates = useRates();
  if (!me || !rates) return null;
  const pro = me.plan === 'pro', free = !rates.metered && !pro;
  const paid = me.usage.paid?.usd ?? 0;
  return (
    <section className={styles.planStrip} aria-label="Plan">
      <div className={styles.planName}>
        <span className={styles.colTitle}>{pro ? 'Pro' : free ? 'Free' : 'Pay as you go'}</span>
        <span className={styles.controlNote}>{pro && me.paidThrough ? `Through ${new Date(me.paidThrough).toLocaleDateString()}` : 'This month'}</span>
      </div>
      <Meter label="free publishes" used={Math.min(me.usage.commits, me.limits.commits)} limit={me.limits.commits} />
      <Meter label="free storage" used={Math.min(me.usage.bytes, me.limits.bytes)} limit={me.limits.bytes} format={formatBytes} />
      <div className={styles.planAction}>
        <span className={styles.controlNote}>{free ? 'Free on testnet. Past that, publishing resumes next month.' : `Past that: ${PRICE_NOTE}, paid in USDC as you publish.`}</span>
        {paid > 0 && <span className={styles.controlNote}>Paid this month: ${paid.toFixed(2)} for {me.usage.paid.commits} {me.usage.paid.commits === 1 ? 'publish' : 'publishes'}.</span>}
      </div>
    </section>
  );
}

// worker/meter.js PRICES, said plainly.
const PRICE_NOTE = '$0.01 a publish plus $0.05 a MB';

// ── Settings ────────────────────────────────────────────────────────────────

const CLI_PUBLISH = `fangorn repo init my-data
fangorn add .
fangorn commit
fangorn push`;

function Settings({ open, onClose, wallet, app }) {
  const { exportKey } = useAuth();
  const api = useApi();
  const [note, setNote] = useState(null);
  async function revoke() {
    if (!confirm('Revoke every token? Every connected agent stops working.')) return;
    try { await api('DELETE', '/api/tokens'); setNote('Revoked. Reload to see it.'); } catch (e) { setNote(friendlyError(e)); }
  }
  return (
    <Modal open={open} onClose={onClose} title="Settings" side>
      <Field label="Wallet">
        <div className={styles.inlineValue}>
          <span className={styles.fieldValueMono}>{truncate(wallet, 8, 6)}</span>
          <CopyButton text={wallet} className={styles.ghostBtnSm} />
        </div>
        <a className={styles.resLink} href={explorer(wallet, DEFAULT_NET)} target="_blank" rel="noreferrer">View on Basescan ↗</a>
      </Field>
      {app && (
        <Field label="Your personal app">
          <span className={styles.fieldValueMono}>{app.name}</span>
          <span className={styles.controlNote}>Holds your data (the <code>me</code> repo) on Base Sepolia, encrypted. Free, and read only with your own tokens.</span>
        </Field>
      )}
      <Field label="Every token">
        <button className={styles.ghostBtnSm} type="button" onClick={revoke}>Revoke all</button>
        <span className={styles.controlNote}>If one leaked and you don’t know which. Each agent then needs a new one.</span>
        {note && <span className={styles.controlNote} role="status">{note}</span>}
      </Field>
      <Field label="Command line">
        <p className={styles.colText}>For big uploads or scripts. The CLI signs with your wallet’s key and pays its own gas (Base Sepolia ETH).</p>
        <Cmd text={'npm i -g @fangorn-network/sdk\nfangorn init'} />
        <p className={styles.colText}>
          Pick Base Sepolia and paste your key. Anyone with the key controls your wallet: paste it only into your own terminal.
        </p>
        {exportKey
          ? <button className={styles.ghostBtnSm} type="button" onClick={() => exportKey().catch(() => {})}>Copy my private key</button>
          : <p className={styles.colText}>You signed in with your own wallet: export the key from it.</p>}
        <Cmd text={CLI_PUBLISH} />
      </Field>
    </Modal>
  );
}

// ── The page ────────────────────────────────────────────────────────────────

export default function Home(props) {
  const { user, walletReady } = useAuth();
  // Nothing on the page calls the account service until the wallet is made and injected (fresh email logins).
  if (!user?.wallet?.address || !walletReady) return <main className={styles.main}><p className={styles.accountNotice} role="status">Connecting your wallet…</p></main>;
  return <Account {...props} />;
}

/** Your data, once your personal app is there to read it from. */
function DataSection({ ready, appError, onRetry, onAdd, added }) {
  if (appError) {
    return (
      <section className={styles.section} aria-label="Your data">
        <h2 className={styles.h2}>Your data</h2>
        <p className={styles.formError} role="alert">Couldn’t set up your personal app. {appError}</p>
        <button className={styles.ghostBtnSm} type="button" onClick={onRetry}>Try again</button>
      </section>
    );
  }
  if (!ready) return <section className={styles.section} aria-label="Your data"><h2 className={styles.h2}>Your data</h2><p className={styles.pending} role="status">Setting up…</p></section>;
  return <MineSection onAdd={onAdd} added={added} />;
}

// Its own component, so useMine (and its reads) starts only once the personal app exists. `added` re-reads after an upload.
function MineSection({ onAdd, added }) {
  return <MyData mine={useMine(added)} onAdd={onAdd} />;
}

function Account({ path = [] }) {
  const { user } = useAuth();
  const wallet = user?.wallet?.address;
  const publisher = usePublisher(wallet, DEFAULT_NET);
  const { me, app, error: appError, refresh: refreshMe } = useMe();
  const [adding, setAdding] = useState(null); // null closed, else { repo }
  const [settings, setSettings] = useState(false);
  const [added, setAdded] = useState(0);

  // #/account/data/<net>/<repo> opens one public repo (older links: #/account/data/<repo>). Anything else is the overview.
  let open = null;
  if (path[0] === 'data') {
    const rest = path.slice(isNet(path[1]) && path[2] != null ? 2 : 1).join('/');
    try { open = rest ? decodeURIComponent(rest) : null; } catch { open = rest; }
  }
  const { repos, error } = publisher;
  const publicRepos = repos?.filter((r) => r.repo !== PERSONAL) ?? null;
  const repo = open != null ? publicRepos?.find((r) => r.repo === open) : null;

  if (open != null) {
    return (
      <main className={styles.main}>
        <div className={styles.repoHeading}>
          <a href={dataHref()} className={styles.resLink}>Your account</a>
          <h2 className={styles.h2}>{open}</h2>
        </div>
        {error && <p className={styles.formError} role="alert">Couldn’t load your repos. {error}</p>}
        {publicRepos === null && !error && <p className={styles.accountNotice} role="status">Loading…</p>}
        {publicRepos && !repo && <p className={styles.accountNotice}>This repository isn’t in your account.</p>}
        {repo && <RepoView key={repo.repo} repo={repo} address={wallet} onAdd={() => setAdding({ repo: repo.repo })} />}
        {adding && <AddDataModal key={adding.repo ?? ''} onClose={() => setAdding(null)} target={adding.repo} wallet={wallet} repos={publicRepos} onDone={() => { publisher.refresh(); refreshMe(); }} />}
      </main>
    );
  }

  return (
    <main className={styles.main}>
      <header className={styles.accountHeader}>
        <div>
          <h1 className={styles.h1}>Your account</h1>
          <p className={styles.sub}>Your private data, the agents that use it, and your apps.</p>
        </div>
        <button className={styles.ghostBtnSm} type="button" onClick={() => setSettings(true)}>Settings</button>
      </header>

      <DataSection ready={Boolean(app)} appError={appError} onRetry={refreshMe} onAdd={() => setAdding({ repo: null })} added={added} />

      <Agents />

      <YourApps wallet={wallet} repos={publicRepos} me={me} onChanged={refreshMe} onAddData={(r) => setAdding({ repo: r })} />

      {publicRepos?.length > 0 && (
        <section className={styles.section} aria-label="Public repos">
          <h2 className={styles.h2}>Public repos</h2>
          <RepoTable repos={publicRepos} />
        </section>
      )}

      <PlanStrip me={me} />

      {adding && <AddDataModal
        key={adding.repo ?? ''}
        onClose={() => setAdding(null)}
        target={adding.repo}
        wallet={wallet}
        repos={publicRepos}
        onDone={() => { publisher.refresh(); refreshMe(); setAdded((n) => n + 1); }}
      />}
      <Settings open={settings} onClose={() => setSettings(false)} wallet={wallet} app={app} />
    </main>
  );
}
