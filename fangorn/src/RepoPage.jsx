import { useEffect, useState } from 'react';
import { isAddress } from 'viem';
import styles from './Home.module.css';
import { CopyButton } from './CopyButton';
import { EXPLORE_URL, readRepoPage, repoLink } from './account';
import { DEFAULT_NET, NETWORKS } from './fangorn';
import { truncate, explorer, formatBytes } from './format';
import { AddToApp } from './Apps';

// One repo's public page: the link a publisher shares. Anyone can open it, no login. It reads
// the repo from the chain and IPFS, so it's current the moment a publish lands.

// ponytail: renders every record up to this; page it when repos get big.
const SHOWN = 200;

// Save a JSON download in the browser.
function save(name, data) {
  const json = JSON.stringify(data, null, 2);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  a.download = `${name.replace(/[^\w.-]+/g, '_')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000); // revoking at once can cancel it in Firefox
}
// A file record downloads as the file itself (an IPFS link). Anything else falls back to the record as JSON.
async function download(name, r) {
  const fields = r.fields;
  // The CLI (`fangorn add`) stages a text file as { path, text }: save it as that file.
  const cliText = typeof fields.text === 'string' && typeof fields.path === 'string';
  if (!cliText && !isUrl(fields.file)) return save(name, exportOf(r));
  // fetch → blob so the filename sticks; `download` is ignored on cross-origin links.
  const blob = cliText ? new Blob([fields.text], { type: 'text/plain' }) : await fetch(fields.file).then((res) => {
    if (!res.ok) throw new Error('Couldn’t download this file. Try again.');
    return res.blob();
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = cliText ? fields.path.split('/').pop() : (fields.title ?? name);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// What a download holds for one record.
const exportOf = (r) => ({ id: r.id, title: r.title, fields: r.fields });

const isUrl = (v) => typeof v === 'string' && /^(https?:\/\/|data:)/.test(v);

// A field's value: a link, an image for an image file, else text.
function Value({ k, v, fields }) {
  if (isUrl(v)) {
    const data = v.startsWith('data:');
    if ((k === 'file' && String(fields.mime ?? '').startsWith('image/')) || v.startsWith('data:image/')) {
      return <img src={v} alt={fields.title ?? ''} style={{ maxWidth: '100%', maxHeight: 240, display: 'block', marginTop: 4 }} />;
    }
    if (data) return <a className={styles.resLink} href={v} download={fields.title ?? k}>Download</a>;
    return <a className={`${styles.resLink} ${styles.fieldLink}`} href={v} target="_blank" rel="noreferrer">{k === 'file' ? 'Open file' : v}</a>;
  }
  if (k === 'size' && fields.mime && typeof v === 'number') return <span>{formatBytes(v)}</span>;
  const text = typeof v === 'string' ? v : JSON.stringify(v) ?? '—';
  return <span>{text.length > 400 ? `${text.slice(0, 400)}…` : text}</span>;
}

/** A record's fields. */
export function Fields({ fields }) {
  const shown = Object.entries(fields).filter(([k]) => k !== 'title' && k !== 'id');
  return (
      <dl className={styles.recordFields}>
        {shown.map(([k, v]) => (
          <div key={k} style={{ display: 'contents' }}>
            <dt className={styles.fieldLabel}>{k}</dt>
            <dd><Value k={k} v={v} fields={fields} /></dd>
          </div>
        ))}
      </dl>
  );
}

function Listing({ repo, r }) {
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function downloadRecord() {
    setBusy(true);
    setError(null);
    try {
      await download(`${repo}-${r.id}`, r);
    } catch {
      setError('Couldn’t download this record. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className={styles.collection}>
      <div className={styles.collectionHead}>
        <h3 className={styles.rowName}>{r.title}</h3>
        <button className={styles.ghostBtnSm} type="button" onClick={downloadRecord} disabled={busy}
          aria-label={`Download ${r.title}`}>{busy ? 'Downloading…' : 'Download'}</button>
      </div>
      <Fields fields={r.fields} />
      {error && <p className={styles.formError} role="alert">{error}</p>}
    </article>
  );
}

export default function RepoPage({ net, publisher, repo }) {
  const [page, setPage] = useState(undefined); // undefined loading, { tip, records }, { error }
  const [attempt, setAttempt] = useState(0);
  const valid = isAddress(publisher);

  useEffect(() => {
    if (!valid) return;
    let cancelled = false;
    readRepoPage(publisher, repo, net)
      .then((p) => !cancelled && setPage(p))
      .catch((err) => !cancelled && setPage({ error: err.shortMessage ?? err.message }));
    return () => { cancelled = true; };
  }, [net, publisher, repo, valid, attempt]);

  const records = page?.records ?? [];

  return (
    <main className={styles.main}>
      <header className={styles.welcome}>
        <a className={styles.resLink} href={EXPLORE_URL}>Explore public data</a>
        <h1 className={`${styles.h1} ${styles.publicTitle}`}>{repo || 'Public repository'}</h1>
        {valid && <p className={styles.repoMeta}>
          <span>Published by <a className={styles.resLink} href={explorer(publisher, net)} target="_blank" rel="noreferrer">{truncate(publisher, 8, 6)}</a></span>
          <span>{NETWORKS[net].chain.name}</span>
          {page?.tip && <span>{records.length.toLocaleString()} {records.length === 1 ? 'record' : 'records'}</span>}
        </p>}
        {page?.tip && (
          <div className={`${styles.btnRow} ${styles.repoActions}`}>
            {records.length > 0 && (
              <button className={styles.primaryBtn} type="button" onClick={() => save(repo, { network: NETWORKS[net].chain.name, publisher, repo, records: records.map((r) => exportOf(r)) })}>
                Download all (JSON)
              </button>
            )}
            <CopyButton text={repoLink(publisher, repo, net)} label="Copy link" className={styles.ghostBtn} />
            {net === DEFAULT_NET && <AddToApp publisher={publisher} repo={repo} />}
          </div>
        )}
      </header>

      {!valid && <p className={styles.accountNotice}>This link is missing a valid publisher address.</p>}
      {valid && page === undefined && <p className={styles.accountNotice} role="status">Loading repository…</p>}
      {page?.error && <div className={styles.accountNotice} role="status">
        <p>Couldn’t load this repository.</p>
        <button className={styles.ghostBtnSm} type="button"
          onClick={() => { setPage(undefined); setAttempt((n) => n + 1); }}>Try again</button>
      </div>}
      {page && !page.error && !page.tip && <p className={styles.accountNotice}>This repository could not be found on {NETWORKS[net].chain.name}.</p>}
      {page?.tip && !records.length && <p className={styles.accountNotice}>No records have been published here yet.</p>}

      {records.length > 0 && (
        <section>
          <h2 className={styles.h2}>Records</h2>
          <div className={styles.tableWrap}>
            {records.slice(0, SHOWN).map((r) => <Listing key={r.id} repo={repo} r={r} />)}
          </div>
          {records.length > SHOWN && <p className={styles.controlNote}>Showing the first {SHOWN} of {records.length.toLocaleString()} records. Download the JSON file for the full set.</p>}
        </section>
      )}
    </main>
  );
}
