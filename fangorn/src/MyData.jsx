import { useCallback, useEffect, useRef, useState } from 'react';
import { Modal } from './Modal';
import { formatBytes } from './format';
import { useMine, useAdd, usePreview, download, titleOf, isFile, canPreview } from './me';
import styles from './Home.module.css';

// Your stuff: search first, everything you've added below it as tiles. Drop files anywhere on the page (or pick them) to
// add them; they're private (src/me.js, worker/mine.js). No repos, apps or ids: just your things.

/** ponytail: the first SHOWN tiles; search reaches the rest. */
const SHOWN = 120;
/** After an upload, look again this often until the index has it (it runs about once a minute). */
const RECHECK_MS = 8000;
const RECHECK_FOR_MS = 3 * 60_000;

const kindOf = (r) => (isFile(r) ? (r.payload.mime || 'file').split('/').pop() : r.type);
const textOf = (r) => (typeof r.payload?.text === 'string' ? r.payload.text : null);

function Tile({ record, file, onOpen }) {
  const url = usePreview(record, file);
  const text = textOf(record);
  return (
    <li>
      <button type="button" className={styles.tile} onClick={() => onOpen(record)}>
        <span className={styles.tileFace}>
          {canPreview(record)
            ? (url ? <img src={url} alt="" /> : <span className={styles.skeleton} />)
            : text ? <span className={styles.tileText}>{text}</span> : <span className={styles.tileKind}>{kindOf(record)}</span>}
        </span>
        <span className={styles.tileName}>{titleOf(record)}</span>
      </button>
    </li>
  );
}

function PendingTile({ title }) {
  return (
    <li>
      <div className={`${styles.tile} ${styles.tilePending}`} role="status">
        <span className={styles.tileFace}><span className={styles.tileKind}>adding…</span></span>
        <span className={styles.tileName}>{title}</span>
      </div>
    </li>
  );
}

/** The fields worth showing someone: not the storage pointer, not what the title and preview already say. */
const detailsOf = (payload = {}) => Object.entries(payload).filter(([k, v]) => !['src', 'title', 'name', 'text', 'mime', 'size'].includes(k) && v != null && typeof v !== 'object');

function Panel({ record, file, onClose }) {
  const url = usePreview(record, file);
  const [state, setState] = useState({ busy: false, error: null });
  async function save() {
    setState({ busy: true, error: null });
    try { await download(record, file); setState({ busy: false, error: null }); }
    catch (e) { setState({ busy: false, error: e.message }); }
  }
  const text = record && textOf(record);
  return (
    <Modal open={Boolean(record)} onClose={onClose} title={record ? titleOf(record) : ''} side>
      {record && <>
        {canPreview(record) && (url ? <img className={styles.preview} src={url} alt={titleOf(record)} /> : <div className={`${styles.preview} ${styles.skeleton}`} />)}
        {text && <p className={styles.noteText}>{text}</p>}
        {isFile(record) && (
          <div className={styles.btnRow}>
            <button className={styles.primaryBtn} type="button" onClick={save} disabled={state.busy}>{state.busy ? 'Downloading…' : 'Download'}</button>
            <span className={styles.controlNote}>{[record.payload.mime, typeof record.payload.size === 'number' && formatBytes(record.payload.size)].filter(Boolean).join(' · ')}</span>
          </div>
        )}
        {state.error && <p className={styles.formError} role="alert">{state.error}</p>}
        {detailsOf(record.payload).length > 0 && (
          <dl className={styles.facts}>
            {detailsOf(record.payload).map(([k, v]) => <div key={k}><dt className={styles.fieldLabel}>{k}</dt><dd>{String(v)}</dd></div>)}
          </dl>
        )}
      </>}
    </Modal>
  );
}

/** Files dropped anywhere on the page: `onFiles(files)`. → whether something is being dragged over it. */
function useDropAnywhere(onFiles) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  useEffect(() => {
    const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
    const enter = (e) => { if (hasFiles(e)) { depth.current++; setOver(true); } };
    const leave = (e) => { if (hasFiles(e) && --depth.current <= 0) { depth.current = 0; setOver(false); } };
    const overFn = (e) => { if (hasFiles(e)) e.preventDefault(); };
    const drop = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setOver(false);
      if (e.dataTransfer.files.length) onFiles(e.dataTransfer.files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', overFn);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', overFn);
      window.removeEventListener('drop', drop);
    };
  }, [onFiles]);
  return over;
}

