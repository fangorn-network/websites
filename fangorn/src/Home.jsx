import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal } from './Modal';
import { CopyButton } from './CopyButton';
import styles from './Home.module.css';
import { useAuth } from './authContext';
import { DEFAULT_NET, isNet } from './fangorn';
import { truncate, explorer, formatBytes } from './format';
import { usePublisher, readFiles, recordId, repoLink, repoHref, readRepoPage, relayPublish, PlanUsedError } from './account';
import { Fields } from './RepoPage';
import { ensureSigner } from './signer';
import { pay402 } from './x402';
import { REPO_NAME, useApi, useApps, useRates, TopUp, RatesNote, NewAppDialog, AppLinks, appTitle, followSummary, localHeaders, AccessField, priceOf, pricesOf, priceError } from './Apps';

// #/account: one screen. Your app (made at sign-in: worker/index.js POST /api/me/app) in one card with three tabs:
// connect your agent, publish, consume. Then your data, your other apps, and your plan. Code and billing detail are
// folded away; everything else (wallet, CLI, token) is in Settings.
// Testnet only for now: uploads are relayed (Fangorn pays the gas), so there's no wallet funding here.

// The site's MCP server (publish, whoami, usage); from a dev server (localhost), the deployed one.
const SITE = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'https://fangorn.network' : location.origin;
const SITE_MCP = `${SITE}/mcp`;

// A failure, said plainly. viem attaches .shortMessage; Privy's rejections say "rejected"/"denied".
function friendlyError(err) {
  const msg = err?.shortMessage || err?.message || String(err);
  if (/rejected|denied|closed/i.test(msg)) return 'Cancelled.';
  return msg;
}

// ── Primitives ──────────────────────────────────────────────────────────────

function Field({ label, children }) {
  return (
    <div className={styles.field}>
      <div className={styles.fieldLabel}>{label}</div>
      {children}
    </div>
  );
}

function Skeleton({ width }) {
  return <span className={styles.skeleton} style={{ width }} aria-hidden="true" />;
}

// A command with a copy button. Wraps instead of scrolling: a command you can't see the end of gets pasted wrong.
export function Cmd({ text, label }) {
  return (
    <div className={styles.cmd}>
      <pre>{text}</pre>
      <CopyButton text={text} label={label} className={styles.ghostBtnSm} />
    </div>
  );
}

