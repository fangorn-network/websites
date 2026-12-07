import { useState } from 'react';
import styles from './Home.module.css';

// The table the account page lists a repo's records in (src/MyData.jsx), and the links to a repo there.

// A sortable table whose rows open something. Columns: { key, label, render, sort?, num?, hideSm? }.
// ponytail: draws its first SHOWN rows (a repo can hold 50,000 records); sorting and the filter still reach every row.
const SHOWN = 200;

export function DataTable({ label, columns, rows, rowKey, onOpen, empty }) {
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

export const matching = (rows, q, text) => {
  const needle = q.trim().toLowerCase();
  return needle ? rows.filter((r) => text(r).toLowerCase().includes(needle)) : rows;
};

// #/account/data/<net>/<repo>: one of your repos, opened. Bare: your account, on `me`.
export const dataHref = (r) => (r ? `#/account/data/${r.net}/${encodeURIComponent(r.repo)}` : '#/account');
