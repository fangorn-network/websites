import { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { CopyButton } from './CopyButton';
import { Fields } from './RepoPage';
import { formatBytes } from './format';
import { repoLink, repoHref, readRepoPage } from './account';
import styles from './Home.module.css';

// Your public repos (everything but `me`): read straight from the chain and IPFS, as anyone would see them.

const shortDate = (at) => (at ? new Date(at * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—');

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
export const dataHref = (r) => (r ? `#/account/data/${r.net}/${encodeURIComponent(r.repo)}` : '#/account');

function ListedBadge({ repo }) {
  if (repo.listing === undefined) return null;
  return (
    <span className={repo.listing ? styles.badge : styles.badgeWarn} title={repo.listing ? undefined : 'New data is listed within a minute or two.'}>
      {repo.listing ? 'Listed' : 'Not listed yet'}
    </span>
  );
}

export function RepoTable({ repos }) {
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
export function RepoView({ repo, address, onAdd }) {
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

