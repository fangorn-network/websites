import { useCallback, useEffect, useState } from 'react';
import styles from './Home.module.css';
import { useAuth } from './authContext';
import { Modal } from './Modal';
import { CopyButton } from './CopyButton';
import { followRule, followKind } from './deploy';
import { pay402, refusalOf, usdcIn } from './x402';
import { truncate } from './format';

// Your apps in the pool (worker/apps.js, /api/apps): the personal one (made at sign-in, follows your "me" repo) and the
// ones you make. An app follows rules (src/deploy.js followRule): your own repos are checkboxes, "everything you
// publish" is one more, and rules for anyone's repos (every repo with a name, everything a publisher publishes, one
// repo) are added by kind. From a repo's page, "Add to my app" offers that repo, its name from anyone, or its publisher.
// The personal app is free. Every other app (up to 3) runs on a prepaid USDC balance and is billed by what it uses
// (worker/billing.js): useTopUp adds to it, useRates says what an app costs. Any named app can be public or paid
// (AccessField): paid charges per search, tool call or download over x402, paid to the owner (a split when there's a fee).

const NET = 'baseSepolia';
// A follow entry: publisher/repo, the publisher lowercased (as the pool matches them).
export const followOf = (publisher, repo) => `${publisher.toLowerCase()}/${repo}`;
// An app name the pool takes: lowercase letters, numbers, dashes.
// A repo name is what people and agents see; keep it to what a URL doesn't quote.
export const REPO_NAME = /^[a-z0-9][a-z0-9._-]{1,62}$/;
const DESCRIPTION_MAX = 500; // the pool takes up to 4,000 (src/deploy.js); a card's description reads best short
const slug = (text) => text.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

/** fetch() against this site's API as the signed-in person. → JSON; { paymentRequired, res } on a 402; throws otherwise. */
// `pnpm run local`: the local Worker mocks the pool and Privy, and takes the caller from this header (worker/index.js).
export const LOCAL = import.meta.env.VITE_LOCAL_MOCKS === '1';
export const localHeaders = (address) => (LOCAL && address ? { 'x-local-address': address } : {});

const WALLET_WAIT = [500, 1000, 2000, 2000, 3000, 3000, 4000];

