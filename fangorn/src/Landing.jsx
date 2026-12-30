import { CopyButton } from './CopyButton';
import styles from './Landing.module.css';
import CartridgeStory from './CartridgeStory';
import { useAuth } from './authContext';
import { useEffect, useState } from 'react';
import { EXPLORE_URL, repoHref, useListings } from './account';
import { CLIENTS, DEPLOYED, SITE_MCP } from './clients';
import { Mark } from './Mark';
import { DEFAULT_NET } from './fangorn';
import { TIERS, describe, sizeOf } from './tiers';
import { estimate } from './estimate';

const NET_SUFFIX = DEFAULT_NET === 'base' ? '' : '-sepolia';
// An example address: always the deployed site's, also under `npm run local`.
// Where every view's MCP is served (worker/apps.js).
const VIEW_URL = `${DEPLOYED.replace(/^https:\/\//, '')}/apps/<name>${NET_SUFFIX}/mcp`;
const EXAMPLE_MCP = `${DEPLOYED}/apps/kelp-surveys${NET_SUFFIX}/mcp`;

// The three ways in. Each is the real thing: the command, the prompt, the script (worker/mcp.js: whoami, create_app, publish).
const PUBLISH_CLIENTS = CLIENTS.filter((c) => c.oauth || c.token !== false);
// Reading needs no token: the site's MCP searches the registry and calls public views unauthenticated (worker/mcp.js).
const READ_PROMPT = 'Find a view on Fangorn about MCP servers and show me what’s in it.';
const PROMPT = 'Create a public view on Fangorn called "Kelp surveys" from the CSVs in ./surveys, one record per row. Price it at $0.01 a call.';
const SCRIPT = `import { readFile } from 'node:fs/promises';

const call = async (name, args = {}) => {
  const res = await fetch('${SITE_MCP}', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: \`Bearer \${process.env.FANGORN_TOKEN}\` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const { result } = await res.json();
  if (result.isError) throw new Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
};

const rows = JSON.parse(await readFile('surveys.json', 'utf8'));
const { address } = await call('whoami');

const app = await call('create_app', {
  name: 'Kelp surveys',
  description: 'Kelp forest dive surveys: site, date, species counts.',
  follow: [\`\${address}/kelp-surveys\`],
  price: 0.01, // USD per call, settled in USDC over x402, to your wallet. Omit for a free view.
});

await call('publish', {
  repo: 'kelp-surveys',
  records: rows.map((row) => ({ id: String(row.id), type: 'survey', payload: row })),
});

console.log(app.mcp); // ${EXAMPLE_MCP}`;

const WAYS = [
  { key: 'agent', name: 'From your agent' },
  { key: 'script', name: 'In 30 lines of code' },
  { key: 'browser', name: 'In the browser' },
];

// The tools every view's MCP exposes (westmarch src/indexer/mcp.js).
const TOOLS = [
  ['search', 'Hybrid retrieval over the records: embeddings and full text, ranked together. Semantic-only and lexical-only modes, and a filter on record type.'],
  ['gist', 'The centroids of the embedding space: what the view holds, clustered, with each cluster’s size, distinguishing terms and exemplars. Always free, so an agent knows what it’s buying before it pays.'],
  ['get', 'One record at its current version, with provenance: publisher, repo, CID, and the repo’s head on chain when it was read.'],
  ['repos', 'The repos behind the view, and how many records each one holds.'],
];

// What it's built on. Each is true of every public repo (the SDK; westmarch README).
const UNDER = [
  ['Signed', 'Every record is signed by its publisher’s wallet. A reader verifies who published it without trusting Fangorn, or the view that served it.'],
  ['Content addressed', 'Records and files live on IPFS, by CID. A hit carries its CID, so what an agent paid for is exactly what it can fetch and check.'],
  ['Anchored', 'Each repo’s head is committed on Base. History is ordered and public, and nobody rewrites it quietly, us included.'],
  ['Rebuildable', 'A view is an index over that history, nothing more. Anyone can rebuild it from the chain and IPFS, and you can run your own.'],
];

