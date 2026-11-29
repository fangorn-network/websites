import { useCallback, useEffect, useState } from 'react';
import styles from './Home.module.css';
import { useAuth } from './authContext';
import { pay402 } from './x402';

// #/account/api: the person's Fangorn token (one MCP server and one /publish for everything), their plan and this
// month's usage (worker/meter.js), and the pro plan, paid in USDC on Base over x402 (worker/index.js /api/plan).

const MB = 1024 * 1024;
const fmtBytes = (n) => (n >= 1024 * MB ? `${(n / 1024 / MB).toFixed(1)} GB` : `${(n / MB).toFixed(1)} MB`);

function Meter({ label, used, limit, fmt = (n) => n.toLocaleString() }) {
  const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
  return (
    <div style={{ marginBottom: 12 }}>
      <div className={styles.colText}>{label}: <b>{fmt(used)}</b> of {fmt(limit)} this month</div>
      <div style={{ height: 6, background: 'var(--line)', borderRadius: 3 }} role="meter" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <div style={{ width: `${pct}%`, height: 6, background: pct >= 100 ? 'var(--warn, #c33)' : 'var(--hi, #3a7)', borderRadius: 3 }} />
      </div>
    </div>
  );
}

export default function ApiTab() {
  const { getAccessToken, wallet, user } = useAuth();
  const [me, setMe] = useState(null);
  const [token, setToken] = useState(null);
  const [months, setMonths] = useState(1);
  const [state, setState] = useState({ busy: false, error: null, note: null });

  const call = useCallback(async (method, path, body, headers = {}) => fetch(path, {
    method, headers: { 'content-type': 'application/json', authorization: `Bearer ${await getAccessToken()}`, ...headers },
    ...(body && { body: JSON.stringify(body) }),
  }), [getAccessToken]);
  const fetchMe = useCallback(async () => {
    const res = await call('GET', '/api/me');
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `answered ${res.status}`);
    return out;
  }, [call]);
  const load = async () => setMe(await fetchMe());
  useEffect(() => {
    let stop = false;
    fetchMe().then((o) => { if (!stop) setMe(o); }, (e) => { if (!stop) setState((s) => ({ ...s, error: e.message })); });
    return () => { stop = true; };
  }, [fetchMe]);

  const run = async (fn) => {
    setState({ busy: true, error: null, note: null });
    try { const note = await fn(); setState({ busy: false, error: null, note: note ?? null }); }
    catch (e) { setState({ busy: false, error: e?.message ?? String(e), note: null }); }
  };
  const makeToken = () => run(async () => {
    const res = await call('POST', '/api/tokens'), out = await res.json();
    if (!res.ok) throw new Error(out.error);
    setToken(out.token);
  });
  const revoke = () => confirm('Revoke your Fangorn token? Agents and scripts using it stop working.') && run(async () => {
    const res = await call('DELETE', '/api/tokens');
    if (!res.ok) throw new Error((await res.json()).error);
    setToken(null);
    return 'Revoked.';
  });
  const buy = () => run(async () => {
    const body = { months };
    let res = await call('POST', '/api/plan', body);
    if (res.status === 402) {
      const { headers } = await pay402(res, wallet, user?.wallet?.address);
      res = await call('POST', '/api/plan', body, headers);
    }
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `answered ${res.status}`);
    await load();
    return `Pro through ${new Date(out.paidThrough).toLocaleDateString()}. Paid ${out.paid}${out.transaction ? ` (${out.transaction.slice(0, 10)}…)` : ''}.`;
  });

  const mcpCmd = `claude mcp add --transport http fangorn https://fangorn.network/mcp --header "Authorization: Bearer ${token ?? '<your token>'}"`;
  return (
    <>
      <section className={styles.section}>
        <h2 className={styles.h2}>Your Fangorn token</h2>
        <p className={styles.colText}>
          One token for agents and scripts: search every repo, publish into yours, and see your usage, through one MCP
          server (<code>https://fangorn.network/mcp</code>) or <code>POST https://fangorn.network/publish</code>. Fangorn
          pays the gas and storage within your plan. It can't sign anything else, and apps you connect never see it.
        </p>
        {token && (
          <div className={styles.tableEmpty}>
            <p className={styles.colText}><b>Copy it now: it's shown once.</b></p>
            <code style={{ wordBreak: 'break-all' }}>{token}</code>
          </div>
        )}
        <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}><code>{mcpCmd}</code></pre>
        <div className={styles.btnRow}>
          <button type="button" className={styles.primaryBtn} disabled={state.busy} onClick={makeToken}>{token ? 'Make a new one' : 'Make a token'}</button>
          <button type="button" className={styles.ghostBtn} disabled={state.busy} onClick={revoke}>Revoke</button>
        </div>
        <p className={styles.colText}>Making a new token stops the old one.</p>
      </section>

      <section className={styles.section}>
        <h2 className={styles.h2}>Plan: {me ? (me.plan === 'pro' ? `Pro, through ${new Date(me.paidThrough).toLocaleDateString()}` : 'Free') : '…'}</h2>
        {me && <>
          <Meter label="Publishes" used={me.usage.commits} limit={me.limits.commits} />
          <Meter label="Storage" used={me.usage.bytes} limit={me.limits.bytes} fmt={fmtBytes} />
          {me.usage.paid?.usd > 0 && <p className={styles.colText}>Paid past the plan this month: ${me.usage.paid.usd.toFixed(2)} for {me.usage.paid.commits} publishes.</p>}
          <p className={styles.colText}>
            Past the plan, each publish is paid on its own ($0.01, plus $0.05 a MB), in USDC on Base: your agent gets a
            402 with the price. Or go Pro: 10,000 publishes and 5 GB a month, $9 a month.
          </p>
          <div className={styles.btnRow}>
            <label className={styles.colText}>Months{' '}
              <select value={months} onChange={(e) => setMonths(Number(e.target.value))} disabled={state.busy}>
                {[1, 3, 6, 12].map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
            <button type="button" className={styles.primaryBtn} disabled={state.busy || !wallet} onClick={buy}>
              {me.plan === 'pro' ? 'Extend' : 'Go Pro'}: ${9 * months} USDC
            </button>
          </div>
          {me.apps?.length > 0 && <p className={styles.colText}>Your apps: {me.apps.map((a) => a.name).join(', ')}. Manage them at <a href="#/deploy">#/deploy</a>.</p>}
        </>}
        {state.error && <p className={styles.colText} role="alert">✗ {state.error}</p>}
        {state.note && <p className={styles.colText} role="status">{state.note}</p>}
      </section>
    </>
  );
}
