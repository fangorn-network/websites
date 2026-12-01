import { CopyButton } from './CopyButton';
import styles from './Landing.module.css';
import { useAuth } from './authContext';
import { EXPLORE_URL } from './account';

const MCP = 'claude mcp add --transport http fangorn https://fangorn.network/mcp';
const PLUGIN = `/plugin marketplace add fangorn-network/westmarch
/plugin install fangorn-index@fangorn`;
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
            Search public data with the Fangorn MCP server. To publish through your agent, create an API token in your account.
          </p>
          <div className={styles.detailList}>
            <details>
              <summary>Search with Claude Code</summary>
              <p>Run these commands in Claude Code to install the Fangorn search plugin.</p>
              <Command label="Copy plugin commands">{PLUGIN}</Command>
            </details>
            <details>
              <summary>Search with another MCP client</summary>
              <p>Add <code>https://fangorn.network/mcp</code> as an HTTP MCP server. You can also add it directly in Claude Code.</p>
              <Command label="Copy MCP command">{MCP}</Command>
            </details>
            <details>
              <summary>Publish from an agent or terminal</summary>
              <p><a className={styles.link} href="#/account/api">Set up an API token</a> for your agent, or use the CLI with your own wallet and network fees.</p>
              <Command label="Copy CLI commands">{CLI}</Command>
            </details>
          </div>
        </section>
      </div>

      <section className={styles.section} id="pricing">
        <h2 className={styles.h2}>Publishing API pricing</h2>
        <p className={styles.sectionSub}>These limits apply to the publishing API. Searching Explore is free.</p>
        <div className={styles.plans}>
          <article className={styles.card}>
            <h3 className={styles.cardTitle}>Free</h3>
            <p className={styles.price}>$0 <span>/ month</span></p>
            <p className={styles.cardBody}>100 publishes and 50 MB per month.</p>
          </article>
          <article className={styles.card}>
            <h3 className={styles.cardTitle}>Pro</h3>
            <p className={styles.price}>$9 <span>/ month</span></p>
            <p className={styles.cardBody}>10,000 publishes and 5 GB per month.</p>
          </article>
          <article className={styles.card}>
            <h3 className={styles.cardTitle}>Pay as you go</h3>
            <p className={styles.price}>$0.01 <span>/ publish</span></p>
            <p className={styles.cardBody}>Plus $0.05 per MB beyond your plan. Pay in USDC.</p>
          </article>
        </div>
      </section>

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
