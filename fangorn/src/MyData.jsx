import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from './Modal';
import { CopyButton } from './CopyButton';
import { Fields } from './RepoPage';
import { DataTable } from './PublicRepos';
import { formatBytes, matching } from './format';
import { useAuth } from './authContext';
import { DEFAULT_NET, NETWORKS } from './fangorn';
import { useApi, localHeaders, REPO_NAME } from './appsApi';
import { readRepoPage, readFiles, relayPublish, repoHref, repoLink, limitMessage, dataHref } from './account';
import { useMine, usePreview, recordsOf, save, titleOf, isFile, canPreview } from './me';
import { zip, safeName, distinct } from './zip';
import styles from './Home.module.css';

// Your data, as a file explorer you drill into: your repos as a list of folders, then the open one's records, full width.
//   private repos   `me` and the ones you make here: sealed in your personal app, read through it (src/me.js)
//   public repos    everything else you publish: read from the chain and IPFS, as anyone sees them (src/account.js)
// Make a repo, add files to the open one (drop them anywhere), open a record, download it or the whole repo (a zip),
// delete records, empty a repo. The search on top is by meaning, over your private data.
// The open repo is in the address: #/account (the list of repos), #/account/data/<net>/<repo>.

const PERSONAL = 'me';
/** After a change, look again this often until the index has it (it runs about once a minute). */
const RECHECK_MS = 8000;
const RECHECK_FOR_MS = 3 * 60_000;

const isUrl = (v) => typeof v === 'string' && /^https?:\/\//.test(v);
const kindOf = (mime, type) => (typeof mime === 'string' && mime ? mime.split('/').pop() : type ?? 'record');
const isImage = (mime) => typeof mime === 'string' && /^image\/(png|jpeg|gif|webp|avif)$/.test(mime);

/** A private record (worker/mine.js's Row) as the explorer lists it. */
const privateItem = (r) => ({ id: r.id, repo: r.repo ?? PERSONAL, title: titleOf(r), kind: kindOf(isFile(r) && (r.payload.mime || 'file'), r.type), size: r.payload?.size, file: isFile(r), type: r.type, payload: r.payload ?? {}, raw: r });
/** A public record (src/account.js toListing). Its file is at `fields.file` (a link) or `fields.src` (a CID at the gateway). */
function publicItem(l, repo, net) {
  const f = l.fields, url = isUrl(f.file) ? f.file : typeof f.src === 'string' && f.src ? `${NETWORKS[net].ipfsGateway}/ipfs/${f.src}` : null;
  return { id: l.id, repo, title: l.title, kind: kindOf(f.mime, l.type), size: f.size, file: Boolean(url), url, type: l.type, payload: f };
}

