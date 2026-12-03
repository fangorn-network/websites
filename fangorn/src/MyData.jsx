import { useState } from 'react';
import { Modal } from './Modal';
import { Fields } from './RepoPage';
import { formatBytes } from './format';
import { useMine, usePreview, download, titleOf, isFile, canPreview } from './me';
import styles from './Home.module.css';

// Your data: your private `me` repo, opened (src/me.js). Search it by meaning, preview images, download files. Adding goes
// through AddData.jsx (onAdd). Agents read the same repo with my_search / my_get on fangorn.network/mcp.

/** ponytail: the first SHOWN records; search reaches the rest. */
const SHOWN = 100;

const kindOf = (r) => (isFile(r) ? r.payload.mime || 'file' : r.type);

function Thumb({ record, file }) {
  const url = usePreview(record, file);
  if (!canPreview(record)) return <span className={styles.thumb} aria-hidden="true">{(kindOf(record).split('/').pop() || '·').slice(0, 4)}</span>;
  return url ? <img className={styles.thumb} src={url} alt="" /> : <span className={`${styles.thumb} ${styles.skeleton}`} aria-hidden="true" />;
}

function Item({ record, file, onOpen }) {
  return (
    <li>
      <button type="button" className={styles.mineItem} onClick={() => onOpen(record)}>
        <Thumb record={record} file={file} />
        <span className={styles.cellName}>{titleOf(record)}</span>
        <span className={styles.cellSub}>{kindOf(record)}{typeof record.payload?.size === 'number' ? ` · ${formatBytes(record.payload.size)}` : ''}</span>
      </button>
    </li>
  );
}

function RecordPanel({ record, file, onClose }) {
  const url = usePreview(record, file);
  const [state, setState] = useState({ busy: false, error: null });
  async function save() {
    setState({ busy: true, error: null });
    try { await download(record, file); setState({ busy: false, error: null }); }
    catch (e) { setState({ busy: false, error: e.message }); }
  }
  // src is the sealed copy in storage: of no use to anyone but this app, so it isn't shown.
  const { src: _src, ...fields } = record?.payload ?? {};
  return (
    <Modal open={Boolean(record)} onClose={onClose} title={record ? titleOf(record) : ''} side>
      {record && <>
        {canPreview(record) && (url ? <img className={styles.preview} src={url} alt={titleOf(record)} /> : <div className={`${styles.preview} ${styles.skeleton}`} />)}
        {isFile(record) && (
          <div className={styles.btnRow}>
            <button className={styles.primaryBtn} type="button" onClick={save} disabled={state.busy}>{state.busy ? 'Downloading…' : 'Download'}</button>
          </div>
        )}
        {state.error && <p className={styles.formError} role="alert">{state.error}</p>}
        <div className={styles.drawerHead}>Details</div>
        <Fields fields={fields} />
        <p className={`${styles.controlNote} ${styles.drawerFoot}`}>
          Agents get it with <code>my_get</code>, id <span className={styles.fieldValueMono}>{record.id}</span>.
        </p>
      </>}
    </Modal>
  );
}

export function MyData({ onAdd, mine }) {
  const { records, error, search, file, refresh } = mine;
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null); // { q, hits } | { q, error } while searching or searched
  const [open, setOpen] = useState(null);

  async function go(event) {
    event.preventDefault();
    const text = q.trim();
    if (!text) { setFound(null); return; }
    setFound({ q: text, hits: null });
    try { setFound({ q: text, hits: await search(text) }); }
    catch (e) { setFound({ q: text, error: e.message }); }
  }
  const clear = () => { setQ(''); setFound(null); };
  const shown = found?.hits ?? records ?? [];

  return (
    <section className={styles.section} id="your-data" aria-label="Your data">
      <div className={styles.toolbar}>
        <h2 className={styles.h2}>Your data</h2>
        <button className={styles.primaryBtn} type="button" onClick={onAdd}>Add</button>
      </div>
      <p className={styles.controlNote}>Private: only you, and agents you connect below, can read it.</p>
      {records?.length > 0 && (
        <form className={styles.mineSearch} onSubmit={go} role="search">
          <input className={styles.input} type="search" placeholder="Search by meaning: “receipt from May”" aria-label="Search your data"
            value={q} onChange={(e) => { setQ(e.target.value); if (!e.target.value) setFound(null); }} />
          <button className={styles.ghostBtnSm} type="submit">Search</button>
          {found && <button className={styles.ghostBtnSm} type="button" onClick={clear}>Clear</button>}
        </form>
      )}
      {records === undefined && <p className={styles.pending} role="status">Opening your data…</p>}
      {records === null && (
        <div className={styles.accountNotice} role="status">
          <p>Couldn’t open your data. {error}</p>
          <button className={styles.ghostBtnSm} type="button" onClick={refresh}>Try again</button>
        </div>
      )}
      {records?.length === 0 && (
        <div className={styles.emptyState}>
          <h3 className={styles.cardTitle}>Nothing here yet</h3>
          <p>Add a file, or ask a connected agent to save something. It’s searchable about a minute later.</p>
        </div>
      )}
      {found?.hits === null && <p className={styles.pending} role="status">Searching…</p>}
      {found?.error && <p className={styles.formError} role="alert">{found.error}</p>}
      {found?.hits?.length === 0 && <p className={styles.controlNote}>Nothing like “{found.q}”.</p>}
      {shown.length > 0 && (!found || found.hits) && (
        <ul className={styles.mineList} aria-label={found ? `Results for ${found.q}` : 'Your records'}>
          {shown.slice(0, SHOWN).map((r) => <Item key={r.id} record={r} file={file} onOpen={setOpen} />)}
        </ul>
      )}
      {!found && records?.length > SHOWN && <p className={styles.controlNote}>Showing {SHOWN} of {records.length.toLocaleString()}. Search to find the rest.</p>}
      <RecordPanel record={open} file={file} onClose={() => setOpen(null)} />
    </section>
  );
}

export { useMine };