const QUESTIONS = [
  ['What is MCP?', 'MCP stands for Model Context Protocol. It’s a standard way for AI agents to connect to tools and data. Think of it as the slot that lets the same cartridge fit different consoles. For example, connect your agent to Fangorn and it can search your notes when you ask a question.'],
  ['What data works?', 'Anything you can express as typed records: rows, documents, listings, logs, catalog entries. A record is JSON, and it can carry a file of up to 25 MiB. The view embeds the text of your records, so descriptive payloads retrieve better.'],
  ['How does payment work?', 'You set a price per call. A priced view answers an unpaid call with a 402, the caller signs a USDC payment over x402, and the call goes through. Settlement is peer to peer, straight to your wallet. Fangorn takes 0% of sales.'],
  ['Can a view be private?', 'Yes. A private view is sealed: its records are encrypted, it stays out of the registry, and only your tokens open it. Put a price on one and a paid call gets that call’s answer, opened, and nothing else.'],
  ['Do I need a wallet?', 'You need one, but you don’t need to bring one. Sign in with email and Fangorn creates an embedded wallet that signs your commits and receives your payments. Or connect your own.'],
  ['Can I take something down?', 'You can delete records, and they leave search within moments. But public history is public: earlier commits stay on IPFS and on chain. Publish accordingly.'],
  ['What if Fangorn goes away?', 'Your repos don’t. They are signed by you, stored on IPFS and anchored on Base, readable without us. Any index over them can be rebuilt from that history.'],
];

function Command({ children, label }) {
  return (
    <div className={styles.command}>
      <CopyButton key={children} text={children} label={label} className={styles.copy} />
      <pre><code>{children}</code></pre>
    </div>
  );
}