export function useApi() {
  const { getAccessToken, user } = useAuth();
  const address = user?.wallet?.address;
  return useCallback(async (method, path, body, headers = {}) => {
    const send = async () => fetch(path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await getAccessToken()}`, ...localHeaders(address), ...headers },
      ...(body && { body: JSON.stringify(body) }),
    });
    let res = await send();
    // A wallet Privy just made can take a few seconds to show up on Privy's server, which the Worker asks
    // (worker/index.js walletOf/addressOf → 403 "…no wallet…"). Wait for it rather than failing the first visit.
    for (const ms of WALLET_WAIT) {
      if (res.status !== 403 || !/no (Fangorn )?wallet/.test(await res.clone().text().catch(() => ''))) break;
      await new Promise((r) => setTimeout(r, ms));
      res = await send();
    }
    if (res.status === 402) return { res, paymentRequired: true };
    const out = res.headers.get('content-type')?.includes('json') ? await res.json().catch(() => ({})) : {};
    if (!res.ok) throw new Error(out.error || 'The account service is unavailable. Try again in a moment.');
    return out;
  }, [getAccessToken, address]);
}

/** A top-up of the apps balance, paid over x402 in USDC. → { topUp(usd), busy, error } */
export function useTopUp(onDone) {
  const { wallet, user } = useAuth();
  const api = useApi();
  const [state, setState] = useState({ busy: null, error: null });
  const topUp = async (usd) => {
    setState({ busy: usd, error: null });
    try {
      const first = await api('POST', '/api/balance', { usd });
      if (first.paymentRequired) {
        const { headers } = await pay402(first.res, wallet, user.wallet.address, { maxUsd: usd });
        const paid = await api('POST', '/api/balance', { usd }, headers);
        if (paid.paymentRequired) throw new Error(`The payment didn’t go through: ${await refusalOf(paid.res) ?? 'the facilitator refused it'}.`);
      }
      setState({ busy: null, error: null });
      onDone?.();
    } catch (e) {
      setState({ busy: null, error: /rejected|denied|closed/i.test(e?.message ?? '') ? 'Cancelled.' : e?.message ?? String(e) });
    }
  };
  return { topUp, ...state, ready: Boolean(wallet) };
}

/** What an app costs to run (GET /api/rates): { idleMonth, per1kRecords, per1kSearches, searchIndex, minBalance, topUps }. */
let ratesCache;
export function useRates() {
  const [rates, setRates] = useState(ratesCache ?? null);
  useEffect(() => {
    if (ratesCache) return;
    let stop = false;
    fetch('/api/rates').then((r) => r.json()).then((r) => { ratesCache = r; if (!stop) setRates(r); }, () => {});
    return () => { stop = true; };
  }, []);
  return rates;
}

const money = (n) => (n < 0.01 ? `$${n.toFixed(4).replace(/0+$/, '')}` : `$${n.toFixed(2)}`);

/** The rates, in a sentence. */
export function RatesNote({ rates }) {
  if (!rates) return null;
  return (
    <p className={styles.controlNote}>
      Billed by use, at cost to us plus a margin: about {money(rates.idleMonth)} a month to keep an app running, {money(rates.per1kRecords)} per
      1,000 records indexed, and {money(rates.per1kSearches)} per 1,000 searches (of {rates.searchIndex.toLocaleString()} records). It pauses at $0.
    </p>
  );
}

// Selling an app's reads (worker/apps.js prices): a paid app charges the same price for every search, MCP tool call and
// full download (view.json), over x402, in USDC paid to its owner: straight to their wallet while there's no fee
// (rates.feeBps 0), else into their split (worker/splits.js), which sends them their share and Fangorn its fee on chain. Connecting an agent (MCP initialize, tools/list) stays free.
export const PAID_ROUTES = ['GET /search', 'POST /mcp/*', 'GET /view.json'];
/** A price per call (USD) → the prices /api/apps takes; none → {} (public). */
export const pricesOf = (usd) => (usd ? Object.fromEntries(PAID_ROUTES.map((r) => [r, `$${Number(usd.toFixed(6))}`])) : {});
/** An app's price per call (USD), or null when it's public. */
export function priceOf(app) {
  const p = app?.config?.x402?.routes?.['GET /search'];
  const s = typeof p === 'object' ? p?.price : p;
  return s ? Number(String(s).replace('$', '')) : null;
}
const PRICE_STEPS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1];
const CALL_STEPS = [10, 30, 100, 300, 1000, 3000, 10_000, 30_000, 100_000];
const nearest = (steps, v) => steps.reduce((best, s, i) => (Math.abs(Math.log(s / v)) < Math.abs(Math.log(steps[best] / v)) ? i : best), 0);
const usd = (n) => (n > 0 && n < 0.01 ? `$${n.toFixed(4).replace(/0+$/, '')}` : `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const MIN_PRICE = 0.001, MAX_PRICE = 100;
export const priceError = (p) => (p == null || (p >= MIN_PRICE && p <= MAX_PRICE) ? null : `A price from $${MIN_PRICE} to $${MAX_PRICE} a call.`);

/** What a paid app would earn: per 1,000 calls, and a month at a number of calls a day (a slider). */
function Earnings({ price, setPrice, rates, disabled }) {
  const [calls, setCalls] = useState(300);
  const fee = (rates?.feeBps ?? 0) / 10_000;
  const month = calls * 30, gross = month * price;
  const serving = rates?.metered ? (rates.per1kSearches * month) / 1000 : null; // only where views are billed
  return (
    <div className={styles.earnings}>
      <label className={styles.sliderRow}>
        <span className={styles.controlNote}>Price</span>
        <input type="range" min={0} max={PRICE_STEPS.length - 1} value={nearest(PRICE_STEPS, price)} disabled={disabled}
          onChange={(e) => setPrice(PRICE_STEPS[Number(e.target.value)])} aria-label="Price per call" />
        <span className={styles.sliderValue}>{usd(price)} a call</span>
      </label>
      <label className={styles.sliderRow}>
        <span className={styles.controlNote}>Calls a day</span>
        <input type="range" min={0} max={CALL_STEPS.length - 1} value={nearest(CALL_STEPS, calls)} disabled={disabled}
          onChange={(e) => setCalls(CALL_STEPS[Number(e.target.value)])} aria-label="Calls a day" />
        <span className={styles.sliderValue}>{calls.toLocaleString()}</span>
      </label>
      <p className={styles.controlNote}>
        1,000 calls: {fee > 0 && <>{usd(price * 1000)} paid, {usd(price * 1000 * fee)} to Fangorn ({Math.round(fee * 100)}%), </>}<b>{usd(price * 1000 * (1 - fee))} to you</b>.
      </p>
      <p className={styles.controlNote}>
        A month at {calls.toLocaleString()} a day: <b>{usd(gross * (1 - fee))} to you</b>
        {serving != null && <>, and serving them costs about {usd(serving)} from your app balance</>}.
      </p>
    </div>
  );
}

/**
 * Public or paid, and the price per call. `price`: USD or null (public); `onChange(price)`.
 */
export function AccessField({ price, onChange, rates, disabled, id = 'access' }) {
  const [last, setLast] = useState(price ?? 0.01); // the price to come back to after switching to public and back
  const paid = price != null;
  const testnet = rates?.network === 'eip155:84532', fee = rates?.feeBps > 0;
  const set = (p) => { setLast(p); onChange(p); };
  return (
    <div className={styles.field}>
      <div className={styles.fieldLabel}>Access</div>
      <label className={styles.checkRow}>
        <input type="radio" name={id} checked={!paid} onChange={() => onChange(null)} disabled={disabled} />
        <span>Free <span className={styles.controlNote}>· anyone can search it and use its MCP server</span></span>
      </label>
      <label className={styles.checkRow}>
        <input type="radio" name={id} checked={paid} onChange={() => onChange(last)} disabled={disabled} />
        <span>Paid <span className={styles.controlNote}>· agents pay per search, tool call or download, in USDC</span></span>
      </label>
      {paid && <>
        <div className={styles.inlineValue}>
          <span className={styles.controlNote}>$</span>
          <input className={`${styles.input} ${styles.priceInput}`} type="number" min={MIN_PRICE} max={MAX_PRICE} step="0.001" value={price}
            disabled={disabled} aria-label="Price per call in USD" onChange={(e) => set(e.target.value === '' ? 0 : Number(e.target.value))} />
          <span className={styles.controlNote}>a call</span>
        </div>
        {priceError(price) && <p className={styles.formError} role="alert">{priceError(price)}</p>}
        <Earnings price={price || MIN_PRICE} setPrice={set} rates={rates} disabled={disabled} />
        <p className={styles.controlNote}>
          Paid{testnet ? ' in test USDC on Base Sepolia' : ' on Base'}{fee
            ? ' into a split contract that sends you your share and Fangorn its fee'
            : ' straight to your wallet, with no fee taken'}; Fangorn never holds your earnings. Your records stay public on Fangorn: what’s sold is this view’s search.
        </p>
      </>}
    </div>
  );
}

/** The signed-in wallet's USDC on the network payments are taken on (rates.network), in USD, or null while unknown. */
function useWalletUsdc(network, refresh) {
  const { user } = useAuth();
  const address = user?.wallet?.address;
  const [usdc, setUsdc] = useState(null);
  useEffect(() => {
    if (!network || !address) return;
    let stop = false;
    usdcIn(network, address).then((n) => { if (!stop) setUsdc(n); }, () => {});
    return () => { stop = true; };
  }, [network, address, refresh]);
  return usdc;
}

/** Whether a new app's agent card is in Fangorn's registry (worker/cards.js), with a retry when it didn't bind. */
function CardNote({ app, onBound }) {
  const api = useApi();
  const [state, setState] = useState({ busy: false, error: null });
  if (app.card) return <p className={styles.controlNote}>Agents can find it in Fangorn’s registry in a minute or two.</p>;
  if (!app.cardError) return null;
  async function retry() {
    setState({ busy: true, error: null });
    try { onBound((await api('POST', `/api/apps/${app.name}/card`)).card); }
    catch (e) { setState({ busy: false, error: e.message }); }
  }
  return (
    <div className={styles.btnRow}>
      <span className={styles.controlNote}>It isn’t listed in Fangorn’s registry yet: {state.error ?? app.cardError}</span>
      <button className={styles.ghostBtnSm} type="button" disabled={state.busy} onClick={retry}>{state.busy ? 'Listing…' : 'Try again'}</button>
    </div>
  );
}

/** Top-up buttons for the apps balance, paid from the wallet's USDC. */
export function TopUp({ onDone, rates, label = 'Top up' }) {
  const [paid, setPaid] = useState(0);
  const { topUp, busy, error, ready } = useTopUp(() => { setPaid((n) => n + 1); onDone?.(); });
  const usdc = useWalletUsdc(rates?.network, paid);
  const amounts = rates?.topUps ?? [5, 20, 50];
  return (
    <div className={styles.topUp}>
      <div className={styles.btnRow}>
        {usdc != null && <span className={styles.controlNote}>Wallet: {usdc.toFixed(2)} USDC ·</span>}
        <span className={styles.controlNote}>{label}</span>
        {amounts.map((usd) => (
          <button key={usd} className={styles.ghostBtnSm} type="button" disabled={!ready || busy != null} onClick={() => topUp(usd)}>
            {busy === usd ? 'Paying…' : `$${usd}`}
          </button>
        ))}
      </div>
      {error && <p className={styles.formError} role="alert">{error}</p>}
    </div>
  );
}

/** Your named apps (the personal one left out, unless withPersonal): { apps, error, refresh, create, addTo }. */
export function useApps({ withPersonal = false } = {}) {
  const api = useApi();
  const [apps, setApps] = useState(null);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    api('GET', '/api/apps').then((o) => { if (!cancelled) { setApps((o.apps ?? []).filter((a) => withPersonal || !a.personal)); setError(null); } },
      (e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [api, tick, withPersonal]);
  const refresh = () => setTick((n) => n + 1);
  // description: the app's `instructions`, which agents get when they connect and its agent card gives as its
  // description (worker/cards.js).
  const create = async ({ name, follow, price, description, private: isPrivate }) => {
    const about = description?.trim();
    const made = await api('POST', '/api/apps', {
      name: slug(name), title: name.trim(), network: NET, follow, ...(about && { instructions: about }), ...(price && { prices: pricesOf(price) }),
      ...(isPrivate && { private: true }),
    });
    refresh();
    return made;
  };
  const addTo = async (app, entry) => {
    const follow = app.config.follow ?? [];
    if (follow.includes(entry)) return app;
    const out = await api('PATCH', `/api/apps/${app.name}`, { follow: [...follow, entry] });
    refresh();
    return out;
  };
  return { apps, error, refresh, create, addTo };
}

/** A follow rule in words. `me`: the signed-in address, so their own read as "you". */
export function describeFollow(rule, me) {
  const k = followKind(rule);
  const who = (p) => (me && p === me.toLowerCase() ? 'you' : truncate(p, 6, 4));
  switch (k.kind) {
    case 'repo': return me && k.publisher === me.toLowerCase() ? k.repo : `${k.repo} · ${who(k.publisher)}`;
    case 'publisher': return who(k.publisher) === 'you' ? 'Everything you publish' : `Everything ${who(k.publisher)} publishes`;
    case 'publisherPrefix': return `${who(k.publisher) === 'you' ? 'Your repos' : `${who(k.publisher)}’s repos`} starting “${k.prefix}”`;
    case 'name': return `Every repo named “${k.repo}”, from anyone`;
    default: return `Every repo starting “${k.prefix}”, from anyone`;
  }
}

/** An app's rules, shortly: the first few in words, then how many more. */
export function followSummary(follow = [], me, most = 3) {
  const words = follow.slice(0, most).map((f) => describeFollow(f, me));
  return follow.length > most ? `${words.join(' · ')} · ${follow.length - most} more` : words.join(' · ');
}

// What an app is shown as: its title, else its name without the network suffix.
export const appTitle = (a) => a.config?.name || a.name.replace(/-sepolia$/, '');

// Rules for anyone's repos, by kind: what to type, and the rule it makes.
const RULE_KINDS = [
  ['name', 'Repo name, from anyone', 'kelp-surveys', 'Every publisher’s repo with this name, now and later. End it with * for a prefix: kelp-*.', (t) => t.replace(/^\*\//, '')],
  ['publisher', 'Everything from a publisher', '0x…', 'Every repo this address publishes, now and later.', (t) => `${t.replace(/\/\*?$/, '')}/*`],
  ['repo', 'One repo', '0x…/kelp-surveys', 'One publisher’s repo: publisher address, a slash, the repo name.', (t) => t],
];

/** Adds a follow rule of any kind. `onAdd(rule)`; `taken`: rules already in. */
function RuleBuilder({ onAdd, taken, disabled }) {
  const [kind, setKind] = useState('name');
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const [, , placeholder, hint, toRule] = RULE_KINDS.find(([k]) => k === kind);
  function add(e) {
    e?.preventDefault();
    const t = text.trim();
    if (!t) return;
    try {
      const rule = followRule(toRule(t));
      if (taken.has(rule)) throw new Error('Already in this view.');
      onAdd(rule);
      setText(''); setError(null);
    } catch (err) { setError(err.message.replace(/^follow: /, '')); }
  }
  return (
    <div className={styles.ruleBuilder}>
      <div className={styles.agentChoices} role="group" aria-label="Kind of rule">
        {RULE_KINDS.map(([k, label]) => (
          <button key={k} type="button" className={styles.ghostBtnSm} aria-pressed={kind === k} disabled={disabled}
            onClick={() => { setKind(k); setError(null); }}>{label}</button>
        ))}
      </div>
      <div className={styles.inlineValue}>
        <input className={styles.input} value={text} placeholder={placeholder} disabled={disabled} aria-label={placeholder}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(e); }} />
        <button className={styles.ghostBtnSm} type="button" onClick={add} disabled={disabled || !text.trim()}>Add</button>
      </div>
      <p className={styles.controlNote}>{hint}</p>
      {error && <p className={styles.formError} role="alert">{error}</p>}
    </div>
  );
}

/** A repo of yours that doesn't exist yet: on chain it starts with its first publish, into the view that follows it. */
function NewRepo({ wallet, taken, disabled, onAdd }) {
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  function add(e) {
    e?.preventDefault();
    const name = text.trim().toLowerCase();
    if (!name) return;
    if (name === 'me') { setError('“me” is your private data. Pick another name.'); return; }
    if (!REPO_NAME.test(name)) { setError('2 to 63 characters: lowercase letters, numbers, dots, dashes, underscores.'); return; }
    const rule = followOf(wallet, name);
    if (taken.has(rule)) { setError('Already in this view.'); return; }
    onAdd(rule, name);
    setText(''); setError(null);
  }
  return (
    <>
      <div className={styles.inlineValue}>
        <input className={styles.input} value={text} placeholder="New repo, e.g. recipes" disabled={disabled} aria-label="New repo name"
          onChange={(e) => { setText(e.target.value); setError(null); }} onKeyDown={(e) => { if (e.key === 'Enter') add(e); }} />
        <button className={styles.ghostBtnSm} type="button" onClick={add} disabled={disabled || !text.trim()}>New repo</button>
      </div>
      {error && <p className={styles.formError} role="alert">{error}</p>}
    </>
  );
}

/**
 * New view: a name, who sees it, and what it shows. Everything else (a description for agents, other people's repos) is
 * under Advanced. `repos`: your own ([{ repo }], not `me`); `extra`: a rule to start with (from a repo's page) and how to
 * show it. Most views are made by an agent (create_app), so this stays short.
 */
export function NewAppDialog({ open, onClose, wallet, repos = [], extra, create, onCreated }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isPrivate, setPrivate] = useState(!extra); // someone else's repo is public anyway: a public view by default
  const [price, setPrice] = useState(null); // USD a call, for a public view; null: free
  const everything = followOf(wallet, '*');
  // What it shows: your everything by default (now and later, never your private data), else the repo it was opened with.
  const [picked, setPicked] = useState(() => new Set(extra ? [extra.entry] : [everything]));
  const [state, setState] = useState({ busy: false, error: null, topUp: false });
  const [made, setMade] = useState(null);
  const [fresh, setFresh] = useState(() => new Set()); // repos made here: rules for repos that don't exist yet
  const rates = useRates();
  const follow = [...picked];
  const toggle = (entry) => setPicked((s) => { const n = new Set(s); if (n.has(entry)) n.delete(entry); else n.add(entry); return n; });
  const mineShown = [{ entry: everything, label: 'Everything you publish', note: 'now and later' }, ...repos.map((r) => ({ entry: followOf(wallet, r.repo), label: r.repo }))];
  const ruled = follow.filter((e) => !mineShown.some((o) => o.entry === e));
  const charged = isPrivate ? null : price;
  const ready = slug(name).length >= 2 && follow.length > 0 && !priceError(charged) && !state.busy;

  async function go(e) {
    e?.preventDefault();
    if (!ready) return;
    setState({ busy: true, error: null, topUp: false });
    try {
      const app = await create({ name, follow, description, private: isPrivate, price: charged });
      setMade(app);
      setState({ busy: false, error: null, topUp: false });
      onCreated?.(app);
    } catch (err) {
      setState({ busy: false, error: err.message, topUp: err.topUp });
    }
  }

  if (made) {
    return (
      <Modal open={open} onClose={onClose} title="View ready">
        {made.private ? <>
          <p className={styles.colText}><b>{appTitle(made)}</b> is ready, and only you can read it. Point an agent at its MCP with one of your tokens. New records show up within a few minutes.</p>
          <div className={styles.inlineValue}>
            <span className={styles.fieldValueMono}>MCP {made.mcp.replace(/^https?:\/\//, '')}</span>
            <CopyButton text={made.mcp} label="Copy" className={styles.ghostBtnSm} />
          </div>
        </> : <>
          <p className={styles.colText}><b>{appTitle(made)}</b> is live. Share its link, or add its MCP to an agent. New records show up within a few minutes.</p>
          <AppLinks app={made} />
          <CardNote app={made} onBound={(card) => setMade({ ...made, card, cardError: null })} />
        </>}
        <div className={styles.btnRow}><button className={styles.primaryBtn} type="button" onClick={onClose}>Done</button></div>
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={onClose} title="New view" footer={(
      <>
        {state.error && <p className={styles.formError} role="alert">{state.error}</p>}
        {state.topUp && <TopUp rates={rates} onDone={() => go()} label="Top up, then it’s made:" />}
        <button className={styles.primaryBtn} type="button" onClick={go} disabled={!ready}>{state.busy ? 'Creating…' : 'Create view'}</button>
      </>
    )}>
      <form onSubmit={go}>
        <div className={styles.field}>
          <label className={styles.fieldLabel} htmlFor="app-name">Name</label>
          <input id="app-name" className={styles.input} value={name} onChange={(e) => setName(e.target.value)} placeholder="Recipes" disabled={state.busy} autoFocus />
        </div>
        <div className={styles.field}>
          <div className={styles.fieldLabel}>Who can see it</div>
          <div className={styles.agentChoices} role="group" aria-label="Who can see it">
            <button type="button" className={styles.ghostBtnSm} aria-pressed={isPrivate} disabled={state.busy} onClick={() => setPrivate(true)}>Only you</button>
            <button type="button" className={styles.ghostBtnSm} aria-pressed={!isPrivate} disabled={state.busy} onClick={() => setPrivate(false)}>Anyone with the link</button>
          </div>
          <p className={styles.controlNote}>{isPrivate ? 'Sealed, and read only with your tokens. This can’t be changed later.' : 'Search and MCP open to anyone, listed in Fangorn’s registry. This can’t be changed later.'}</p>
        </div>
        <div className={styles.field}>
          <div className={styles.fieldLabel}>What it shows</div>
          {mineShown.map((o) => (
            <label key={o.entry} className={styles.checkRow}>
              <input type="checkbox" checked={picked.has(o.entry)} onChange={() => toggle(o.entry)} disabled={state.busy} />
              <span>{o.label}{o.note && <span className={styles.controlNote}> · {o.note}</span>}</span>
            </label>
          ))}
          {ruled.map((r) => (
            <label key={r} className={styles.checkRow}>
              <input type="checkbox" checked onChange={() => toggle(r)} disabled={state.busy} />
              <span>{r === extra?.entry && extra.label ? extra.label : describeFollow(r, wallet)}
                {fresh.has(r) && <span className={styles.controlNote}> · new, there once you or an agent publish into it</span>}</span>
            </label>
          ))}
          <NewRepo wallet={wallet} taken={picked} disabled={state.busy}
            onAdd={(rule) => { setPicked((s) => new Set(s).add(rule)); setFresh((s) => new Set(s).add(rule)); }} />
          <p className={styles.controlNote}>Your private data isn’t included. It stays in your own view.</p>
        </div>
        {!isPrivate && <AccessField price={price} onChange={setPrice} rates={rates} disabled={state.busy} id="new-view-access" />}
        <details className={`${styles.field} ${styles.more}`}>
          <summary>Advanced</summary>
          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor="app-description">Description</label>
            <textarea id="app-description" className={styles.input} rows={3} maxLength={DESCRIPTION_MAX} value={description} disabled={state.busy}
              onChange={(e) => setDescription(e.target.value)} placeholder="Recipes I've tried, one record per dish." />
            <p className={styles.controlNote}>What’s in it. Agents read this when they connect.</p>
          </div>
          <div className={styles.field}>
            <div className={styles.fieldLabel}>Other repos</div>
            <RuleBuilder taken={picked} disabled={state.busy} onAdd={(r) => setPicked((s) => new Set(s).add(r))} />
          </div>
        </details>
        <p className={styles.controlNote}>Or ask an agent with an “Everything” token to make one for you.</p>
      </form>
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
      {open && <AddToAppDialog onClose={() => setOpen(false)} wallet={user?.wallet?.address} publisher={publisher} repo={repo} />}
    </>
  );
}

// What "Add to my app" can add from one repo's page: that repo, every repo with its name, or all its publisher's.
const scopesOf = (publisher, repo, me) => [
  ['repo', 'Just this repo', followOf(publisher, repo)],
  ['name', `Every “${repo}”, from anyone`, followRule(repo)],
  ['publisher', me && publisher.toLowerCase() === me.toLowerCase() ? 'Everything you publish' : 'Everything from this publisher', followOf(publisher, '*')],
];

function AddToAppDialog({ onClose, wallet, publisher, repo }) {
  const { apps, error, create, addTo } = useApps();
  const [making, setMaking] = useState(false);
  const [scope, setScope] = useState('repo');
  const [state, setState] = useState({ busy: null, error: null, done: null });
  const scopes = scopesOf(publisher, repo, wallet);
  const [, , entry] = scopes.find(([k]) => k === scope);
  const label = describeFollow(entry, wallet);

  if (making || (apps && !apps.length)) {
    return <NewAppDialog open onClose={onClose} wallet={wallet} extra={{ entry, label }} create={create} />;
  }
  async function add(app) {
    setState({ busy: app.name, error: null, done: null });
    try { setState({ busy: null, error: null, done: await addTo(app, entry) }); }
    catch (e) { setState({ busy: null, error: e.message, done: null }); }
  }
  return (
    <Modal open onClose={onClose} title={`Add ${repo} to an app`}>
      {state.done ? <>
        <p className={styles.colText}><b>{label}</b> is in <b>{appTitle(state.done)}</b>. Its records are searchable there in a minute or two.</p>
        <AppLinks app={state.done} />
        <div className={styles.btnRow}><button className={styles.primaryBtn} type="button" onClick={onClose}>Done</button></div>
      </> : <>
        <div className={styles.field}>
          <div className={styles.agentChoices} role="group" aria-label="What to add">
            {scopes.map(([k, text]) => (
              <button key={k} type="button" className={styles.ghostBtnSm} aria-pressed={scope === k} onClick={() => setScope(k)}>{text}</button>
            ))}
          </div>
        </div>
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
        <div className={styles.btnRow}><button className={styles.ghostBtnSm} type="button" onClick={() => setMaking(true)}>New app with this</button></div>
      </>}
    </Modal>
  );
}
