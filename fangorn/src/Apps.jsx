import { useCallback, useEffect, useState } from 'react';
import styles from './Home.module.css';
import { useAuth } from './authContext';
import { Modal } from './Modal';
import { CopyButton } from './CopyButton';
import { pay402 } from './x402';

// Your apps in the pool (worker/apps.js, /api/apps): the personal one (made at sign-in, follows all your repos) and the
// ones you make by picking repos. Nobody types an address: your own repos are checkboxes, and other people's are added
// from their repo page ("Add to my app"). Named apps are on Pro; the free plan is the personal app.

const NET = 'baseSepolia';
// A follow entry: publisher/repo, the publisher lowercased (as the pool matches them).
export const followOf = (publisher, repo) => `${publisher.toLowerCase()}/${repo}`;
// An app name the pool takes: lowercase letters, numbers, dashes.
const slug = (text) => text.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

/** fetch() against this site's API as the signed-in person. → JSON; { paymentRequired, res } on a 402; throws (with .upgrade) otherwise. */
// `pnpm run local`: the local Worker mocks the pool and Privy, and takes the caller from this header (worker/index.js).
export const LOCAL = import.meta.env.VITE_LOCAL_MOCKS === '1';
export const localHeaders = (address) => (LOCAL && address ? { 'x-local-address': address } : {});

