import { useState } from 'react';
import { Contact } from './Footer';
import styles from './Landing.module.css';
import { useAuth } from './authContext';
import { EXPLORE_URL } from './account';

// Written for a reader who arrives skeptical: say what's different, then answer their objections head on.
// Every claim here must be checkable by a skeptic in a minute.
// Plan numbers come from worker/meter.js (PLANS, PRICES), the split from worker/splits.js (FEE_BPS): keep them in step.

const MCP = 'claude mcp add --transport http fangorn https://fangorn.network/mcp';
const MCP_TOKEN = `${MCP} --header "Authorization: Bearer <your token>"`;
const PLUGIN = `/plugin marketplace add fangorn-network/westmarch
/plugin install fangorn-index@fangorn`;
const CLI = `npm i -g @fangorn-network/sdk
fangorn init
fangorn repo init my-data
fangorn add ./my-files
fangorn commit
fangorn push`;

const HOW = [
  {
    who: '1',
    title: 'You publish',
    body: 'Each publish is a commit: the records you added or changed, linked to the commit before it and signed by your wallet. The latest commit is recorded on chain. Only you can move it.',
  },
  {
    who: '2',
    title: 'It’s indexed',
    body: 'Fangorn’s index follows every repo on the network. A new or changed repo shows up within a minute or two. Nobody approves it.',
  },
  {
    who: '3',
    title: 'It’s found',
    body: 'People search Explore in their own words. Agents search the same index over MCP. Every result says who published it.',
  },
];

// The objections a skeptic arrives with, answered plainly, including the answers that don't flatter us.
const QUESTIONS = [
  {
    title: 'Is this a crypto thing?',
    body: 'A blockchain records one fact: which commit is the latest in each repo, and who signed it. There’s no coin to buy. You log in with email, and Fangorn pays the gas.',
  },
  {
    title: 'Why not GitHub, S3 or my own site?',
    body: 'There, a platform decides who finds your data and can change or drop it. Here every record is signed by you, anyone can check it, and any app can serve it.',
  },
  {
    title: 'Is this feeding AI training sets?',
    body: 'What you publish is public, like a website. The difference: every record carries your signature, and if you run the app that serves it, agents pay you per read.',
  },
  {
    title: 'What if Fangorn goes away?',
    body: 'Your records are on IPFS and their history is on chain. The index holds no authority and its code is open: anyone can rebuild it. Keep your own copy anyway.',
  },
  {
    title: 'Can I take something back?',
    body: 'You can delete a record from your repo, but older commits stay on IPFS. Treat everything you publish as public and permanent.',
  },
  {
    title: 'Am I the product?',
    body: 'Searching needs no account. There are no ads, and nobody can pay to put results in front of you.',
  },
];

const PLANS = [
  { title: 'Free', body: '100 publishes and 50 MB a month. Fangorn pays the gas and storage.' },
  { title: 'Pay as you go', body: 'Past the plan, each publish is $0.01, plus $0.05 a MB. Your agent gets the price and pays in USDC.' },
  { title: 'Pro', body: '10,000 publishes and 5 GB a month, for $9 a month.' },
];

function Copy({ text }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={styles.copy}
      onClick={() => {
        navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? '✓ copied' : 'copy'}
    </button>
  );
}

function Cmd({ text }) {
  return (
    <div className={styles.cmd}>
      {/* Before the <pre> so the floated button (in doors) has the text wrap around it. */}
      <Copy text={text} />
      <pre>{text}</pre>
    </div>
  );
}

// Logged in → `to` (default the account page); logged out → Privy, and App sends them on to the account once
// authenticated.
export function AccountButton({ children, className = styles.btnB, to = '#/account' }) {
  const { ready, authenticated, login } = useAuth();
  if (authenticated) return <a href={to} className={className}>{children}</a>;
  return <button type="button" className={className} disabled={!ready} onClick={login}>{children}</button>;
}