const shortDate = (at) => (at ? new Date(at * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—');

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

// ── Your app ────────────────────────────────────────────────────────────────

// Per client: the search server (their personal app: private, so it takes their token too) and the publish server
// (the site). Until they make a token, a placeholder stands in for it.
const AGENTS = [
  ['claude', 'Claude Code', (mcp, t = 'fgn_g_…') => [
    `claude mcp add --transport http my-data ${mcp} \\\n  --header "Authorization: Bearer ${t}"`,
    `claude mcp add --transport http fangorn ${SITE_MCP} \\\n  --header "Authorization: Bearer ${t}"`,
  ]],
  ['codex', 'Codex', (mcp, t = 'fgn_g_…') => [
    `export FANGORN_TOKEN=${t}\ncodex mcp add my-data --url ${mcp} --bearer-token-env-var FANGORN_TOKEN\ncodex mcp add fangorn --url ${SITE_MCP} --bearer-token-env-var FANGORN_TOKEN`,
  ]],
  ['cursor', 'Cursor', (mcp, t = 'fgn_g_…') => [JSON.stringify({ mcpServers: {
    'my-data': { url: mcp, headers: { Authorization: `Bearer ${t}` } },
    fangorn: { url: SITE_MCP, headers: { Authorization: `Bearer ${t}` } },
  } }, null, 2)]],
  ['other', 'Other', (mcp, t = 'fgn_g_…') => [`Search   ${mcp}\nPublish  ${SITE_MCP}\nBoth take  Authorization: Bearer ${t}`]],
];

// What a token can do (worker/grants.js presets): your data is the default; a full agent can also make apps.
const PRESETS = [['data', 'Your data'], ['agent', 'Full agent']];
const PRESET_NOTE = {
  data: 'Reads and publishes your data. Nothing else.',
  agent: 'Your data, plus publishing to any of your repos and making apps for them. Apps can cost money.',
};

/**
 * Their Fangorn token (fgn_g_…), for an agent or code: made on request with the chosen preset, shown once (a new one of
 * that preset replaces it). Shared by the agent card and the publishing card. → { token, preset, setPreset, make(), busy, error }
 */
function useToken() {
  const { signers } = useAuth();
  const api = useApi();
  const [token, setToken] = useState(null);
  const [preset, setPreset] = useState('data');
  const [state, setState] = useState({ busy: false, error: null });
  async function make() {
    setState({ busy: true, error: null });
    try {
      await ensureSigner(signers);
      setToken((await api('POST', '/api/tokens', { preset })).token);
      setState({ busy: false, error: null });
    } catch (e) { setState({ busy: false, error: friendlyError(e) }); }
  }
  return { token, preset, setPreset: (p) => { setPreset(p); setToken(null); }, make, ...state };
}

// ── Publishing ──────────────────────────────────────────────────────────────

// How to publish without the browser. With their Fangorn token, POST /api/publish (worker/gateway.js): Fangorn signs on
// their wallet and pays the gas, metered against the plan. Or the SDK/CLI with their own key, paying their own gas.
// Filled with their token once they make one, else $FANGORN_TOKEN.
const PUBLISH = [
  ['http', 'HTTP', ({ site, token, repo }) => `export FANGORN_TOKEN=${token ?? 'fgn_g_…'}

# One record. Publishing the same id again replaces it.
curl -X POST ${site}/api/publish \\
  -H "Authorization: Bearer $FANGORN_TOKEN" \\
  -H "content-type: application/json" \\
  -d '{ "repo": "${repo}", "record": { "id": "s-001", "type": "survey", "payload": { "site": "Point Lobos", "kelp": 0.62 } } }'

# Many in one commit: "records": [ … ]. A file with one record: "file": { "base64": "…", "mime": "image/png" }`],
  ['js', 'JavaScript', ({ site, repo }) => `const res = await fetch('${site}/api/publish', {
  method: 'POST',
  headers: { authorization: \`Bearer \${process.env.FANGORN_TOKEN}\`, 'content-type': 'application/json' },
  body: JSON.stringify({
    repo: '${repo}',
    records: [
      { id: 's-001', type: 'survey', payload: { site: 'Point Lobos', kelp: 0.62 } },
      { id: 's-002', type: 'survey', payload: { site: 'Monastery Beach', kelp: 0.48 } },
    ],
  }),
});
if (res.status === 402) throw new Error('Past this month’s free publishes: pay per publish (x402)');
console.log(await res.json()); // each record's cid, and the transaction`],
  ['sdk', 'SDK', ({ repo }) => `// npm i @fangorn-network/sdk
// Signs with your own key and pays your own gas (Base Sepolia ETH). Not metered by your plan.
import { Fangorn } from '@fangorn-network/sdk';

const fangorn = Fangorn.create({ privateKey: process.env.FANGORN_KEY, storage: { signedUrl: {} } });
await fangorn.initRepo('${repo}'); // once
await fangorn.uploadBatch('${repo}', [
  { id: 's-001', type: 'survey', payload: { site: 'Point Lobos', kelp: 0.62 } },
]);`],
  ['cli', 'CLI', ({ repo }) => `# Signs with your own key and pays your own gas. Settings has your key.
npm i -g @fangorn-network/sdk
fangorn init

fangorn repo init ${repo}
fangorn add surveys.csv     # CSV/JSON rows become records; other files, one record each
fangorn commit
fangorn push`],
];

const PUBLISH_NOTE = {
  http: 'Fangorn signs as your wallet and pays the gas, counted against your plan. “me” goes to your free app; any other repo needs an app that follows it.',
  js: 'Run it on a server: the token can publish as you. Revoke it in Settings.',
  sdk: 'For scripts that hold their own key. Use the key from Settings to publish as this account.',
  cli: 'For big folders. Use the key from Settings to publish as this account.',
};

// ── Without an agent ────────────────────────────────────────────────────────

// The same data from code: the app's HTTP routes (westmarch src/indexer/index.js: /search, /view.json, public, CORS
// open), or the SDK reading a repo straight from the chain and IPFS. Filled with their app, wallet and a repo of theirs.
const CODE = [
  ['http', 'HTTP', ({ url }) => `# Search everything your app follows, by meaning
curl "${url}/search?q=guitar+tabs&k=5"

# Every record it holds
curl ${url}/view.json`],
  ['js', 'JavaScript', ({ url }) => `const res = await fetch(\`${url}/search?q=\${encodeURIComponent('guitar tabs')}&k=5\`);
for (const r of await res.json()) console.log(r.repo, r.id, r.payload);`],
  ['sdk', 'SDK', ({ wallet, repo }) => `// npm i @fangorn-network/sdk viem
import { Fangorn } from '@fangorn-network/sdk';
import { generatePrivateKey } from 'viem/accounts';

// Reading signs nothing, so any key will do.
const fangorn = Fangorn.create({ privateKey: generatePrivateKey(), storage: { signedUrl: {} } });
const { contents } = await fangorn.readRepo('${wallet}', '${repo}');
for (const r of contents.records) console.log(r.id, r.type, r.payload);`],
];

const CODE_NOTE = {
  http: 'Public, no key. Each result names its publisher, repo and record; a file’s payload links to it.',
  js: 'Works from a browser or a server: the app answers any origin.',
  sdk: 'Reads one repo from Base Sepolia and IPFS, with no Fangorn server in between. No search: that’s what your app adds.',
};

// ── Using it: connect, publish, consume ─────────────────────────────────────

// One card, three tabs. Each shows the one thing most people need; the rest (code, other clients' details) is folded
// away under "From code" / "More ways", since it's need to know.
const USE_TABS = [['connect', 'Connect your agent'], ['publish', 'Publish'], ['consume', 'Consume']];

/** A row of small choices (agent, language), one pressed. */
function Choices({ items, value, onChange, label }) {
  return (
    <div className={styles.agentChoices} role="group" aria-label={label}>
      {items.map(([k, text]) => (
        <button key={k} type="button" className={styles.ghostBtnSm} aria-pressed={value === k} onClick={() => onChange(k)}>{text}</button>
      ))}
    </div>
  );
}

function TokenFoot({ tokens, needs }) {
  if (tokens.token) return <p className={styles.controlNote}>Your token is filled in above. It’s shown once. Making a new one of this kind replaces it.</p>;
  return (
    <div className={styles.appCardFoot}>
      <span className={styles.controlNote}>{needs}</span>
      <button className={styles.ghostBtnSm} type="button" onClick={tokens.make} disabled={tokens.busy}>{tokens.busy ? 'Setting up…' : 'Make a token'}</button>
    </div>
  );
}

function ConnectTab({ app, tokens }) {
  const [agent, setAgent] = useState('claude');
  const [, , lines] = AGENTS.find(([k]) => k === agent);
  return (
    <>
      <Choices items={AGENTS} value={agent} onChange={setAgent} label="Agent" />
      <Choices items={PRESETS} value={tokens.preset} onChange={tokens.setPreset} label="What it can do" />
      <p className={styles.controlNote}>{PRESET_NOTE[tokens.preset]}</p>
      {app ? <Cmd text={lines(app.mcp, tokens.token ?? undefined).filter(Boolean).join('\n\n')} label="Copy" /> : <div className={styles.cmd}><pre><Skeleton width="80%" /></pre></div>}
      <TokenFoot tokens={tokens} needs="Your data is private, so your agent needs a token:" />
    </>
  );
}

// Down to Your data, where files are added. A button, not an #anchor: the hash is the page's route.
const toData = () => document.getElementById('your-data')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

function PublishTab({ wallet, tokens }) {
  const [how, setHow] = useState('http');
  const [, , code] = PUBLISH.find(([k]) => k === how);
  return (
    <>
      <p className={styles.colText}>
        Add files or a CSV to <code>me</code> under <button type="button" className={`${styles.linkBtn} ${styles.inlineLink}`} onClick={toData}>Your data</button>.
        Your agent can search them about a minute later.
      </p>
      <details className={styles.more}>
        <summary>From code</summary>
        <Choices items={PUBLISH} value={how} onChange={setHow} label="How" />
        <Cmd text={code({ site: SITE, token: tokens.token, wallet, repo: 'me' })} label="Copy" />
        <p className={styles.controlNote}>{PUBLISH_NOTE[how]}</p>
        {(how === 'http' || how === 'js') && <TokenFoot tokens={tokens} needs="This needs your Fangorn token." />}
      </details>
    </>
  );
}

function ConsumeTab({ app, wallet }) {
  const [how, setHow] = useState('js');
  const [, , code] = CODE.find(([k]) => k === how);
  const ways = CODE.filter(([k]) => k !== 'http');
  return (
    <>
      <p className={styles.colText}>Your app’s search is public: anyone with the link can use it, no key.</p>
      {app ? <Cmd text={`curl "${app.url}/search?q=guitar+tabs&k=5"`} label="Copy" /> : <div className={styles.cmd}><pre><Skeleton width="80%" /></pre></div>}
      <details className={styles.more}>
        <summary>More ways</summary>
        <Choices items={ways} value={how} onChange={setHow} label="How" />
        {app && <Cmd text={code({ url: app.url, wallet, repo: 'me' })} label="Copy" />}
        <p className={styles.controlNote}>{CODE_NOTE[how]} {app && <>Every record: <code>{app.url}/view.json</code>.</>}</p>
      </details>
    </>
  );
}

function UseCard({ app, error, onRetry, tokens, wallet }) {
  const [tab, setTab] = useState('connect');
  if (error) {
    return (
      <section className={styles.appCard}>
        <p className={styles.formError} role="alert">Couldn’t set up your app. {error}</p>
        <button className={styles.ghostBtnSm} type="button" onClick={onRetry}>Try again</button>
      </section>
    );
  }
  return (
    <section className={styles.appCard} aria-label="Your app">
      <div className={styles.useHead}>
        <div className={`${styles.tabs} ${styles.useTabs}`} role="tablist" aria-label="Use your app">
          {USE_TABS.map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={`${styles.tab} ${tab === k ? styles.tabOn : ''}`} onClick={() => setTab(k)}>{label}</button>
          ))}
        </div>
        {app ? (
          <span className={styles.appStatus}>
            <span className={`${styles.stateDot} ${app.config.paused ? styles.stateWarn : styles.stateGood}`} aria-hidden="true" />
            {app.config.paused ? 'Paused' : 'Running'}
          </span>
        ) : <Skeleton width="5em" />}
      </div>
      <div role="tabpanel">
        {tab === 'connect' && <ConnectTab app={app} tokens={tokens} />}
        {tab === 'publish' && <PublishTab wallet={wallet} tokens={tokens} />}
        {tab === 'consume' && <ConsumeTab app={app} wallet={wallet} />}
      </div>
      {tokens.error && <p className={styles.formError} role="alert">{tokens.error}</p>}
    </section>
  );
}