export function useApi() {
  const { getAccessToken, user } = useAuth();
  const address = user?.wallet?.address;
  return useCallback(async (method, path, body, headers = {}) => {
    const res = await fetch(path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await getAccessToken()}`, ...localHeaders(address), ...headers },
      ...(body && { body: JSON.stringify(body) }),
    });
    if (res.status === 402) return { res, paymentRequired: true };
    const out = res.headers.get('content-type')?.includes('json') ? await res.json().catch(() => ({})) : {};
    if (!res.ok) throw Object.assign(new Error(out.error || 'The account service is unavailable. Try again in a moment.'), { upgrade: out.upgrade === true });
    return out;
  }, [getAccessToken, address]);
}

/** Pro, paid up front for a month over x402 (USDC). → { upgrade(), busy, error } */
export function useUpgrade(onDone) {
  const { wallet, user } = useAuth();
  const api = useApi();
  const [state, setState] = useState({ busy: false, error: null });
  const upgrade = async () => {
    setState({ busy: true, error: null });
    try {
      const first = await api('POST', '/api/plan', { months: 1 });
      if (first.paymentRequired) {
        const { headers } = await pay402(first.res, wallet, user.wallet.address);
        const paid = await api('POST', '/api/plan', { months: 1 }, headers);
        if (paid.paymentRequired) throw new Error('The payment didn’t go through.');
      }
      setState({ busy: false, error: null });
      onDone?.();
    } catch (e) {
      setState({ busy: false, error: /rejected|denied|closed/i.test(e?.message ?? '') ? 'Cancelled.' : e?.message ?? String(e) });
    }
  };
  return { upgrade, ...state, ready: Boolean(wallet) };
}

/** Your named apps (the personal one left out): { apps, error, refresh, create, addTo }. */
export function useApps() {
  const api = useApi();
  const [apps, setApps] = useState(null);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    api('GET', '/api/apps').then((o) => { if (!cancelled) { setApps((o.apps ?? []).filter((a) => !a.personal)); setError(null); } },
      (e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [api, tick]);
  const refresh = () => setTick((n) => n + 1);
  const create = async ({ name, follow }) => { const made = await api('POST', '/api/apps', { name: slug(name), title: name.trim(), network: NET, follow }); refresh(); return made; };
  const addTo = async (app, entry) => {
    const follow = app.config.follow ?? [];
    if (follow.includes(entry)) return app;
    const out = await api('PATCH', `/api/apps/${app.name}`, { follow: [...follow, entry] });
    refresh();
    return out;
  };
  return { apps, error, refresh, create, addTo };
}

// What an app is shown as: its title, else its name without the network suffix.
export const appTitle = (a) => a.config?.name || a.name.replace(/-sepolia$/, '');

// The upgrade box, where a free account first tries to make an app.
function UpgradeBox({ onUpgraded }) {
  const { upgrade, busy, error, ready } = useUpgrade(onUpgraded);
  return (
    <div className={styles.upgradeBox}>
      <p className={styles.colText}><b>More apps are on Pro.</b> Free includes your personal app. Pro is $9 a month: up to 3 more apps, 10,000 publishes, 5 GB.</p>
      <button className={styles.primaryBtn} type="button" onClick={upgrade} disabled={busy || !ready}>{busy ? 'Paying…' : 'Upgrade · $9/mo'}</button>
      {error && <p className={styles.formError} role="alert">{error}</p>}
    </div>
  );
}

/**
 * New app: a name and which repos it follows. `repos`: your own ([{ repo }]); `extra`: a follow entry to start with
 * (someone else's repo, from its page) and how to show it.
 */
export function NewAppDialog({ open, onClose, wallet, repos = [], extra, create, onCreated }) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState(() => new Set(extra ? [extra.entry] : []));
  const [state, setState] = useState({ busy: false, error: null, upgrade: false });
  const [made, setMade] = useState(null);

  const options = [
    ...(extra ? [{ entry: extra.entry, label: extra.label }] : []),
    ...repos.map((r) => ({ entry: followOf(wallet, r.repo), label: r.repo })).filter((o) => o.entry !== extra?.entry),
  ];
  const toggle = (entry) => setPicked((s) => { const n = new Set(s); if (n.has(entry)) n.delete(entry); else n.add(entry); return n; });
  const ready = slug(name).length >= 2 && picked.size > 0 && !state.busy;

  async function go(e) {
    e?.preventDefault();
    if (!ready) return;
    setState({ busy: true, error: null, upgrade: false });
    try {
      const app = await create({ name, follow: [...picked] });
      setMade(app);
      setState({ busy: false, error: null, upgrade: false });
      onCreated?.(app);
    } catch (err) {
      setState({ busy: false, error: err.upgrade ? null : err.message, upgrade: err.upgrade });
    }
  }

  if (made) {
    return (
      <Modal open={open} onClose={onClose} title="App ready">
        <p className={styles.colText}><b>{appTitle(made)}</b> is live. Share its link, or add it to your agent.</p>
        <AppLinks app={made} />
        <div className={styles.btnRow}><button className={styles.primaryBtn} type="button" onClick={onClose}>Done</button></div>
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={onClose} title="New app" footer={!state.upgrade && (
      <>
        {state.error && <p className={styles.formError} role="alert">{state.error}</p>}
        <button className={styles.primaryBtn} type="button" onClick={go} disabled={!ready}>{state.busy ? 'Creating…' : 'Create app'}</button>
      </>
    )}>
      {state.upgrade ? <UpgradeBox onUpgraded={() => go()} /> : (
        <form onSubmit={go}>
          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor="app-name">Name</label>
            <input id="app-name" className={styles.input} value={name} onChange={(e) => setName(e.target.value)} placeholder="Kelp surveys" disabled={state.busy} />
          </div>
          <div className={styles.field}>
            <div className={styles.fieldLabel}>Repositories</div>
            {options.length ? options.map((o) => (
              <label key={o.entry} className={styles.checkRow}>
                <input type="checkbox" checked={picked.has(o.entry)} onChange={() => toggle(o.entry)} disabled={state.busy} />
                <span>{o.label}</span>
              </label>
            )) : <p className={styles.colText}>You have no repositories yet. Add data first, or add someone else’s repository from its page.</p>}
            <p className={styles.controlNote}>To add someone else’s, open it from <a className={styles.resLink} href="#/explore">Explore</a> and choose “Add to my app”.</p>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** An app's link to share and its MCP URL. */
export function AppLinks({ app }) {
  return (
    <div className={styles.appLinks}>
      <div className={styles.inlineValue}>
        <a className={styles.resLink} href={app.url} target="_blank" rel="noreferrer">{app.url.replace(/^https?:\/\//, '')} ↗</a>
        <CopyButton text={app.url} label="Copy link" className={styles.ghostBtnSm} />
      </div>
      <div className={styles.inlineValue}>
        <span className={styles.fieldValueMono}>MCP: {app.mcp.replace(/^https?:\/\//, '')}</span>
        <CopyButton text={app.mcp} label="Copy" className={styles.ghostBtnSm} />
      </div>
    </div>
  );
}

/** "Add to my app" for one repo (its public page): into one of your apps, or a new one starting with it. */
export function AddToApp({ publisher, repo }) {
  const { ready, authenticated, login, user } = useAuth();
  const [open, setOpen] = useState(false);
  if (!ready) return null;
  if (!authenticated) return <button className={styles.ghostBtn} type="button" onClick={login}>Add to my app</button>;
  return (
    <>
      <button className={styles.ghostBtn} type="button" onClick={() => setOpen(true)}>Add to my app</button>
      {open && <AddToAppDialog onClose={() => setOpen(false)} wallet={user?.wallet?.address} entry={followOf(publisher, repo)} label={repo} />}
    </>
  );
}

function AddToAppDialog({ onClose, wallet, entry, label }) {
  const { apps, error, create, addTo } = useApps();
  const [making, setMaking] = useState(false);
  const [state, setState] = useState({ busy: null, error: null, done: null });

  if (making || (apps && !apps.length)) {
    return <NewAppDialog open onClose={onClose} wallet={wallet} extra={{ entry, label }} create={create} />;
  }
  async function add(app) {
    setState({ busy: app.name, error: null, done: null });
    try { setState({ busy: null, error: null, done: await addTo(app, entry) }); }
    catch (e) { setState({ busy: null, error: e.message, done: null }); }
  }
  return (
    <Modal open onClose={onClose} title={`Add ${label} to an app`}>
      {state.done ? <>
        <p className={styles.colText}><b>{label}</b> is in <b>{appTitle(state.done)}</b>. Its records are searchable there in a minute or two.</p>
        <AppLinks app={state.done} />
        <div className={styles.btnRow}><button className={styles.primaryBtn} type="button" onClick={onClose}>Done</button></div>
      </> : <>
        {error && <p className={styles.formError} role="alert">{error}</p>}
        {!apps && !error && <p className={styles.pending} role="status">Loading your apps…</p>}
        {apps?.map((a) => {
          const has = (a.config.follow ?? []).includes(entry);
          return (
            <div key={a.name} className={styles.appRow}>
              <span className={styles.cellName}>{appTitle(a)}</span>
              <button className={styles.ghostBtnSm} type="button" disabled={has || !!state.busy} onClick={() => add(a)}>
                {has ? 'Added' : state.busy === a.name ? 'Adding…' : 'Add'}
              </button>
            </div>
          );
        })}
        {state.error && <p className={styles.formError} role="alert">{state.error}</p>}
        <div className={styles.btnRow}><button className={styles.ghostBtnSm} type="button" onClick={() => setMaking(true)}>New app with {label}</button></div>
      </>}
    </Modal>
  );
}
