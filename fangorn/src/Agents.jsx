import { useCallback, useEffect, useState } from 'react';
import { Modal } from './Modal';
import { useAuth } from './authContext';
import { ensureSigner } from './signer';
import { useApi, LOCAL } from './Apps';
import { Cmd } from './Cmd';
import styles from './Home.module.css';

// Tokens: one per agent or script, named, scoped and revoked one at a time (worker/grants.js), so connecting a second
// agent never breaks the first. Every token works on the site's MCP server (worker/mcp.js: my_search, my_get, publish,
// create_app…) and on your private view's own MCP. "Everything" is the agent preset (me, publish, apps); "Your data" is me.

// The site's MCP server: a local run's Worker (scripts/local.mjs, :8787); a plain dev server, the deployed one.
export const SITE = LOCAL ? 'http://localhost:8787'
  : /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'https://fangorn.network' : location.origin;
export const SITE_MCP = `${SITE}/mcp`;

export const CLIENTS = [
  ['claude', 'Claude Code', (t) => `claude mcp add --transport http fangorn ${SITE_MCP} \\\n  --header "Authorization: Bearer ${t}"`],
  ['codex', 'Codex', (t) => `export FANGORN_TOKEN=${t}\ncodex mcp add fangorn --url ${SITE_MCP} --bearer-token-env-var FANGORN_TOKEN`],
  ['cursor', 'Cursor', (t) => JSON.stringify({ mcpServers: { fangorn: { url: SITE_MCP, headers: { Authorization: `Bearer ${t}` } } } }, null, 2)],
  ['other', 'Other', (t) => `Server   ${SITE_MCP}\nHeader   Authorization: Bearer ${t}`],
];

export const ACCESS = [
  ['agent', 'Everything', 'Read and add to your data, and make and change views'],
  ['data', 'Your data only', 'Read and add to your data; no views'],
];
const accessOf = (preset) => ACCESS.find(([k]) => k === preset)?.[1] ?? 'Everything';

const friendly = (e) => (/rejected|denied|closed/i.test(e?.message ?? '') ? 'Cancelled.' : e?.message ?? String(e));
const ago = (iso) => {
  if (!iso) return '';
  const d = Math.round((Date.now() - Date.parse(iso)) / 86_400_000);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
};

/** Your tokens: { tokens, error, refresh }. */
function useTokens() {
  const api = useApi();
  const [tokens, setTokens] = useState(null);
  const [error, setError] = useState(null);
  const refresh = useCallback(() => api('GET', '/api/tokens').then((v) => { setTokens(v.tokens); setError(null); }, (e) => setError(e.message)), [api]);
  useEffect(() => { refresh(); }, [refresh]);
  return { tokens, error, refresh };
}

function Choices({ items, value, onChange, label }) {
  return (
    <div className={styles.agentChoices} role="group" aria-label={label}>
      {items.map(([k, text]) => (
        <button key={k} type="button" className={styles.ghostBtnSm} aria-pressed={value === k} onClick={() => onChange(k)}>{text}</button>
      ))}
    </div>
  );
}

function ConnectDialog({ onClose, onMade }) {
  const { signers } = useAuth();
  const api = useApi();
  const [client, setClient] = useState('claude');
  const [name, setName] = useState('Claude Code');
  const [named, setNamed] = useState(false); // typed a name of their own: picking a client no longer renames it
  const [preset, setPreset] = useState('agent');
  const [made, setMade] = useState(null); // the token, once
  const [state, setState] = useState({ busy: false, error: null });
  const [, label, block] = CLIENTS.find(([k]) => k === client);

  function pick(k) {
    setClient(k);
    if (!named) setName(k === 'other' ? '' : CLIENTS.find(([c]) => c === k)[1]);
  }
  async function make() {
    setState({ busy: true, error: null });
    try {
      await ensureSigner(signers);
      const out = await api('POST', '/api/tokens', { preset, name: name.trim() });
      setMade(out.token);
      setState({ busy: false, error: null });
      onMade();
    } catch (e) { setState({ busy: false, error: friendly(e) }); }
  }

  return (
    <Modal open onClose={onClose} title="New token">
      <Choices items={CLIENTS} value={client} onChange={made ? () => {} : pick} label="Agent" />
      {!made ? <>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Name</span>
          <input className={styles.input} value={name} maxLength={60} placeholder="Which agent, which machine" onChange={(e) => { setName(e.target.value); setNamed(true); }} />
        </label>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>Access</span>
          {ACCESS.map(([k, text, note]) => (
            <label key={k} className={styles.checkRow}>
              <input type="radio" name="access" checked={preset === k} onChange={() => setPreset(k)} />
              <span>{text}<span className={styles.controlNote}> · {note}</span></span>
            </label>
          ))}
        </div>
        {state.error && <p className={styles.formError} role="alert">{state.error}</p>}
        <div className={styles.btnRow}>
          <button className={styles.primaryBtn} type="button" onClick={make} disabled={state.busy || !name.trim()}>{state.busy ? 'Making…' : 'Make token'}</button>
        </div>
      </> : <>
        <p className={styles.colText}>{client === 'cursor' ? 'Add this to your MCP settings' : client === 'other' ? 'Add this server to your agent' : `Run this where you use ${label}`}. The token is shown once.</p>
        <Cmd text={block(made)} label="Copy" />
        <p className={styles.controlNote}>Then ask it: “find my dentist appointment in Fangorn”, “save this to Fangorn”{preset === 'agent' ? ', “make a view where people can search my recipes”' : ''}.</p>
        <div className={styles.btnRow}><button className={styles.primaryBtn} type="button" onClick={onClose}>Done</button></div>
      </>}
    </Modal>
  );
}

