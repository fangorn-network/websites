import { useEffect, useState } from 'react';
import landing from './Landing.module.css';
import styles from './Explore.module.css';
import { EXPLORE_URL, readListings, repoHref } from './account';
import { CHAIN, DEFAULT_NET } from './fangorn';

function Results({ query }) {
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    readListings({ q: query, k: 50, requireResponse: true }).then(
      (listings) => { if (!cancelled) setRows([...listings.values()]); },
      () => { if (!cancelled) setFailed(true); },
    );
    return () => { cancelled = true; };
  }, [query, attempt]);

  if (failed) return (
    <div className={styles.message}>
      <p role="status">Explore couldn’t load the public index.</p>
      <button type="button" className={landing.btnB} onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>Try again</button>
    </div>
  );
  if (!rows) return <p className={styles.message} role="status">{query ? 'Searching…' : 'Loading repositories…'}</p>;
  if (!rows.length) return (
    <p className={styles.message} role="status">
      {query ? 'No matches. Try a different search or clear it to browse all repositories.' : 'No repositories are listed yet.'}
    </p>
  );

  return (
    <>
      <h2 className={styles.resultHeading} aria-live="polite">
        {query ? `${rows.length === 50 ? 'Top ' : ''}${rows.length} ${rows.length === 1 ? 'result' : 'results'} for “${query}”` : 'Recently updated'}
      </h2>
      <ul className={styles.results}>
        {rows.map((r) => (
          <li key={`${r.publisher}/${r.repo}`}>
            <a className={styles.result} href={repoHref(r.publisher, r.repo, DEFAULT_NET)}>
              <h3>{r.name || r.repo}</h3>
              {r.description && <p>{r.description}</p>}
              <p className={styles.publisher}>
                {r.name && r.name !== r.repo && <>{r.repo} · </>}
                Published by {r.publisher.slice(0, 6)}…{r.publisher.slice(-4)}
              </p>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

function SearchForm({ query }) {
  const [text, setText] = useState(query);
  const [previousQuery, setPreviousQuery] = useState(query);
  if (query !== previousQuery) {
    setPreviousQuery(query);
    setText(query);
  }

  function search(event) {
    event.preventDefault();
    const next = text.trim();
    setText(next);
    if (next !== query) location.hash = next ? `${EXPLORE_URL}?${new URLSearchParams({ q: next })}` : EXPLORE_URL;
  }

  return (
    <form role="search" onSubmit={search} className={styles.search}>
      <label htmlFor="explore-search">Search public repositories</label>
      <div className={styles.searchControls}>
        <input id="explore-search" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Try city council minutes" />
        <button className={landing.btnA} type="submit">Search</button>
      </div>
    </form>
  );
}

export default function Explore({ query }) {
  return (
    <main>
      <section className={`${landing.section} ${styles.explore}`}>
        <h1 className={landing.h2}>Explore data</h1>
        <p className={landing.sectionSub}>Search and download public data published on {CHAIN.name}.</p>
        <SearchForm query={query} />
        {query && <a className={landing.link} href={EXPLORE_URL}>Clear search</a>}
        <Results query={query} key={query} />
      </section>
    </main>
  );
}