export function MyData() {
  const { records, error, search, file, refresh } = useMine();
  const [watching, setWatching] = useState(0); // until when to keep looking for new uploads
  const { add, adding, settle, error: addError } = useAdd(useCallback(() => setWatching(Date.now() + RECHECK_FOR_MS), []));
  const over = useDropAnywhere(add);
  const picker = useRef(null);
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null); // { q, hits } | { q, error }
  const [open, setOpen] = useState(null);

  // New uploads show once the index has them: look again until it does.
  useEffect(() => {
    if (!adding.length || Date.now() > watching) return undefined;
    const t = setTimeout(refresh, RECHECK_MS);
    return () => clearTimeout(t);
  }, [adding.length, watching, records, refresh]);
  useEffect(() => { if (records) settle(new Set(records.map((r) => r.id))); }, [records, settle]);

  async function go(event) {
    event.preventDefault();
    const text = q.trim();
    if (!text) { setFound(null); return; }
    setFound({ q: text, hits: null });
    try { setFound({ q: text, hits: await search(text) }); }
    catch (e) { setFound({ q: text, error: e.message }); }
  }
  const shown = found ? found.hits ?? [] : records ?? []; // while a search runs, nothing: not the old list
  const empty = records?.length === 0 && !adding.length;

  return (
    <section className={styles.stuff} aria-label="Your stuff">
      <form className={styles.hero} onSubmit={go} role="search">
        <input className={styles.heroInput} type="search" autoFocus placeholder={empty ? 'Add something, then search it by what it’s about' : 'Search your stuff… “receipt from May”'}
          aria-label="Search your stuff" value={q} disabled={empty}
          onChange={(e) => { setQ(e.target.value); if (!e.target.value) setFound(null); }} />
        <button className={styles.ghostBtnSm} type="button" onClick={() => picker.current?.click()}>Add files</button>
        <input ref={picker} type="file" multiple hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} aria-label="Add files" />
      </form>
      <p className={styles.heroNote}>Private: only you and the agents you connect can see it. Drop files anywhere to add them.</p>

      {addError && <p className={styles.formError} role="alert">{addError}</p>}
      {records === undefined && <p className={styles.pending} role="status">Opening your stuff…</p>}
      {records === null && (
        <div className={styles.accountNotice} role="status">
          <p>Couldn’t open your stuff. {error}</p>
          <button className={styles.ghostBtnSm} type="button" onClick={refresh}>Try again</button>
        </div>
      )}
      {empty && (
        <button type="button" className={styles.dropHint} onClick={() => picker.current?.click()}>
          Drop photos, PDFs or notes here, or ask your agent to save something for you.
        </button>
      )}
      {found?.hits === null && <p className={styles.pending} role="status">Searching…</p>}
      {found?.error && <p className={styles.formError} role="alert">{found.error}</p>}
      {found?.hits?.length === 0 && <p className={styles.controlNote}>Nothing like “{found.q}”.</p>}
      {found?.hits?.length > 0 && <p className={styles.controlNote}>Closest to “{found.q}” first · <button type="button" className={styles.linkBtn} onClick={() => { setQ(''); setFound(null); }}>show everything</button></p>}
      {(shown.length > 0 || (!found && adding.length > 0)) && (
        <ul className={styles.tiles} aria-label={found ? `Results for ${found.q}` : 'Your stuff'}>
          {!found && adding.map((a) => <PendingTile key={a.id} title={a.title} />)}
          {shown.slice(0, SHOWN).map((r) => <Tile key={r.id} record={r} file={file} onOpen={setOpen} />)}
        </ul>
      )}
      {!found && records?.length > SHOWN && <p className={styles.controlNote}>Showing {SHOWN} of {records.length.toLocaleString()}. Search to find the rest.</p>}
      {over && <div className={styles.dropCover} aria-hidden="true"><span>Drop to add to your stuff</span></div>}
      <Panel record={open} file={file} onClose={() => setOpen(null)} />
    </section>
  );
}