/** The New token dialog, opened from anywhere on the page: { open, close, dialog }. onMade: a token was made. */
export function useNewToken(onMade) {
  const [open, setOpen] = useState(false);
  return { open: () => setOpen(true), dialog: open && <ConnectDialog onClose={() => setOpen(false)} onMade={onMade} /> };
}

export function Tokens({ tick = 0, onNew }) {
  const api = useApi();
  const { tokens, error, refresh } = useTokens();
  useEffect(() => { if (tick) refresh(); }, [tick, refresh]);
  const [revoking, setRevoking] = useState({ id: null, busy: false, error: null }); // id: the one being confirmed
  const [all, setAll] = useState({ asking: false, busy: false, error: null });
  async function revoke(id) {
    setRevoking({ id, busy: true, error: null });
    try { await api('DELETE', '/api/tokens', { id }); setRevoking({ id: null, busy: false, error: null }); refresh(); }
    catch (e) { setRevoking({ id, busy: false, error: e.message }); }
  }
  async function revokeAll() {
    setAll({ asking: true, busy: true, error: null });
    try { await api('DELETE', '/api/tokens'); setAll({ asking: false, busy: false, error: null }); refresh(); }
    catch (e) { setAll({ asking: true, busy: false, error: e.message }); }
  }
  return (
    <section className={styles.section} aria-label="Tokens">
      <div className={styles.toolbar}>
        <h2 className={styles.h2}>Tokens</h2>
        <button className={styles.ghostBtnSm} type="button" onClick={onNew}>New token</button>
      </div>
      <p className={styles.controlNote}>One per agent or script. A token works on <code>{SITE_MCP}</code> and on your private view.</p>
      {error && <p className={styles.formError} role="alert">{error}</p>}
      {tokens === null && !error && <p className={styles.pending} role="status">Loading…</p>}
      {tokens?.length === 0 && <p className={styles.colText}>No tokens yet. Make one for Claude, Codex, Cursor or any MCP client.</p>}
      {tokens?.length > 0 && (
        <ul className={styles.tokenList}>
          {tokens.map((t) => (
            <li key={t.id} className={styles.appRow}>
              <span className={styles.cellName}>{t.name}</span>
              <span className={styles.controlNote}>
                {accessOf(t.preset)}{t.created ? ` · made ${ago(t.created)}` : ''}
              </span>
              {revoking.id === t.id ? <>
                <button className={styles.dangerBtnSm} type="button" disabled={revoking.busy} onClick={() => revoke(t.id)}>{revoking.busy ? 'Revoking…' : 'Revoke'}</button>
                <button className={styles.ghostBtnSm} type="button" disabled={revoking.busy} onClick={() => setRevoking({ id: null, busy: false, error: null })}>Cancel</button>
              </> : <button className={styles.ghostBtnSm} type="button" disabled={revoking.busy} onClick={() => setRevoking({ id: t.id, busy: false, error: null })}>Revoke</button>}
            </li>
          ))}
        </ul>
      )}
      {revoking.error && <p className={styles.formError} role="alert">{revoking.error}</p>}
      {tokens?.length > 1 && (
        <div className={styles.btnRow}>
          {!all.asking
            ? <button className={styles.linkBtn} type="button" onClick={() => setAll({ asking: true, busy: false, error: null })}>Revoke all</button>
            : <>
              <span className={styles.controlNote}>Revoke every token? Each agent needs a new one.</span>
              <button className={styles.dangerBtnSm} type="button" disabled={all.busy} onClick={revokeAll}>{all.busy ? 'Revoking…' : 'Revoke all'}</button>
              <button className={styles.ghostBtnSm} type="button" disabled={all.busy} onClick={() => setAll({ asking: false, busy: false, error: null })}>Cancel</button>
            </>}
        </div>
      )}
      {all.error && <p className={styles.formError} role="alert">{all.error}</p>}
    </section>
  );
}