/** One of your public repos' records, read from the chain: { records (undefined loading, null failed), refresh }. */
function usePublicRecords(address, repo) {
  const [state, setState] = useState({ key: null, records: undefined });
  const [tick, setTick] = useState(0);
  const name = repo?.repo, net = repo?.net, key = name ? `${net}/${name}@${repo.head ?? ''}#${tick}` : null;
  useEffect(() => {
    if (!name) return undefined;
    let cancelled = false;
    readRepoPage(address, name, net).then(
      (p) => { if (!cancelled) setState({ key, records: p.records.map((l) => publicItem(l, name, net)) }); },
      (err) => { console.warn(`Reading ${name} failed:`, err); if (!cancelled) setState({ key, records: null }); },
    );
    return () => { cancelled = true; };
  }, [address, name, net, key]);
  return { records: state.key === key ? state.records : undefined, refresh: useCallback(() => setTick((n) => n + 1), []) };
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

/** The fields worth showing someone: not the storage pointer, not what the title and preview already say. */
const detailsOf = (payload = {}) => Object.entries(payload).filter(([k, v]) => !['src', 'title', 'name', 'text', 'mime', 'size', 'file'].includes(k) && v != null && typeof v !== 'object');

/** A record, opened: its preview, its download, its fields, and deleting it. `bytes(item)` → its file as a Blob. */
function Panel({ item, folder, address, file, bytes, onClose, onDelete }) {
  const preview = usePreview(item?.raw, file); // private images come through the session, as Blobs
  const [state, setState] = useState({ busy: null, error: null, asking: false });
  const [openId, setOpenId] = useState(item?.id);
  if (item?.id !== openId) { setOpenId(item?.id); setState({ busy: null, error: null, asking: false }); } // another record: start over
  async function run(what, fn) {
    setState({ busy: what, error: null, asking: false });
    try { await fn(); setState({ busy: null, error: null, asking: false }); }
    catch (e) { setState({ busy: null, error: e.message, asking: false }); }
  }
  const text = item && typeof item.payload.text === 'string' ? item.payload.text : null;
  const shown = item && (folder.private ? (canPreview(item.raw) ? preview : null) : isImage(item.payload.mime) ? item.url : null);
  return (
    <Modal open={Boolean(item)} onClose={onClose} title={item?.title ?? ''} side>
      {item && <>
        {(shown || (folder.private && canPreview(item.raw))) && (shown ? <img className={styles.preview} src={shown} alt={item.title} /> : <div className={`${styles.preview} ${styles.skeleton}`} />)}
        {text && <p className={styles.noteText}>{text}</p>}
        {item.file && (
          <div className={styles.btnRow}>
            <button className={styles.primaryBtn} type="button" disabled={Boolean(state.busy)} onClick={() => run('download', async () => save(await bytes(item), item.title))}>
              {state.busy === 'download' ? 'Downloading…' : 'Download'}
            </button>
            <span className={styles.controlNote}>{[item.payload.mime, typeof item.size === 'number' && formatBytes(item.size)].filter(Boolean).join(' · ')}</span>
          </div>
        )}
        {folder.private
          ? detailsOf(item.payload).length > 0 && (
            <dl className={styles.facts}>
              {detailsOf(item.payload).map(([k, v]) => <div key={k}><dt className={styles.fieldLabel}>{k}</dt><dd>{String(v)}</dd></div>)}
            </dl>
          )
          : <Fields fields={item.payload} />}
        {state.error && <p className={styles.formError} role="alert">{state.error}</p>}
        <div className={`${styles.btnRow} ${styles.drawerFoot}`}>
          {!state.asking
            ? <button className={styles.ghostBtnSm} type="button" disabled={Boolean(state.busy)} onClick={() => setState((s) => ({ ...s, asking: true }))}>{state.busy === 'delete' ? 'Deleting…' : 'Delete'}</button>
            : <>
              <span className={styles.controlNote}>Delete {item.title}?{folder.private ? '' : ' Copies someone already has stay with them.'}</span>
              <button className={styles.dangerBtnSm} type="button" onClick={() => run('delete', async () => { await onDelete(item); onClose(); })}>Delete</button>
              <button className={styles.ghostBtnSm} type="button" onClick={() => setState((s) => ({ ...s, asking: false }))}>Cancel</button>
            </>}
          {!folder.private && <a className={styles.resLink} href={repoHref(address, folder.name, folder.net)}>Its public page</a>}
        </div>
      </>}
    </Modal>
  );
}

/** New repo: a name, and who sees it. Private goes in your personal app; public gets a view of its own to serve it. */
function NewRepo({ me, taken, wallet, onClose, onMade }) {
  const api = useApi();
  const [name, setName] = useState('');
  const [isPrivate, setPrivate] = useState(true);
  const [state, setState] = useState({ busy: false, error: null });
  const tier = me?.tier, privateUsed = Math.max(0, (me?.repos?.length ?? 1) - 1);
  async function make(e) {
    e.preventDefault();
    const repo = name.trim().toLowerCase();
    if (repo === PERSONAL || taken.has(repo)) { setState({ busy: false, error: 'You already have a repo with that name.' }); return; }
    if (!REPO_NAME.test(repo)) { setState({ busy: false, error: '2 to 63 characters: lowercase letters, numbers, dots, dashes, underscores.' }); return; }
    if (!isPrivate && !/^[a-z0-9-]+$/.test(repo)) { setState({ busy: false, error: 'A public repo’s name is also its link: lowercase letters, numbers and dashes.' }); return; }
    setState({ busy: true, error: null });
    try {
      if (isPrivate) await api('POST', '/api/me/repos', { name: repo });
      // A public repo is served by a view named after it, which follows it and relays what's published into it.
      else await api('POST', '/api/apps', { name: repo, title: repo, network: DEFAULT_NET, follow: [`${wallet.toLowerCase()}/${repo}`] });
      onMade(repo, isPrivate);
    } catch (err) { setState({ busy: false, error: err.message }); }
  }
  return (
    <Modal open onClose={onClose} title="New repo">
      <form onSubmit={make}>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Name</span>
          <input className={styles.input} value={name} autoFocus maxLength={63} placeholder="recipes" onChange={(e) => { setName(e.target.value); setState({ busy: false, error: null }); }} />
        </label>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>Who sees it</span>
          <label className={styles.checkRow}>
            <input type="radio" name="visibility" checked={isPrivate} onChange={() => setPrivate(true)} />
            <span>Private<span className={styles.controlNote}> · only you and your agents{tier ? ` · ${privateUsed} of ${tier.privateRepos} used` : ''}</span></span>
          </label>
          <label className={styles.checkRow}>
            <input type="radio" name="visibility" checked={!isPrivate} onChange={() => setPrivate(false)} />
            <span>Public<span className={styles.controlNote}> · anyone can read it; it gets a view to serve it{tier ? ` · ${tier.views} of ${tier.most} views used` : ''}</span></span>
          </label>
        </div>
        {state.error && <p className={styles.formError} role="alert">{state.error}</p>}
        <div className={styles.btnRow}>
          <button className={styles.primaryBtn} type="submit" disabled={state.busy || !name.trim()}>{state.busy ? 'Making…' : 'Make repo'}</button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * `me`: GET /api/me (its `repos`: your private repos; its `tier`). `publisher`: usePublisher's { repos, error, refresh }.
 * `selected`: the repo named in the address, or null for the list of repos. `onChanged()`: something about the account changed.
 */
export function MyData({ wallet, me, publisher, selected, onChanged }) {
  const api = useApi();
  const { getAccessToken } = useAuth();
  const mine = useMine();
  const picker = useRef(null);
  const [made, setMade] = useState([]); // repos made here, until the account (private) or the chain (public) lists them: [{ name, private }]
  const [gone, setGone] = useState(() => new Set()); // deleted here, until the index drops them: `<repo>/<id>`
  const [adding, setAdding] = useState([]); // on their way: [{ id, title, repo }]
  const [watching, setWatching] = useState(0); // until when to keep looking for a change to land
  const [notice, setNotice] = useState(null); // an error from adding, deleting or downloading
  const [busy, setBusy] = useState(null); // 'zip' | 'empty' | 'remove', with `step` text while it runs
  const [asking, setAsking] = useState(null); // 'empty' | 'remove': waiting for a yes
  const [newRepo, setNewRepo] = useState(false);
  const [open, setOpen] = useState(null);
  const [filter, setFilter] = useState('');
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null); // { q, hits } | { q, error }

  // The folders: private ones first (`me` on top), then what the chain lists that isn't one of them.
  const chain = publisher.repos;
  const listed_ = me?.repos;
  const privateNames = useMemo(() => [...new Set([...(listed_?.length ? listed_ : [PERSONAL]), ...made.filter((m) => m.private).map((m) => m.name)])], [listed_, made]);
  const folders = useMemo(() => {
    const listed = chain ?? [];
    const onChain = (name) => listed.find((r) => r.repo === name);
    return [
      ...privateNames.map((name) => ({ name, private: true, net: DEFAULT_NET, chain: onChain(name) })),
      ...listed.filter((r) => !privateNames.includes(r.repo)).map((r) => ({ name: r.repo, private: false, net: r.net, chain: r })),
      ...made.filter((m) => !m.private && !onChain(m.name)).map((m) => ({ name: m.name, private: false, net: DEFAULT_NET, chain: null })),
    ];
  }, [privateNames, chain, made]);
  const name = selected, folder = name == null ? null : folders.find((f) => f.name === name);
  const target = folder ?? (name == null ? folders[0] : null); // where dropped files go: the open repo, or `me` from the list

  const pub = usePublicRecords(wallet, folder && !folder.private && folder.chain ? folder.chain : null);
  const privateRows = useMemo(() => mine.records?.map(privateItem), [mine.records]);
  const rows = !folder ? undefined
    : folder.private ? privateRows?.filter((r) => r.repo === name)
    : folder.chain ? pub.records : [];
  const visible = rows?.filter((r) => !gone.has(`${r.repo}/${r.id}`));
  const pending = adding.filter((a) => a.repo === name);
  const countOf = (f) => (f.private && privateRows ? privateRows.filter((r) => r.repo === f.name && !gone.has(`${r.repo}/${r.id}`)).length + adding.filter((a) => a.repo === f.name).length : null);
  const shortDate = (at) => (at ? new Date(at * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—');

  // A change lands once the index has it: look again until it does.
  const settling = adding.length > 0 || gone.size > 0;
  useEffect(() => {
    if (!settling || Date.now() > watching) return undefined;
    const t = setTimeout(mine.refresh, RECHECK_MS);
    return () => clearTimeout(t);
  }, [settling, watching, mine.records, mine.refresh]);
  // The index answered: what it now has is no longer on its way, and what it dropped is no longer gone.
  const [indexed, setIndexed] = useState(null);
  if (mine.records && mine.records !== indexed) {
    setIndexed(mine.records);
    const have = new Set(mine.records.map((r) => `${r.repo ?? PERSONAL}/${r.id}`));
    setAdding((a) => (a.some((x) => have.has(`${x.repo}/${x.id}`)) ? a.filter((x) => !have.has(`${x.repo}/${x.id}`)) : a));
    setGone((g) => { const keep = [...g].filter((k) => have.has(k)); return keep.length === g.size ? g : new Set(keep); });
  }
  const [at, setAt] = useState(name);
  if (name !== at) { setAt(name); setFilter(''); setAsking(null); setNotice(null); } // another repo: start over

  const watch = () => setWatching(Date.now() + RECHECK_FOR_MS);
  /** A change to a repo that isn't an upload: a publish that deletes (worker/gateway.js). */
  const change = useCallback(async (body) => {
    const out = await api('POST', '/api/publish', body);
    if (out?.paymentRequired) throw new Error(limitMessage((await out.res.json().catch(() => ({}))).over));
    return out;
  }, [api]);
  const friendly = (e) => (/none of your apps publishes/.test(e.message) ? 'No view of yours serves this repo, so it can’t be changed from here. Make a view that follows it (Views), or publish with the CLI.' : e.message);

  const add = useCallback(async (files) => {
    const folder = target;
    if (!folder) return;
    setNotice(null);
    let records;
    try { records = folder.private ? recordsOf(files) : (await readFiles([...files])).records; } catch (e) { setNotice(e.message); return; }
    if (!records.length) return;
    // A private repo's uploads show as rows of their own until the index has them; a public one's, as one.
    const batch = folder.private ? records.map((r) => ({ id: r.id, title: r.payload.title, repo: folder.name }))
      : [{ id: `batch-${Date.now()}`, title: records.length === 1 ? (records[0].payload?.title ?? records[0].id) : `${records.length.toLocaleString()} records`, repo: folder.name }];
    setAdding((a) => [...a, ...batch]);
    const done = () => setAdding((a) => a.filter((x) => !batch.some((b) => b.id === x.id)));
    try {
      await relayPublish(getAccessToken, { repo: folder.name, records }, () => {}, localHeaders(wallet));
      if (folder.private) watch();
      else { done(); publisher.refresh(); pub.refresh(); }
      onChanged?.();
    } catch (e) { done(); setNotice(friendly(e)); }
  }, [target, getAccessToken, wallet, publisher, pub, onChanged]);
  const over = useDropAnywhere(add);

  /** An item's file, as a Blob. */
  const bytes = useCallback(async (item) => {
    if (item.raw) return mine.file(item.id, false, item.repo); // a private record: through the session
    const res = await fetch(item.url);
    if (!res.ok) throw new Error(`Couldn’t download ${item.title}. Try again.`);
    return res.blob();
  }, [mine]);

  async function remove(item) {
    try { await change({ repo: item.repo, deletes: [item.id] }); } catch (e) { throw new Error(friendly(e)); }
    setGone((g) => new Set(g).add(`${item.repo}/${item.id}`));
    if (item.raw) watch(); else { publisher.refresh(); pub.refresh(); }
  }

  /** The whole repo as a zip: records.json (every record) and files/ (every file). */
  async function downloadAll() {
    setNotice(null);
    try {
      const files = visible.filter((r) => r.file), names = distinct(files.map((r) => safeName(r.title)));
      const out = [{ name: 'records.json', bytes: new TextEncoder().encode(JSON.stringify(visible.map((r) => ({ id: r.id, type: r.type, payload: r.payload })), null, 2)) }];
      for (const [i, r] of files.entries()) {
        setBusy({ what: 'zip', step: `Downloading ${i + 1} of ${files.length}…` });
        out.push({ name: `files/${names[i]}`, bytes: new Uint8Array(await (await bytes(r)).arrayBuffer()) });
      }
      save(zip(out), `${safeName(name)}.zip`);
    } catch (e) { setNotice(e.message); }
    setBusy(null);
  }

  /** Empties the open repo; `forget`: a private one also leaves your private repos. */
  async function empty(forget) {
    setAsking(null); setNotice(null);
    setBusy({ what: forget ? 'remove' : 'empty', step: forget ? 'Removing…' : 'Emptying…' });
    try {
      if (visible?.length) await change({ repo: name, replace: true });
      setGone((g) => new Set([...g, ...(visible ?? []).map((r) => `${r.repo}/${r.id}`)]));
      if (forget) { await api('DELETE', `/api/me/repos/${encodeURIComponent(name)}`); location.assign(dataHref()); }
      if (folder.private) watch(); else { publisher.refresh(); pub.refresh(); }
      onChanged?.();
    } catch (e) { setNotice(friendly(e)); }
    setBusy(null);
  }

  async function go(event) {
    event.preventDefault();
    const text = q.trim();
    if (!text) { setFound(null); return; }
    setFound({ q: text, hits: null });
    try { setFound({ q: text, hits: (await mine.search(text)).map(privateItem) }); }
    catch (e) { setFound({ q: text, error: e.message }); }
  }

  const columns = [
    { key: 'title', label: 'Name', sort: (r) => r.title.toLowerCase(), render: (r) => <span className={styles.cellName}>{r.title}</span> },
    ...(found ? [{ key: 'repo', label: 'Repo', hideSm: true, sort: (r) => r.repo, render: (r) => <span className={styles.cellSub}>{r.repo}</span> }] : []),
    { key: 'kind', label: 'Type', hideSm: true, sort: (r) => r.kind, render: (r) => <span className={styles.cellSub}>{r.kind}</span> },
    { key: 'size', label: 'Size', num: true, hideSm: true, sort: (r) => (typeof r.size === 'number' ? r.size : -1), render: (r) => (typeof r.size === 'number' ? formatBytes(r.size) : '—') },
  ];
  const openItem = open && (found ? found.hits : visible)?.find((r) => r.id === open.id && r.repo === open.repo);
  const openFolder = openItem && (folders.find((f) => f.name === openItem.repo) ?? folder);
  const working = Boolean(busy);

  return (
    <section className={styles.stuff} aria-label="Your data">
      <form className={styles.hero} onSubmit={go} role="search">
        <input className={styles.heroInput} type="search" placeholder="Search your private data… “receipt from May”" aria-label="Search your private data"
          value={q} onChange={(e) => { setQ(e.target.value); if (!e.target.value) setFound(null); }} />
      </form>

      <div className={styles.files}>
          {found ? <>
            <div className={styles.toolbar}>
              <h2 className={styles.h2}>“{found.q}”</h2>
              <button type="button" className={styles.linkBtn} onClick={() => { setQ(''); setFound(null); }}>Back to {name ?? 'your data'}</button>
            </div>
            {found.hits === null && <p className={styles.pending} role="status">Searching…</p>}
            {found.error && <p className={styles.formError} role="alert">{found.error}</p>}
            {found.hits && <DataTable label={`Results for ${found.q}`} columns={columns} rows={found.hits} rowKey={(r) => `${r.repo}/${r.id}`} onOpen={setOpen} empty={`Nothing like “${found.q}” in your private data.`} />}
          </> : name == null ? <>
            <div className={styles.toolbar}>
              <h2 className={styles.h2}>Your data</h2>
              <button className={styles.primaryBtn} type="button" onClick={() => setNewRepo(true)}>New repo</button>
            </div>
            <p className={styles.heroNote}>Each repo holds one kind of thing. Open one to see, add to or download what’s in it.</p>
            {notice && <p className={styles.formError} role="alert">{notice}</p>}
            <DataTable label="Your repos" rowKey={(f) => f.name} rows={folders} onOpen={(f) => { location.hash = dataHref({ net: f.net, repo: f.name }); }}
              columns={[
                { key: 'name', label: 'Repo', sort: (f) => f.name, render: (f) => <span className={styles.cellName}>{f.name}</span> },
                { key: 'kind', label: 'Who sees it', sort: (f) => Number(f.private), render: (f) => <span className={styles.cellSub}>{f.private ? 'Private' : 'Public'}</span> },
                { key: 'count', label: 'Records', num: true, hideSm: true, render: (f) => countOf(f)?.toLocaleString() ?? '—' },
                { key: 'updated', label: 'Updated', num: true, hideSm: true, sort: (f) => f.chain?.updated ?? 0, render: (f) => shortDate(f.chain?.updated) },
              ]} />
            {!chain && !publisher.error && <p className={styles.controlNote} role="status">Loading your public repos…</p>}
            {publisher.error && <p className={styles.controlNote} role="alert">Couldn’t load your public repos. <button type="button" className={styles.linkBtn} onClick={publisher.refresh}>Try again</button></p>}
          </> : !folder ? (
            <p className={styles.accountNotice} role="status">{chain || publisher.error ? <>This repository isn’t in your account. <a className={styles.resLink} href={dataHref()}>Your data</a></> : 'Loading…'}</p>
          ) : <>
            <div className={styles.toolbar}>
              <div className={styles.repoTitle}>
                <h2 className={styles.h2}><a className={styles.crumb} href={dataHref()}>Your data</a><span aria-hidden="true"> / </span>{name}</h2>
                <span className={styles.badge}>{folder.private ? 'Private' : 'Public'}</span>
              </div>
              <span className={styles.fileActions}>
                {rows?.length > 8 && <input className={`${styles.input} ${styles.filter}`} type="search" placeholder="Filter" aria-label={`Filter ${name}`} value={filter} onChange={(e) => setFilter(e.target.value)} />}
                <button className={styles.primaryBtn} type="button" disabled={working} onClick={() => picker.current?.click()}>Add files</button>
                <input ref={picker} type="file" multiple hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} aria-label="Add files" />
              </span>
            </div>
            <p className={styles.heroNote}>
              {folder.private ? 'Only you and the agents you connect can see it.' : <>Anyone can read it. <a className={styles.resLink} href={repoHref(wallet, name, folder.net)}>Public page</a></>}
              {' '}Drop files anywhere to add them.
            </p>
            {notice && <p className={styles.formError} role="alert">{notice}</p>}
            {rows === undefined && <p className={styles.pending} role="status">Opening {name}…</p>}
            {rows === null && (
              <div className={styles.accountNotice} role="alert">
                <p>Couldn’t open {name}. {folder.private ? mine.error : ''}</p>
                <button className={styles.ghostBtnSm} type="button" onClick={folder.private ? mine.refresh : pub.refresh}>Try again</button>
              </div>
            )}
            {pending.length > 0 && (
              <ul className={styles.pendingFiles} aria-label="Being added">
                {pending.map((a) => <li key={a.id} role="status"><span className={styles.cellName}>{a.title}</span><span className={styles.cellSub}>adding…</span></li>)}
              </ul>
            )}
            {visible && (visible.length > 0 || !pending.length) && (
              <DataTable label={`Records in ${name}`} columns={columns} rows={matching(visible, filter, (r) => `${r.title} ${r.kind} ${r.id}`)} rowKey={(r) => r.id} onOpen={setOpen}
                empty={visible.length ? 'Nothing matches.' : 'Nothing here yet. Drop files here, or ask your agent to save something.'} />
            )}
            {visible && (
              <div className={`${styles.btnRow} ${styles.folderFoot}`}>
                {busy ? <span className={styles.controlNote} role="status">{busy.step}</span> : asking ? <>
                  <span className={styles.controlNote}>
                    {asking === 'remove' ? `Remove ${name}? Every record in it is deleted.` : `Empty ${name}? Every record in it is deleted.`}
                    {folder.private ? '' : ' Copies someone already has stay with them.'}
                  </span>
                  <button className={styles.dangerBtnSm} type="button" onClick={() => empty(asking === 'remove')}>{asking === 'remove' ? 'Remove' : 'Empty'}</button>
                  <button className={styles.ghostBtnSm} type="button" onClick={() => setAsking(null)}>Cancel</button>
                </> : <>
                  {visible.length > 0 && <button className={styles.ghostBtnSm} type="button" onClick={downloadAll}>Download all</button>}
                  {!folder.private && <CopyButton text={repoLink(wallet, name, folder.net)} label="Copy link" className={styles.ghostBtnSm} />}
                  {visible.length > 0 && <button className={styles.ghostBtnSm} type="button" onClick={() => setAsking('empty')}>Empty</button>}
                  {folder.private && name !== PERSONAL && <button className={styles.ghostBtnSm} type="button" onClick={() => setAsking('remove')}>Remove repo</button>}
                </>}
              </div>
            )}
          </>}
      </div>

      {over && target && !found && <div className={styles.dropCover} aria-hidden="true"><span>Drop to add to {target.name}</span></div>}
      <Panel item={openItem} folder={openFolder} address={wallet} file={mine.file} bytes={bytes} onClose={() => setOpen(null)} onDelete={remove} />
      {newRepo && (
        <NewRepo me={me} wallet={wallet} taken={new Set(folders.map((f) => f.name))} onClose={() => setNewRepo(false)}
          onMade={(repo, isPrivate) => {
            setNewRepo(false);
            setMade((m) => [...m, { name: repo, private: isPrivate }]);
            if (!isPrivate) publisher.refresh();
            onChanged?.();
            location.hash = dataHref({ net: DEFAULT_NET, repo });
          }} />
      )}
    </section>
  );
}