// ── Your other apps ─────────────────────────────────────────────────────────

// The apps you made, each with its link to share.
function YourApps({ wallet, repos, me, onChanged, onAddData }) {
  const { apps, error, create, refresh } = useApps();
  const api = useApi();
  const rates = useRates();
  const [making, setMaking] = useState(false);
  const [resuming, setResuming] = useState({ name: null, error: null });
  const [removing, setRemoving] = useState({ name: null, busy: false, error: null }); // name: the one being confirmed
  const changed = () => { refresh(); onChanged(); };
  const spend = me?.spend ?? {}, stopped = new Set(me?.stopped ?? []);
  const spent = Object.values(spend).reduce((a, b) => a + b, 0);
  // The free tier (rates.metered false, staging): no balance or bills, and freeApps apps besides the personal one.
  const free = rates && !rates.metered, full = free && apps && apps.length >= rates.freeApps;
  async function resume(name) {
    setResuming({ name, error: null });
    try { await api('PATCH', `/api/apps/${name}`, { paused: false }); setResuming({ name: null, error: null }); changed(); }
    catch (e) { setResuming({ name: null, error: e.message }); }
  }
  const [pricing, setPricing] = useState({ name: null, price: null, busy: false, error: null }); // name: the one being edited
  async function savePrice() {
    setPricing((p) => ({ ...p, busy: true, error: null }));
    try { await api('PATCH', `/api/apps/${pricing.name}`, { prices: pricesOf(pricing.price) }); setPricing({ name: null, price: null, busy: false, error: null }); changed(); }
    catch (e) { setPricing((p) => ({ ...p, busy: false, error: e.message })); }
  }
  async function remove(name) {
    setRemoving({ name, busy: true, error: null });
    try { await api('DELETE', `/api/apps/${name}`); setRemoving({ name: null, busy: false, error: null }); changed(); }
    catch (e) { setRemoving({ name, busy: false, error: e.message }); }
  }
  return (
    <section className={styles.section}>
      <div className={styles.toolbar}>
        <h2 className={styles.h2}>Your apps</h2>
        {!full && <button className={styles.primaryBtn} type="button" onClick={() => setMaking(true)}>New app</button>}
      </div>
      {free && <p className={styles.controlNote}>Free on testnet: {rates.freeApps === 1 ? 'one app' : `${rates.freeApps} apps`} besides your personal one.</p>}
      {me && rates?.metered && (
        <div className={styles.balanceRow}>
          <div>
            <span className={styles.colTitle}>App balance {me.balance < 0 ? `-$${(-me.balance).toFixed(2)}` : `$${me.balance.toFixed(2)}`}</span>
            <span className={styles.controlNote}>{spent > 0 ? ` · $${spent.toFixed(2)} spent on apps this month` : ' · for apps besides your personal one'}</span>
          </div>
          <TopUp rates={rates} onDone={changed} />
        </div>
      )}
      {rates?.metered && (
        <details className={styles.more}>
          <summary>What apps cost</summary>
          <RatesNote rates={rates} />
        </details>
      )}
      {error && <p className={styles.formError} role="alert">{error}</p>}
      {resuming.error && <p className={styles.formError} role="alert">{resuming.error}</p>}
      {!apps && !error && <p className={styles.pending} role="status">Loading…</p>}
      {apps?.length === 0 && (
        <p className={styles.colText}>An app is a search and an MCP server over the data you pick, with a link to share: your repos, every repo with a given name from anyone, or everything a publisher publishes.</p>
      )}
      {apps?.map((a) => (
        <div key={a.name} className={styles.appItem}>
          <div className={styles.appRow}>
            <span className={styles.cellName}>{appTitle(a)}</span>
            <span className={styles.controlNote}>
              {followSummary(a.config.follow, wallet)}
              {priceOf(a) != null ? ` · $${priceOf(a)} a call` : ' · public'}
              {spend[a.name] ? ` · $${spend[a.name].toFixed(2)} this month` : ''}
              {a.config.paused ? (stopped.has(a.name) ? ' · paused: out of balance' : ' · paused') : ''}
            </span>
            {a.config.paused && (
              <button className={styles.ghostBtnSm} type="button" disabled={resuming.name != null} onClick={() => resume(a.name)}>
                {resuming.name === a.name ? 'Resuming…' : 'Resume'}
              </button>
            )}
            {pricing.name !== a.name && (
              <button className={styles.ghostBtnSm} type="button" disabled={pricing.busy} onClick={() => setPricing({ name: a.name, price: priceOf(a), busy: false, error: null })}>Access</button>
            )}
            {removing.name !== a.name && (
              <button className={styles.ghostBtnSm} type="button" disabled={removing.busy} onClick={() => setRemoving({ name: a.name, busy: false, error: null })}>Remove</button>
            )}
          </div>
          {removing.name === a.name && (
            <div className={styles.btnRow}>
              <span className={styles.controlNote}>Remove {appTitle(a)}? Its link and MCP server stop working{free ? '' : '; what it used so far is billed'}. Your data stays.</span>
              <button className={styles.dangerBtnSm} type="button" disabled={removing.busy} onClick={() => remove(a.name)}>{removing.busy ? 'Removing…' : 'Remove'}</button>
              <button className={styles.ghostBtnSm} type="button" disabled={removing.busy} onClick={() => setRemoving({ name: null, busy: false, error: null })}>Cancel</button>
            </div>
          )}
          {removing.name === a.name && removing.error && <p className={styles.formError} role="alert">{removing.error}</p>}
          {pricing.name === a.name && (
            <div className={styles.pricingEdit}>
              <AccessField id={`access-${a.name}`} price={pricing.price} onChange={(price) => setPricing((p) => ({ ...p, price }))} rates={rates} disabled={pricing.busy} />
              {pricing.error && <p className={styles.formError} role="alert">{pricing.error}</p>}
              <div className={styles.btnRow}>
                <button className={styles.primaryBtn} type="button" disabled={pricing.busy || priceError(pricing.price) != null || pricing.price === priceOf(a)} onClick={savePrice}>{pricing.busy ? 'Saving…' : 'Save'}</button>
                <button className={styles.ghostBtnSm} type="button" disabled={pricing.busy} onClick={() => setPricing({ name: null, price: null, busy: false, error: null })}>Cancel</button>
              </div>
            </div>
          )}
          <AppLinks app={a} />
        </div>
      ))}
      {making && <NewAppDialog open onClose={() => { setMaking(false); changed(); }} wallet={wallet} repos={repos ?? []} create={create}
        onAddData={(repo) => { setMaking(false); changed(); onAddData(repo); }} />}
    </section>
  );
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

// ── Tables ──────────────────────────────────────────────────────────────────

// A sortable table whose rows open something. Columns: { key, label, render, sort?, num?, hideSm? }.
// ponytail: draws its first SHOWN rows (a repo can hold 50,000 records); sorting and the filter still reach every row.
const SHOWN = 200;

function DataTable({ label, columns, rows, rowKey, onOpen, empty }) {
  const [sort, setSort] = useState(null); // { key, dir }
  const col = columns.find((c) => c.key === sort?.key);
  const sorted = col ? [...rows].sort((a, b) => {
    const x = col.sort(a), y = col.sort(b);
    return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
  }) : rows;
  const cls = (c) => [c.num && styles.num, c.hideSm && styles.hideSm].filter(Boolean).join(' ') || undefined;
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table} aria-label={label}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={cls(c)} aria-sort={sort?.key === c.key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
                {c.sort ? (
                  <button className={styles.sortBtn} type="button"
                    onClick={() => setSort((s) => ({ key: c.key, dir: s?.key === c.key ? -s.dir : c.num ? -1 : 1 }))}>
                    {c.label}<span aria-hidden="true">{sort?.key === c.key ? (sort.dir > 0 ? ' ↑' : ' ↓') : ''}</span>
                  </button>
                ) : c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.slice(0, SHOWN).map((r) => (
            <tr key={rowKey(r)} tabIndex={0} onClick={() => onOpen(r)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(r); } }}>
              {columns.map((c) => <td key={c.key} className={cls(c)}>{c.render(r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && empty && <div className={styles.tableEmpty}>{empty}</div>}
      {rows.length > SHOWN && <div className={styles.tableEmpty}>Showing {SHOWN} of {rows.length.toLocaleString()}. Filter or sort to find the rest.</div>}
    </div>
  );
}

const matching = (rows, q, text) => {
  const needle = q.trim().toLowerCase();
  return needle ? rows.filter((r) => text(r).toLowerCase().includes(needle)) : rows;
};

// #/account/data/<net>/<repo>: one of your repos, opened. Bare: the overview.
const dataHref = (r) => (r ? `#/account/data/${r.net}/${encodeURIComponent(r.repo)}` : '#/account');

function ListedBadge({ repo }) {
  if (repo.listing === undefined) return null;
  return (
    <span className={repo.listing ? styles.badge : styles.badgeWarn} title={repo.listing ? undefined : 'New data is listed within a minute or two.'}>
      {repo.listing ? 'Listed' : 'Not listed yet'}
    </span>
  );
}

function RepoTable({ repos }) {
  const columns = [
    { key: 'repo', label: 'Repository', sort: (r) => r.repo, render: (r) => <span className={styles.cellName}>{r.repo}</span> },
    { key: 'status', label: 'Status', hideSm: true, render: (r) => <span className={styles.cellBadges}><ListedBadge repo={r} /></span> },
    { key: 'updated', label: 'Updated', num: true, sort: (r) => r.updated, render: (r) => shortDate(r.updated) },
  ];
  return <DataTable label="Your repositories" columns={columns} rows={repos} rowKey={(r) => `${r.net}/${r.repo}`} onOpen={(r) => { location.hash = dataHref(r); }} />;
}

function RecordDrawer({ record, address, repo, net, onClose }) {
  return (
    <Modal open={Boolean(record)} onClose={onClose} title={record?.title ?? ''} side>
      {record && <>
        <dl className={styles.facts}><div><dt className={styles.fieldLabel}>Type</dt><dd>{record.type}</dd></div></dl>
        <div className={styles.drawerHead}>Fields</div>
        <Fields fields={record.fields} />
        <p className={`${styles.colText} ${styles.drawerFoot}`}>
          Id <span className={styles.fieldValueMono}>{record.id}</span> ·{' '}
          <a className={styles.resLink} href={repoHref(address, repo, net)}>Its public page</a>
        </p>
      </>}
    </Modal>
  );
}

// One repo, opened: its records.
function RepoView({ repo, address, onAdd }) {
  const [records, setRecords] = useState(undefined); // undefined loading, null failed, [...]
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState(null);

  // Re-read when the repo moves (a publish adds records): its head changes.
  useEffect(() => {
    let cancelled = false;
    readRepoPage(address, repo.repo, repo.net).then((p) => { if (!cancelled) setRecords(p.records); }, (err) => {
      console.warn(`Reading ${repo.repo} failed:`, err);
      if (!cancelled) setRecords(null);
    });
    return () => { cancelled = true; };
  }, [address, repo.repo, repo.net, repo.head]);

  const rows = records ?? [];
  const columns = [
    { key: 'title', label: 'Record', sort: (r) => r.title.toLowerCase(), render: (r) => <span className={styles.cellName}>{r.title}</span> },
    { key: 'type', label: 'Type', hideSm: true, sort: (r) => r.type, render: (r) => <span className={styles.cellSub}>{r.type}</span> },
    { key: 'size', label: 'Size', num: true, hideSm: true, sort: (r) => r.fields.size ?? -1, render: (r) => (typeof r.fields.size === 'number' ? formatBytes(r.fields.size) : '—') },
  ];
  return (
    <>
      <div className={styles.toolbar}>
        <div className={styles.repoTitle}><ListedBadge repo={repo} /></div>
        <span className={styles.cardLinks}>
          <a className={styles.resLink} href={repoHref(address, repo.repo, repo.net)}>Public page</a>
          <CopyButton text={repoLink(address, repo.repo, repo.net)} label="Copy link" className={styles.ghostBtnSm} />
          <button className={styles.primaryBtn} type="button" onClick={onAdd}>Add files</button>
        </span>
      </div>
      {records === undefined && <div className={styles.pending}>Reading {repo.repo}…</div>}
      {records === null && <div className={styles.formError}>Couldn’t read {repo.repo}. Reload to try again.</div>}
      {records && <>
        {records.length > 8 && (
          <div className={styles.toolbar}><span />
            <input className={`${styles.input} ${styles.filter}`} type="search" placeholder="Filter" aria-label={`Filter ${repo.repo}`} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        )}
        <DataTable
          label={`Records in ${repo.repo}`}
          columns={columns}
          rows={matching(rows, q, (r) => `${r.title} ${r.id} ${r.type}`)}
          rowKey={(r) => r.id}
          onOpen={setSelected}
          empty={records.length ? 'Nothing matches.' : 'No records yet.'}
        />
      </>}
      <RecordDrawer record={selected && rows.find((r) => r.id === selected.id)} address={address} repo={repo.repo} net={repo.net} onClose={() => setSelected(null)} />
    </>
  );
}

// ── Adding data ─────────────────────────────────────────────────────────────

const MAX_ROWS = 1000; // bigger batches go through the CLI

function AddDataModal({ onClose, target, wallet, repos, onDone }) {
  const { signers, getAccessToken, wallet: signer } = useAuth();
  const [quote, setQuote] = useState(null); // { price, answer(yes) } while asking whether to pay past the allowance
  const [file, setFile] = useState(null); // { records, columns } | { error }
  const [choice, setChoice] = useState(target ?? 'me');
  const choices = [...new Set(['me', ...(repos ?? []).map((r) => r.repo), ...(target ? [target] : [])])];
  const [name, setName] = useState('');
  const [step, setStep] = useState(null);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  const [reading, setReading] = useState(false);
  const selection = useRef(0);

  const repo = choice || name.trim();
  const validName = !!choice || REPO_NAME.test(repo);
  const rows = file?.records?.length ?? 0;
  const ids = file?.records?.map((r) => r.id) ?? [];
  const clash = new Set(ids).size !== ids.length;
  const unnamed = file?.records?.some((r) => r.type === 'file' && !r.payload.title.trim());
  const ready = rows > 0 && rows <= MAX_ROWS && validName && !clash && !unnamed && !step && !reading;

  // A file record's name (and so its id), edited before publishing.
  function rename(i, title) {
    setFile((f) => ({ ...f, records: f.records.map((r, j) => (j !== i ? r : { ...r, id: recordId(title.trim()), payload: { ...r.payload, title } })) }));
  }
  function close() { if (!step) onClose(); }

  async function pick(event) {
    const files = [...(event.target.files ?? [])];
    const request = ++selection.current;
    setFile(null); setError(null); setReading(files.length > 0);
    if (!files.length) return;
    try {
      const parsed = await readFiles(files);
      if (request === selection.current) setFile(parsed);
    } catch (err) {
      if (request === selection.current) setFile({ error: err.message });
    } finally {
      if (request === selection.current) setReading(false);
    }
  }

  async function go() {
    if (!ready) return;
    setError(null);
    try {
      setStep('Allowing Fangorn to sign for you…');
      await ensureSigner(signers);
      const records = file.records.map((r) => (r.type === 'file' ? { ...r, payload: { ...r.payload, title: r.payload.title.trim() } } : r));
      // Past the free allowance: ask once, then pay each call of this upload as it comes (one signature each).
      let agreed = false;
      const pay = async (res, price) => {
        if (!agreed) agreed = await new Promise((answer) => setQuote({ price, answer }));
        setQuote(null);
        if (!agreed) return null;
        setStep(`Paying ${price ?? ''} in USDC…`);
        return (await pay402(res, signer, wallet)).headers;
      };
      await relayPublish(getAccessToken, { repo, records }, setStep, localHeaders(wallet), { pay });
      setDone(true);
      onDone();
    } catch (err) {
      console.error('Publish failed:', err);
      setError({ text: friendlyError(err), plan: err instanceof PlanUsedError });
    } finally {
      setStep(null);
    }
  }

  if (done) {
    return (
      <Modal open onClose={close} title="Published">
        <p className={styles.colText}>
          {rows} {rows === 1 ? 'record' : 'records'} in <b>{repo}</b>. Your agent can search {rows === 1 ? 'it' : 'them'} in about a minute.
        </p>
        <div className={styles.btnRow}>
          <a className={styles.resLink} href={repoHref(wallet, repo, DEFAULT_NET)} onClick={onClose}>View public page</a>
          <CopyButton text={repoLink(wallet, repo, DEFAULT_NET)} label="Copy public link" className={styles.ghostBtnSm} />
        </div>
        <div className={styles.btnRow}><button className={styles.primaryBtn} type="button" onClick={close}>Done</button></div>
      </Modal>
    );
  }

  return (
    <Modal open onClose={close} title="Add data" footer={(
      <>
        {error && <p className={styles.formError} role="alert">{error.text}</p>}
        {quote ? (
          <div className={styles.upgradeBox} role="alertdialog" aria-label="Pay to publish">
            <p className={styles.colText}>
              This month’s free publishes are used. Each publish past them costs <b>{quote.price}</b> in USDC, from your wallet.
              {' '}An upload of many files is one publish per file; you’ll sign each payment.
            </p>
            <div className={styles.btnRow}>
              <button className={styles.primaryBtn} type="button" onClick={() => quote.answer(true)}>Pay and publish</button>
              <button className={styles.ghostBtnSm} type="button" onClick={() => quote.answer(false)}>Cancel</button>
            </div>
          </div>
        ) : step && <p className={styles.pending} role="status">{step}</p>}
        {!quote && <button className={styles.primaryBtn} type="button" onClick={go} disabled={!ready}>{step ? 'Publishing…' : 'Publish'}</button>}
      </>
    )}>
      <p className={styles.publishNotice}>Everything you publish is public. Earlier versions stay readable after you replace them.</p>
      <Field label="Files">
        <input type="file" multiple onChange={pick} disabled={!!step} aria-label="Files" />
        <div className={styles.pending}>
          {reading ? 'Reading files…'
            : !file ? 'Up to 5 MB per file. CSV and JSON tables become one record per row.'
            : file.error ? <span className={styles.formError}>{file.error}</span>
              : rows > MAX_ROWS ? <span className={styles.formError}>{rows.toLocaleString()} records. The browser publishes up to {MAX_ROWS.toLocaleString()}; use the command line for more.</span>
                : `${rows.toLocaleString()} ${rows === 1 ? 'record' : 'records'} ready`}
        </div>
        {file?.records?.map((r, i) => r.type === 'file' && (
          <div key={i} className={styles.inlineValue}>
            <input className={styles.input} value={r.payload.title} onChange={(e) => rename(i, e.target.value)} aria-label={`Name of file ${i + 1}`} disabled={!!step} />
            <span className={styles.fileSize}>{formatBytes(r.payload.size)}</span>
          </div>
        ))}
        {clash && <div className={styles.formError}>Two files share a name (spaces and accents count as dashes). Rename one.</div>}
        {unnamed && <div className={styles.formError}>Every file needs a name.</div>}
      </Field>
      <Field label="Repository">
        <select className={styles.input} value={choice} onChange={(event) => setChoice(event.target.value)} disabled={!!step} aria-label="Repository">
          {choices.map((r) => <option key={r} value={r}>{r === 'me' ? 'me (your free app)' : r}</option>)}
          <option value="">New repository…</option>
        </select>
        {!choice && <>
          <input className={styles.input} value={name} onChange={(event) => setName(event.target.value.toLowerCase())} placeholder="my-notes" aria-label="New repository name" disabled={!!step} />
          <div className={styles.pending}>Lowercase letters, numbers, dots, dashes and underscores.</div>
        </>}
        {choice && <div className={styles.pending}>Records with the same name replace the old ones.</div>}
        {repo !== 'me' && <div className={styles.pending}>Only “me” is in your free app. To publish into {repo || 'another repo'}, one of your apps has to follow it.</div>}
      </Field>
    </Modal>
  );
}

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
    if (!confirm('Revoke your agents’ tokens? Anything using them stops working.')) return;
    try { await api('DELETE', '/api/tokens'); setNote('Revoked.'); } catch (e) { setNote(friendlyError(e)); }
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
        <Field label="Your app">
          <span className={styles.fieldValueMono}>{app.name}</span>
          <span className={styles.controlNote}>Holds your <code>me</code> repo on Base Sepolia. It’s private: only your own tokens read it.</span>
        </Field>
      )}
      <Field label="Agent tokens">
        <button className={styles.ghostBtnSm} type="button" onClick={revoke}>Revoke tokens</button>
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

function Account({ path = [] }) {
  const { user } = useAuth();
  const wallet = user?.wallet?.address;
  const publisher = usePublisher(wallet, DEFAULT_NET);
  const { me, app, error: appError, refresh: refreshMe } = useMe();
  const [adding, setAdding] = useState(null); // null closed, else { repo }
  const [settings, setSettings] = useState(false);
  const tokens = useToken();

  // #/account/data/<net>/<repo> opens one repo (older links: #/account/data/<repo>). Anything else is the overview.
  let open = null;
  if (path[0] === 'data') {
    const rest = path.slice(isNet(path[1]) && path[2] != null ? 2 : 1).join('/');
    try { open = rest ? decodeURIComponent(rest) : null; } catch { open = rest; }
  }
  const { repos, error } = publisher;
  const repo = open != null ? repos?.find((r) => r.repo === open) : null;

  return (
    <main className={styles.main}>
      <header className={styles.accountHeader}>
        <div>
          <h1 className={styles.h1}>Your app</h1>
          <p className={styles.sub}>Free search and an MCP server over your “me” repo.</p>
        </div>
        <button className={styles.ghostBtnSm} type="button" onClick={() => setSettings(true)}>Settings</button>
      </header>

      <UseCard app={app} error={appError} onRetry={refreshMe} tokens={tokens} wallet={wallet} />

      <section className={styles.section} id="your-data">
        <div className={styles.toolbar}>
          {open != null ? (
            <div className={styles.repoHeading}>
              <a href={dataHref()} className={styles.resLink}>All data</a>
              <h2 className={styles.h2}>{open}</h2>
            </div>
          ) : <>
            <h2 className={styles.h2}>Your data</h2>
            {repos?.length > 0 && <button className={styles.primaryBtn} type="button" onClick={() => setAdding({ repo: null })}>Add data</button>}
          </>}
        </div>
        {error && (
          <div className={styles.accountNotice} role="status">
            <p>Couldn’t load your data. {error}</p>
            <button className={styles.ghostBtnSm} type="button" onClick={publisher.refresh}>Try again</button>
          </div>
        )}
        {repos === null && <p className={styles.accountNotice} role="status">Loading…</p>}
        {open == null && !error && repos?.length === 0 && (
          <div className={styles.emptyState}>
            <h3 className={styles.cardTitle}>Nothing here yet</h3>
            <p>Add a file or a CSV. Your agent can search it about a minute later.</p>
            <button className={styles.primaryBtn} type="button" onClick={() => setAdding({ repo: null })}>Add data</button>
          </div>
        )}
        {open == null && repos?.length > 0 && <RepoTable repos={repos} />}
        {open != null && repos && !repo && !error && <p className={styles.accountNotice}>This repository isn’t in your account.</p>}
        {repo && <RepoView key={repo.repo} repo={repo} address={wallet} onAdd={() => setAdding({ repo: repo.repo })} />}
      </section>

      <YourApps wallet={wallet} repos={repos} me={me} onChanged={refreshMe} onAddData={(repo) => setAdding({ repo })} />

      <PlanStrip me={me} />

      {adding && <AddDataModal
        key={adding.repo ?? ''}
        onClose={() => setAdding(null)}
        target={adding.repo}
        wallet={wallet}
        repos={repos}
        onDone={() => { publisher.refresh(); refreshMe(); }}
      />}
      <Settings open={settings} onClose={() => setSettings(false)} wallet={wallet} app={app} />
    </main>
  );
}
