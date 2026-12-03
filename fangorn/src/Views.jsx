import { useState } from 'react';
import { CopyButton } from './CopyButton';
import { useAuth } from './authContext';
import { usePublisher } from './account';
import { useApi, useApps, appTitle, followSummary, NewAppDialog } from './Apps';
import styles from './Home.module.css';

// Views: what you own over your data (in the pool, /api/apps; called apps there). Each follows repos, indexes their
// records and serves a search and an MCP server. Your private view (the personal app, `<you>/me`, sealed, made at sign-in)
// is always first and can't be removed. Others, made here or by an agent (create_app), are private (sealed, read with your
// tokens: worker/index.js /api/grant) or public (a link, and a listing in the registry). Paid views are shelved.

const PERSONAL_REPO = 'me';

function NewView({ wallet, create, onClose }) {
  const { repos, error } = usePublisher(wallet);
  if (!repos && !error) return null; // the dialog starts from what you have: wait for the list
  return <NewAppDialog open onClose={onClose} wallet={wallet} repos={(repos ?? []).filter((r) => r.repo !== PERSONAL_REPO)} create={create} />;
}

function Endpoint({ label, url }) {
  return (
    <div className={styles.inlineValue}>
      <span className={styles.fieldValueMono}>{label} {url.replace(/^https?:\/\//, '')}</span>
      <CopyButton text={url} label="Copy" className={styles.ghostBtnSm} />
    </div>
  );
}

export function Views() {
  const { user } = useAuth();
  const wallet = user?.wallet?.address;
  const api = useApi();
  const { apps, error, create, refresh } = useApps({ withPersonal: true });
  const [making, setMaking] = useState(false);
  const [busy, setBusy] = useState({ name: null, what: null, error: null }); // what: 'confirm' | 'remove' | 'pause' | 'resume'
  const sorted = apps && [...apps].sort((a, b) => Number(b.personal) - Number(a.personal));

  async function act(name, what) {
    setBusy({ name, what, error: null });
    try {
      if (what === 'remove') await api('DELETE', `/api/apps/${name}`);
      else await api('PATCH', `/api/apps/${name}`, { paused: what === 'pause' });
      setBusy({ name: null, what: null, error: null });
      refresh();
    } catch (e) { setBusy({ name, what: null, error: e.message }); }
  }
  const working = busy.what && busy.what !== 'confirm';

  return (
    <section className={styles.section} aria-label="Views">
      <div className={styles.toolbar}>
        <h2 className={styles.h2}>Views</h2>
        <button className={styles.ghostBtnSm} type="button" onClick={() => setMaking(true)}>New view</button>
      </div>
      <p className={styles.controlNote}>A view follows repos, indexes their records, and answers search and MCP. An agent with an “Everything” token can make and change them too.</p>
      {error && <p className={styles.formError} role="alert">{error}</p>}
      {!apps && !error && <p className={styles.pending} role="status">Loading…</p>}
      {sorted?.map((a) => (
        <div key={a.name} className={styles.appItem}>
          <div className={styles.appRow}>
            <span className={styles.cellName}>{a.personal ? 'Your data' : appTitle(a)}</span>
            <span className={styles.controlNote}>
              {a.personal ? 'private · default' : a.private ? 'private' : 'public'}
              {' · '}{a.personal ? 'everything you add here or through an agent' : followSummary(a.config?.follow, wallet)}
              {a.config?.paused ? ' · paused' : ''}
            </span>
            {!a.personal && busy.name !== a.name && <>
              <button className={styles.ghostBtnSm} type="button" disabled={working} onClick={() => act(a.name, a.config?.paused ? 'resume' : 'pause')}>{a.config?.paused ? 'Resume' : 'Pause'}</button>
              <button className={styles.ghostBtnSm} type="button" disabled={working} onClick={() => setBusy({ name: a.name, what: 'confirm', error: null })}>Remove</button>
            </>}
            {!a.personal && busy.name === a.name && busy.what !== 'confirm' && busy.what && <span className={styles.controlNote} role="status">Working…</span>}
          </div>
          {busy.name === a.name && (busy.what === 'confirm' || busy.what === 'remove') && (
            <div className={styles.btnRow}>
              <span className={styles.controlNote}>Remove {appTitle(a)}? Its link and MCP stop working. The records stay.</span>
              <button className={styles.dangerBtnSm} type="button" disabled={working} onClick={() => act(a.name, 'remove')}>{busy.what === 'remove' ? 'Removing…' : 'Remove'}</button>
              <button className={styles.ghostBtnSm} type="button" disabled={working} onClick={() => setBusy({ name: null, what: null, error: null })}>Cancel</button>
            </div>
          )}
          {busy.name === a.name && busy.error && <p className={styles.formError} role="alert">{busy.error}</p>}
          <div className={styles.appLinks}>
            {!a.private && a.url && (
              <div className={styles.inlineValue}>
                <a className={styles.resLink} href={a.url} target="_blank" rel="noreferrer">{a.url.replace(/^https?:\/\//, '')} ↗</a>
                <CopyButton text={a.url} label="Copy link" className={styles.ghostBtnSm} />
              </div>
            )}
            {a.mcp && <Endpoint label="MCP" url={a.mcp} />}
            {a.personal && <span className={styles.controlNote}>Needs one of your tokens. Most agents use the main MCP endpoint above, which covers this view too.</span>}
            {a.private && !a.personal && <span className={styles.controlNote}>Needs one of your tokens as the bearer.</span>}
          </div>
        </div>
      ))}
      {making && <NewView wallet={wallet} create={create} onClose={() => { setMaking(false); refresh(); }} />}
    </section>
  );
}