function Start() {
  return (
    <section className={styles.section} id="start">
      <div className={styles.doors}>
        <div className={styles.door}>
          <h2 className={styles.doorTitle}>Publish</h2>
          <p className={styles.doorBody}>Log in with your email and upload files. Your account comes with a wallet.</p>
          <AccountButton className={styles.btnA}>Publish data</AccountButton>
          <p className={styles.doorNext}>
            Or let your agent publish: make an API token on your account page, then add Fangorn with it.
          </p>
          <div className={styles.terminal}><Cmd text={MCP_TOKEN} /></div>
          <details className={styles.disclose}>
            <summary>From a terminal</summary>
            <p>The CLI signs with its own key and pays its own gas.</p>
            <div className={styles.terminal}><Cmd text={CLI} /></div>
          </details>
        </div>
        <div className={styles.door}>
          <h2 className={styles.doorTitle}>Find</h2>
          <p className={styles.doorBody}>
            Search <a href={EXPLORE_URL} className={styles.link}>Explore</a>, or give your agent the index. In Claude Code:
          </p>
          <div className={styles.terminal}><Cmd text={PLUGIN} /></div>
          <p className={styles.doorNext}>Any other MCP client: <code>https://fangorn.network/mcp</code>. No token needed to search. For example:</p>
          <div className={styles.terminal}><Cmd text={MCP} /></div>
        </div>
      </div>

      <p className={styles.doorNext}>
        Repos live on Base Sepolia, a testnet, for now. Payments are USDC on Base. Everything you publish is public
        and permanent.
      </p>
    </section>
  );
}

function How() {
  return (
    <section className={styles.section}>
      <h2 className={styles.h2}>How it works</h2>
      <ol className={styles.steps}>
        {HOW.map((f) => (
          <li key={f.title} className={styles.step}>
            <span className={styles.stepWho}>{f.who}</span>
            <h3 className={styles.cardTitle}>{f.title}</h3>
            <p className={styles.cardBody}>{f.body}</p>
          </li>
        ))}
      </ol>
      <p className={styles.sectionSub}>
        The code is open: <a href="https://github.com/fangorn-network" className={styles.link}>github.com/fangorn-network</a>.
        Details in <a href="https://docs.fangorn.network" className={styles.link}>the docs</a>.
      </p>
    </section>
  );
}

function Apps() {
  return (
    <section className={styles.section}>
      <h2 className={styles.h2}>No app owns your data</h2>
      <p className={styles.sectionSub}>
        An app is a search over repos: pick anyone’s repos, and it serves them to agents over MCP at its own address.
        Anyone can build one over anyone’s data. An app that serves you badly can be replaced by a better one built on
        the very same data.
      </p>
      <p className={styles.sectionSub}>
        Charge agents for reads if you like. They pay in USDC; you get 90%, Fangorn 10%, split on chain.
      </p>
      <a href="#/deploy" className={styles.btnB}>Build an app</a>
    </section>
  );
}

function Questions() {
  return (
    <section className={styles.section}>
      <h2 className={styles.h2}>Fair questions</h2>
      <div className={styles.bento}>
        {QUESTIONS.map((q) => (
          <div key={q.title} className={styles.card}>
            <h3 className={styles.cardTitle}>{q.title}</h3>
            <p className={styles.cardBody}>{q.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

function Pricing() {
  return (
    <section className={styles.section} id="pricing">
      <h2 className={styles.h2}>Pricing</h2>
      <div className={styles.bento} style={{ '--cols': 3 }}>
        {PLANS.map((p) => (
          <div key={p.title} className={styles.card}>
            <h3 className={styles.cardTitle}>{p.title}</h3>
            <p className={styles.cardBody}>{p.body}</p>
          </div>
        ))}
      </div>
      <p className={styles.sectionSub}>
        Searching is free. Apps are free to run within their limits; <a href="#/deploy" className={styles.link}>the
        deploy page</a> quotes anything past them.
      </p>
    </section>
  );
}

export default function Landing() {
  return (
    <main>
      <section className={styles.hero}>
        <h1 className={styles.h1}>Proof over permission.</h1>
        <p className={styles.sub}>
          Publish data that nobody has to approve and nobody can quietly change. People and AI agents find it in
          minutes, and every result says who published it.
        </p>
        <div className={styles.ctas}>
          <a href="#start" className={styles.btnA}>Get started</a>
          <a href={EXPLORE_URL} className={styles.btnB}>Explore</a>
        </div>
      </section>
      <Start />
      <How />
      <Apps />
      <Questions />
      <Pricing />
      <Contact />
    </main>
  );
}
