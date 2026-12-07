import { CopyButton } from './CopyButton';
import styles from './Landing.module.css';
import { useAuth } from './authContext';
import { useEffect, useState } from 'react';
import { EXPLORE_URL } from './account';
import { CLIENTS, Mark, SITE_MCP } from './clients';
import { TIERS, describe, sizeOf } from './tiers';
import { estimate } from './estimate';

const CLI = `npm i -g @fangorn-network/sdk
fangorn init
fangorn repo init my-data
fangorn add ./my-files
fangorn commit
fangorn push`;

const QUESTIONS = [
  ['Do I need a wallet?', 'You can browse without an account. When you sign in with email, Fangorn creates a wallet to sign your updates. You can also connect a wallet you already use.'],
  ['Can I take something down?', 'You can remove records from the current version, but earlier versions may still be available on IPFS. Publish only what you are comfortable making public.'],
  ['What happens if Fangorn goes away?', 'Fangorn searches an index of public repositories. Anyone can rebuild that index from the published history. Keep your own copy of anything you publish.'],
];

function Command({ children, label }) {
  return (
    <div className={styles.command}>
      <CopyButton text={children} label={label} className={styles.copy} />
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
      {e.overViews && <p className={styles.cardBody}>More than {tiers.payg.views} views: <a className={styles.link} href="#contact">talk to us</a>.</p>}
      <p className={styles.cardBody}>An estimate. Views are billed for what they actually use.</p>
    </div>
  );
}

function Pricing() {
  const { tiers, lines, metered } = useTiers();
  return (
    <section className={styles.section} id="pricing">
      <h2 className={styles.h2}>Pricing</h2>
      <p className={styles.sectionSub}>Free to start. Searching public data is always free.</p>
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

export default function Landing() {
  const { authenticated } = useAuth();

  return (
    <main>
      <section className={styles.hero}>
        <h1 className={styles.h1}>Publish data people and AI agents can find.</h1>
        <p className={styles.sub}>
          Share files in a public repository, or search what others have published.
          Every update is signed, so readers can verify who published it.
        </p>
        <div className={styles.ctas}>
          <a href={EXPLORE_URL} className={styles.btnA}>Explore data</a>
          <a href="#/account/data" className={styles.btnB}>{authenticated ? 'Your data' : 'Publish data'}</a>
        </div>
        <p className={styles.heroNote}>Browsing is free and open to everyone.</p>
      </section>

      <section className={styles.section} id="start" aria-label="Getting started">
        <div className={styles.doors}>
          <article className={styles.door}>
            <h2 className={styles.doorTitle}>Share a dataset</h2>
            <p className={styles.doorBody}>
              Sign in, choose a repository, and upload files. Share the repository’s public link while Fangorn adds it to search.
            </p>
            <p className={styles.cardBody}>
              Browser publishing uses Base Sepolia, a test network. Published data is public and can remain accessible in older versions.
            </p>
          </article>
          <article className={styles.door}>
            <h2 className={styles.doorTitle}>Search from your agent</h2>
            <p className={styles.doorBody}>
              Connect an agent through MCP to search the same public repositories you see in Explore. Public search requires no API token.
            </p>
            <a className={styles.link} href="#agents">See agent setup</a>
          </article>
        </div>
      </section>

      <div className={styles.band}>
        <section className={styles.section} id="agents">
          <h2 className={styles.h2}>Set up an agent</h2>
          <p className={styles.sectionSub}>
            Fangorn is an MCP server at <code>{SITE_MCP}</code>. Pick your agent and add it. Searching public data needs no token.
          </p>
          <AgentSetup />
          <div className={styles.detailList}>
            <details>
              <summary>Publish from an agent or terminal</summary>
              <p><a className={styles.link} href="#/account">Make a token</a> in your account for your agent, or use the CLI with your own wallet and network fees.</p>
              <Command label="Copy CLI commands">{CLI}</Command>
            </details>
          </div>
        </section>
      </div>

      <Pricing />

      <section className={styles.section}>
        <h2 className={styles.h2}>Frequently asked questions</h2>
        <div className={styles.detailList}>
          {QUESTIONS.map(([question, answer]) => (
            <details key={question}>
              <summary>{question}</summary>
              <p>{answer}</p>
            </details>
          ))}
          <details>
            <summary>Can I build an app on this data?</summary>
            <p>
              You can build a search app from public repositories and serve it to agents at your own MCP address.
              If you charge for reads, you receive 90% of each payment in USDC.
            </p>
            <p><a className={styles.link} href="https://docs.fangorn.network/build">Read the build guide</a></p>
          </details>
        </div>
        <p className={styles.contact} id="contact">Questions? <a className={styles.link} href="mailto:fangorn@fangorn.network">fangorn@fangorn.network</a></p>
      </section>
    </main>
  );
}
