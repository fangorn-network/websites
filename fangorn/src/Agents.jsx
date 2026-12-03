import { useCallback, useEffect, useState } from 'react';
import { Modal } from './Modal';
import { useAuth } from './authContext';
import { ensureSigner } from './signer';
import { useApi } from './Apps';
import { Cmd } from './Cmd';
import styles from './Home.module.css';

// Agents: one server (fangorn.network/mcp) and one token per agent. The server reads your private `me` (my_search,
// my_get), publishes, shows your account, and with a full token makes and runs apps for you (worker/mcp.js). Tokens are
// named, listed, and revoked one at a time (worker/grants.js), so connecting a second agent never breaks the first.

// The site's MCP server; from a dev server (localhost), the deployed one.
export const SITE = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'https://fangorn.network' : location.origin;
export const SITE_MCP = `${SITE}/mcp`;

const PLACEHOLDER = 'fgn_g_…';
export const CLIENTS = [
  ['claude', 'Claude Code', (t) => `claude mcp add --transport http fangorn ${SITE_MCP} \\\n  --header "Authorization: Bearer ${t}"`],
  ['codex', 'Codex', (t) => `export FANGORN_TOKEN=${t}\ncodex mcp add fangorn --url ${SITE_MCP} --bearer-token-env-var FANGORN_TOKEN`],
  ['cursor', 'Cursor', (t) => JSON.stringify({ mcpServers: { fangorn: { url: SITE_MCP, headers: { Authorization: `Bearer ${t}` } } } }, null, 2)],
  ['other', 'Other', (t) => `Server   ${SITE_MCP}\nHeader   Authorization: Bearer ${t}`],
];

// worker/grants.js PRESETS.
const KINDS = [
  ['agent', 'Everything', 'Your data, publishing to any of your repos, and making apps for you.'],
  ['data', 'Only my data', 'Reads and adds to your private data. Nothing else.'],
];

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
  const [kind, setKind] = useState('agent');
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
      const out = await api('POST', '/api/tokens', { preset: kind, name: name.trim() });
      setMade(out.token);
      setState({ busy: false, error: null });
      onMade();
    } catch (e) { setState({ busy: false, error: friendly(e) }); }
  }

  return (
    <Modal open onClose={onClose} title="Connect an agent">
      <Choices items={CLIENTS} value={client} onChange={made ? () => {} : pick} label="Agent" />
      {!made ? <>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>Name</span>
          <input className={styles.input} value={name} maxLength={60} placeholder="Which agent, which machine" onChange={(e) => { setName(e.target.value); setNamed(true); }} />
        </label>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>It can do</span>
          <Choices items={KINDS} value={kind} onChange={setKind} label="It can do" />
          <span className={styles.controlNote}>{KINDS.find(([k]) => k === kind)[2]}</span>
        </div>
        <Cmd text={block(PLACEHOLDER)} label="Copy" />
        {state.error && <p className={styles.formError} role="alert">{state.error}</p>}
        <div className={styles.btnRow}>
          <button className={styles.primaryBtn} type="button" onClick={make} disabled={state.busy || !name.trim()}>{state.busy ? 'Making a token…' : 'Make its token'}</button>
        </div>
      </> : <>
        <p className={styles.colText}>{client === 'cursor' ? 'Add this to your MCP settings' : client === 'other' ? 'Add this server to your agent' : `Run this where you use ${label}`}. The token is shown once.</p>
        <Cmd text={block(made)} label="Copy" />
        <p className={styles.controlNote}>Then ask it: “search my Fangorn data for …”, “save this to Fangorn”, or “make me a Fangorn app that follows …”.</p>
        <div className={styles.btnRow}><button className={styles.primaryBtn} type="button" onClick={onClose}>Done</button></div>
      </>}
    </Modal>
  );
}

export function Agents() {
  const api = useApi();
  const { tokens, error, refresh } = useTokens();
  const [connecting, setConnecting] = useState(false);
  const [revoking, setRevoking] = useState({ id: null, busy: false, error: null }); // id: the one being confirmed
  async function revoke(id) {
    setRevoking({ id, busy: true, error: null });
    try { await api('DELETE', '/api/tokens', { id }); setRevoking({ id: null, busy: false, error: null }); refresh(); }
    catch (e) { setRevoking({ id, busy: false, error: e.message }); }
  }
  return (
    <section className={styles.section} aria-label="Agents">
      <div className={styles.toolbar}>
        <h2 className={styles.h2}>Agents</h2>
        <button className={styles.primaryBtn} type="button" onClick={() => setConnecting(true)}>Connect an agent</button>
      </div>
      <p className={styles.controlNote}>Claude Code, Codex, Cursor, or any MCP client: one server, one token each.</p>
      {error && <p className={styles.formError} role="alert">{error}</p>}
      {tokens === null && !error && <p className={styles.pending} role="status">Loading…</p>}
      {tokens?.length === 0 && <p className={styles.colText}>None yet. Connect one to search your data, save to it, and make apps by asking.</p>}
      {tokens?.length > 0 && (
        <ul className={styles.tokenList}>
          {tokens.map((t) => (
            <li key={t.id} className={styles.appRow}>
              <span className={styles.cellName}>{t.name}</span>
              <span className={styles.controlNote}>
                {t.preset === 'data' ? 'only your data' : 'everything'}{t.created ? ` · made ${ago(t.created)}` : ''}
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
      {connecting && <ConnectDialog onClose={() => setConnecting(false)} onMade={refresh} />}
    </section>
  );
}