/** The tiers in force here (GET /api/tiers: src/tiers.js, with this environment's TIERS over it); the file's until it answers. */
function useTiers() {
  const [state, setState] = useState({ tiers: TIERS, lines: describe(TIERS), metered: null });
  useEffect(() => {
    let cancelled = false;
    fetch('/api/tiers').then((r) => (r.ok ? r.json() : null)).then((v) => { if (!cancelled && v?.tiers && v.lines) setState(v); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  return state;
}

const money = (n) => (n === 0 ? '$0' : n < 0.01 ? '<$0.01' : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const months = (n) => (n >= 24 ? `${Math.round(n / 12)} years` : n >= 1 ? `${Math.round(n)} month${Math.round(n) === 1 ? '' : 's'}` : 'under a month');

const INPUTS = [
  ['publishesPerMonth', 'Publishes a month', 300],
  ['mbPerMonth', 'Uploads a month (MB)', 50],
  ['views', 'Views', 1],
  ['searchesPerDay', 'Searches a day, each view', 100],
];

/** What that use would cost a month, from the tiers in force (src/estimate.js). */
function Estimator({ tiers }) {
  const [usage, setUsage] = useState(() => Object.fromEntries(INPUTS.map(([k, , v]) => [k, v])));
  const e = estimate(usage, tiers);
  const f = tiers.free;
  return (
    <div className={styles.estimator}>
      <h3 className={styles.cardTitle}>Estimate your cost</h3>
      <div className={styles.estimateInputs}>
        {INPUTS.map(([k, label]) => (
          <label key={k}>
            <span>{label}</span>
            <input type="number" min="0" inputMode="numeric" value={usage[k]} onChange={(ev) => setUsage((u) => ({ ...u, [k]: ev.target.value }))} />
          </label>
        ))}
      </div>
      <dl className={styles.estimateLines}>
        <div><dt>Publishes past {f.publishesPerMonth.toLocaleString('en-US')} a month</dt><dd>{money(e.publishes)}</dd></div>
        <div>
          <dt>Uploads{e.freeMonths != null && <>, once your free {sizeOf(f.storageBytes)} is used (about {months(e.freeMonths)})</>}</dt>
          <dd>{money(e.storage)}</dd>
        </div>
        <div><dt>{e.paidViews ? `${e.paidViews} view${e.paidViews === 1 ? '' : 's'} past the ${f.views} free` : `Views (${f.views} free)`}</dt><dd>{money(e.views)}</dd></div>
        <div className={styles.estimateTotal}><dt>{e.free ? 'Free for now' : 'About, a month'}</dt><dd>{money(e.free ? 0 : e.total)}</dd></div>
      </dl>
      {e.overViews && <p className={styles.cardBody}>More than {tiers.payg.views} views: <a className={styles.link} href="mailto:fangorn@fangorn.network">talk to us</a>.</p>}
      <p className={styles.cardBody}>An estimate. Views are billed for what they actually use.</p>
    </div>
  );
}

export function Pricing({ embedded = false }) {
  const { tiers, lines, metered } = useTiers();
  return (
    <section className={`${styles.section} ${styles.centered} ${styles.pricing}`} id="pricing">
      {embedded ? <h2 className={styles.h2}>Pricing</h2> : <h1 className={styles.h2}>Pricing</h1>}
      <p className={styles.sectionSub}>Past the free tier, a view is metered. Fangorn takes 0% of sales.</p>
      <div className={styles.plans}>
        <article className={styles.card}>
          <h3 className={styles.cardTitle}>Free</h3>
          <p className={styles.price}>$0</p>
          <ul className={styles.planLines}>{lines.free.map((l) => <li key={l}>{l}</li>)}</ul>
        </article>
        <article className={styles.card}>
          <h3 className={styles.cardTitle}>Pay as you go</h3>
          <p className={styles.price}>${tiers.payg.publish} <span>/ publish</span></p>
          <ul className={styles.planLines}>{lines.payg.map((l) => <li key={l}>{l}</li>)}</ul>
          {metered === false && <p className={styles.cardBody}>Not on the test network: here, free is the limit.</p>}
        </article>
      </div>
      <Estimator tiers={tiers} />
    </section>
  );
}

/** Pick an agent, get its one way to add the server. The marks double as the list of what's supported. */
function AgentSetup() {
  const [key, setKey] = useState(CLIENTS[0].key);
  const client = CLIENTS.find((c) => c.key === key);
  return (
    <div className={styles.agents}>
      <div className={styles.agentTabs} role="tablist" aria-label="Your agent">
        {CLIENTS.map((c) => (
          <button key={c.key} type="button" role="tab" aria-selected={c.key === key} className={styles.agentTab} onClick={() => setKey(c.key)}>
            <Mark name={c.mark} size={22} />
            <span>{c.name}</span>
          </button>
        ))}
      </div>
      <div className={styles.agentPanel} role="tabpanel" aria-label={client.name}>
        <p>{client.how}</p>
        <Command label="Copy">{client.block(SITE_MCP)}</Command>
      </div>
    </div>
  );
}

/** The three ways to create a view, one shown at a time. */
function Start({ authenticated }) {
  const [key, setKey] = useState(WAYS[0].key);
  const [read, setRead] = useState(false);
  const [agent, setAgent] = useState('codex');
  const clients = read ? CLIENTS : PUBLISH_CLIENTS;
  const client = clients.find((c) => c.key === agent) ?? clients[0];
  const oauth = !read && client.oauth;
  const token = <a className={styles.link} href="#/account">Create a token</a>;
  return (
    <div className={styles.start}>
      <div className={styles.agentTabs} role="tablist" aria-label="How to start">
        {WAYS.map((w) => (
          <button key={w.key} type="button" role="tab" aria-selected={w.key === key} className={styles.agentTab} onClick={() => setKey(w.key)}>{w.name}</button>
        ))}
      </div>
      {key === 'agent' && (
        <div role="tabpanel" aria-label="From your agent">
          <div className={styles.mode} role="radiogroup" aria-label="What your agent can do">
            {[[false, 'Read and publish'], [true, 'Read only']].map(([v, label]) => (
              <button key={label} type="button" role="radio" aria-checked={read === v} className={styles.modeBtn} onClick={() => setRead(v)}>{label}</button>
            ))}
          </div>
          <ol className={styles.steps}>
            <li>
              <label className={styles.pick}>
                <span>Add Fangorn to</span>
                <select value={client.key} onChange={(e) => setAgent(e.target.value)} aria-label="Your agent">
                  {clients.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
                </select>
                <span className={styles.pickNote}>{read ? 'No token needed.' : oauth ? 'Sign in with OAuth' : token}</span>
              </label>
              {read && client.how && <p className={styles.pickHow}>{client.how}</p>}
              <Command label="Copy">{client.block(SITE_MCP, read || oauth ? undefined : '<your token>')}</Command>
              {oauth && (
                <>
                  <p className={styles.pickHow}>{oauth.how}</p>
                  {oauth.command && <Command label="Copy">{oauth.command}</Command>}
                  <p className={styles.pickHow}>
                    <span>Sign in with email. Check the callback address and wallet before choosing <strong>Allow access</strong>.
                    This grants {client.name} <strong>Everything</strong>, including private data, record deletion and spending wallet funds.
                    {client.key === 'codex' && <a className={styles.link} href="https://docs.fangorn.network/reference/mcp#add-it-to-your-agent"> Switching from a token?</a>}</span>
                  </p>
                </>
              )}
            </li>
            <li>
              <p>{oauth ? `Ask ${client.name} to call whoami. Check that the wallet address is yours, then try this.` : 'Ask.'}</p>
              <Command label="Copy">{read ? READ_PROMPT : PROMPT}</Command>
            </li>
            <li>
              {read ? (
                <p>It finds views in the registry and reads them. No account.</p>
              ) : (
                <>
                  <p>Get an MCP.</p>
                  <div className={styles.result}><code>{EXAMPLE_MCP}</code></div>
                </>
              )}
            </li>
          </ol>
        </div>
      )}
      {key === 'script' && (
        <div className={styles.panel} role="tabpanel" aria-label="In 30 lines of code">
          <Command label="Copy script">{SCRIPT}</Command>
          <p className={styles.pickNote}>{token} for <code>FANGORN_TOKEN</code>.</p>
        </div>
      )}
      {key === 'browser' && (
        <ol className={styles.steps} role="tabpanel" aria-label="In the browser">
          <li><p>Upload your files.</p></li>
          <li><p>Create a view. Set a price.</p></li>
          <li>
            <p>Copy the MCP URL.</p>
            <a href="#/account/data" className={styles.btnA}>{authenticated ? 'Your data' : 'Start free'}</a>
          </li>
        </ol>
      )}
    </div>
  );
}

const ago = (iso) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!Number.isFinite(s)) return '';
  return s < 3600 ? `${Math.max(1, Math.round(s / 60))}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
};

/** What changed last: the registry lists repos newest update first. Nothing when it doesn't answer. */
function Latest() {
  const listings = useListings();
  const latest = listings ? [...listings.values()].slice(0, 6) : [];
  if (!latest.length) return null;
  return (
    <section className={styles.section} id="latest">
      <div className={styles.headRow}>
        <h2 className={styles.h2}>Latest in the registry</h2>
        <a className={styles.link} href={EXPLORE_URL}>See all</a>
      </div>
      <div className={styles.live}>
        {latest.map((l) => (
          <a key={`${l.publisher}/${l.repo}`} className={styles.liveCard} href={repoHref(l.publisher, l.repo)}>
            <span className={styles.when}>{ago(l.updated)}</span>
            <h3 className={styles.cardTitle}>{l.name || l.repo}</h3>
            {l.description && <p>{l.description}</p>}
          </a>
        ))}
      </div>
    </section>
  );
}

/** #/how: the detail the landing page leaves out. */
export function How() {
  return (
    <main>
      <section className={styles.section}>
        <h1 className={styles.h2}>How it works</h1>
        <h2 className={styles.h3}>Inside a cartridge</h2>
        <p className={styles.sectionSub}>
          A cartridge is what Fangorn calls a <strong>view</strong>. You publish records to a repo.
          The view indexes those records and gives your agent an MCP server it can query.
          When you publish a change, the view updates at the same address.
        </p>
        <h2 className={styles.h3}>The MCP exposes four tools</h2>
        <dl className={styles.tools}>
          {TOOLS.map(([name, does]) => <div key={name}><dt><code>{name}</code></dt><dd>{does}</dd></div>)}
        </dl>
      </section>

      <section className={styles.section} id="underneath">
        <h2 className={styles.h3}>What’s underneath</h2>
        <dl className={styles.under}>
          {UNDER.map(([name, does]) => <div key={name}><dt>{name}</dt><dd>{does}</dd></div>)}
        </dl>
      </section>

      <section className={styles.section} id="agents">
        <h2 className={styles.h3}>Fangorn is an MCP too</h2>
        <p className={styles.sectionSub}>
          <code>{SITE_MCP}</code>. Unauthenticated, it searches the registry and calls any public view.
          Connect with OAuth or <a className={styles.link} href="#/account">a token</a> to publish and run your views.
        </p>
        <AgentSetup />
      </section>

    </main>
  );
}

export default function Landing() {
  const { authenticated } = useAuth();
  const { tiers } = useTiers();
  const f = tiers.free;

  return (
    <main>
      <section className={styles.hero}>
        <h1 className={styles.h1}>A Sovereign Cloud for You and Your Agent.</h1>
        <p className={styles.sub}>With Fangorn Cloud, your data becomes a cartridge you can plug into different agents. Keep it private, share it for free, or charge per query.</p>
        <div className={styles.ctas}>
          <a href="#/account/data" className={styles.btnA}>{authenticated ? 'Your data' : 'Start free'}</a>
          <a href={EXPLORE_URL} className={styles.btnB}>Explore the registry</a>
        </div>
        <div className={styles.quickSetup}>
          <div className={styles.endpoint}>
            <code>{SITE_MCP}</code>
            <CopyButton text={SITE_MCP} label="Copy URL" className={styles.copy} />
          </div>
          <a className={styles.link} href="#start">MCP setup guide ↓</a>
        </div>
        {DEFAULT_NET !== 'base' && <p className={styles.heroNote}>Testnet: Base Sepolia.</p>}
      </section>

      <section className={styles.section} id="cartridge" aria-label="Your agent’s second brain">
        <CartridgeStory />
      </section>

      <div className={styles.setupBand}>
        <section className={`${styles.section} ${styles.centered}`} id="start" aria-label="Getting started">
          <h2 className={styles.h2}>MCP setup guide</h2>
          <p className={styles.sectionSub}>MCP is how your agent connects to Fangorn. Use it to explore public cartridges or publish your own. Fangorn calls each cartridge a <strong>view</strong>.</p>
          <Start authenticated={authenticated} />
        </section>

        <section className={styles.section} id="get" aria-label="What a view is">
          <div className={styles.gets}>
            <article className={styles.card}>
              <h2 className={styles.cardTitle}>A hosted MCP</h2>
              <p className={styles.cardBody}>Nothing to deploy.</p>
              <code className={styles.pattern}>{VIEW_URL}</code>
            </article>
            <article className={styles.card}>
              <h2 className={styles.cardTitle}>Listed in the registry</h2>
              <p className={styles.cardBody}>Agents find it and call it.</p>
            </article>
            <article className={styles.card}>
              <h2 className={styles.cardTitle}>x402 on every call</h2>
              <p className={styles.cardBody}>USDC, to your wallet. 0% fee.</p>
            </article>
          </div>
          <p className={styles.trust}>
            Signed records. Content addressed on IPFS. Anchored on Base.
            {' '}<a className={styles.link} href="#/how">How it works</a>
            {' · '}<a className={styles.link} href="#/pricing">Pricing</a>
            {' · '}Free for {f.views} views
          </p>
        </section>
      </div>

      <Latest />
      <div className={styles.band}>
        <Pricing embedded />
      </div>

      <section className={`${styles.section} ${styles.centered}`}>
        <h2 className={styles.h2}>Frequently asked questions</h2>
        <div className={styles.detailList}>
          {QUESTIONS.map(([question, answer]) => (
            <details key={question}>
              <summary>{question}</summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
        <p className={styles.contact}><a className={styles.link} href="mailto:fangorn@fangorn.network">fangorn@fangorn.network</a></p>
      </section>
    </main>
  );
}
