import { useState } from 'react';
import styles from './Home.module.css';
import { useApi, useApps, useRates, TopUp, RatesNote, NewAppDialog, AppLinks, appTitle, followSummary, AccessField, priceOf, pricesOf, priceError } from './Apps';

// Your apps besides your personal one: a search and an MCP server over the data you pick, with a link to share. Made
// here or by a connected agent (worker/mcp.js app tools). Each costs what it uses past the free tier (worker/billing.js).

// The apps you made, each with its link to share.
export function YourApps({ wallet, repos, me, onChanged, onAddData }) {
  const { apps, error, create, refresh } = useApps();
  const api = useApi();
  const rates = useRates();
  const [making, setMaking] = useState(false);
  const [resuming, setResuming] = useState({ name: null, error: null });
  const [removing, setRemoving] = useState({ name: null, busy: false, error: null }); // name: the one being confirmed
  const changed = () => { refresh(); onChanged(); };
  const spend = me?.spend ?? {}, stopped = new Set(me?.stopped ?? []);
  const spent = Object.values(spend).reduce((a, b) => a + b, 0);
  // The free tier (rates.metered false, staging): no balance or bills, and freeApps apps besides the personal one.
  const free = rates && !rates.metered, full = free && apps && apps.length >= rates.freeApps;
  async function resume(name) {
    setResuming({ name, error: null });
    try { await api('PATCH', `/api/apps/${name}`, { paused: false }); setResuming({ name: null, error: null }); changed(); }
    catch (e) { setResuming({ name: null, error: e.message }); }
  }
  const [pricing, setPricing] = useState({ name: null, price: null, busy: false, error: null }); // name: the one being edited
  async function savePrice() {
    setPricing((p) => ({ ...p, busy: true, error: null }));
    try { await api('PATCH', `/api/apps/${pricing.name}`, { prices: pricesOf(pricing.price) }); setPricing({ name: null, price: null, busy: false, error: null }); changed(); }
    catch (e) { setPricing((p) => ({ ...p, busy: false, error: e.message })); }
  }
  async function remove(name) {
    setRemoving({ name, busy: true, error: null });
    try { await api('DELETE', `/api/apps/${name}`); setRemoving({ name: null, busy: false, error: null }); changed(); }
    catch (e) { setRemoving({ name, busy: false, error: e.message }); }
  }
  return (
    <section className={styles.section}>
      <div className={styles.toolbar}>
        <h2 className={styles.h2}>Your apps</h2>
        {!full && <button className={styles.primaryBtn} type="button" onClick={() => setMaking(true)}>New app</button>}
      </div>
      {free && <p className={styles.controlNote}>Free on testnet: {rates.freeApps === 1 ? 'one app' : `${rates.freeApps} apps`} besides your personal one.</p>}
      {me && rates?.metered && (
        <div className={styles.balanceRow}>
          <div>
            <span className={styles.colTitle}>App balance {me.balance < 0 ? `-$${(-me.balance).toFixed(2)}` : `$${me.balance.toFixed(2)}`}</span>
            <span className={styles.controlNote}>{spent > 0 ? ` · $${spent.toFixed(2)} spent on apps this month` : ' · for apps besides your personal one'}</span>
          </div>
          <TopUp rates={rates} onDone={changed} />
        </div>
      )}
      {rates?.metered && (
        <details className={styles.more}>
          <summary>What apps cost</summary>
          <RatesNote rates={rates} />
        </details>
      )}
      {error && <p className={styles.formError} role="alert">{error}</p>}
      {resuming.error && <p className={styles.formError} role="alert">{resuming.error}</p>}
      {!apps && !error && <p className={styles.pending} role="status">Loading…</p>}
      {apps?.length === 0 && (
        <p className={styles.colText}>An app is a search and an MCP server over the data you pick, with a link to share: your repos, every repo with a given name from anyone, or everything a publisher publishes.</p>
      )}
      {apps?.map((a) => (
        <div key={a.name} className={styles.appItem}>
          <div className={styles.appRow}>
            <span className={styles.cellName}>{appTitle(a)}</span>
            <span className={styles.controlNote}>
              {followSummary(a.config.follow, wallet)}
              {priceOf(a) != null ? ` · $${priceOf(a)} a call` : ' · public'}
              {spend[a.name] ? ` · $${spend[a.name].toFixed(2)} this month` : ''}
              {a.config.paused ? (stopped.has(a.name) ? ' · paused: out of balance' : ' · paused') : ''}
            </span>
            {a.config.paused && (
              <button className={styles.ghostBtnSm} type="button" disabled={resuming.name != null} onClick={() => resume(a.name)}>
                {resuming.name === a.name ? 'Resuming…' : 'Resume'}
              </button>
            )}
            {pricing.name !== a.name && (
              <button className={styles.ghostBtnSm} type="button" disabled={pricing.busy} onClick={() => setPricing({ name: a.name, price: priceOf(a), busy: false, error: null })}>Access</button>
            )}
            {removing.name !== a.name && (
              <button className={styles.ghostBtnSm} type="button" disabled={removing.busy} onClick={() => setRemoving({ name: a.name, busy: false, error: null })}>Remove</button>
            )}
          </div>
          {removing.name === a.name && (
            <div className={styles.btnRow}>
              <span className={styles.controlNote}>Remove {appTitle(a)}? Its link and MCP server stop working{free ? '' : '; what it used so far is billed'}. Your data stays.</span>
              <button className={styles.dangerBtnSm} type="button" disabled={removing.busy} onClick={() => remove(a.name)}>{removing.busy ? 'Removing…' : 'Remove'}</button>
              <button className={styles.ghostBtnSm} type="button" disabled={removing.busy} onClick={() => setRemoving({ name: null, busy: false, error: null })}>Cancel</button>
            </div>
          )}
          {removing.name === a.name && removing.error && <p className={styles.formError} role="alert">{removing.error}</p>}
          {pricing.name === a.name && (
            <div className={styles.pricingEdit}>
              <AccessField id={`access-${a.name}`} price={pricing.price} onChange={(price) => setPricing((p) => ({ ...p, price }))} rates={rates} disabled={pricing.busy} />
              {pricing.error && <p className={styles.formError} role="alert">{pricing.error}</p>}
              <div className={styles.btnRow}>
                <button className={styles.primaryBtn} type="button" disabled={pricing.busy || priceError(pricing.price) != null || pricing.price === priceOf(a)} onClick={savePrice}>{pricing.busy ? 'Saving…' : 'Save'}</button>
                <button className={styles.ghostBtnSm} type="button" disabled={pricing.busy} onClick={() => setPricing({ name: null, price: null, busy: false, error: null })}>Cancel</button>
              </div>
            </div>
          )}
          <AppLinks app={a} />
        </div>
      ))}
      {making && <NewAppDialog open onClose={() => { setMaking(false); changed(); }} wallet={wallet} repos={repos ?? []} create={create}
        onAddData={(repo) => { setMaking(false); changed(); onAddData(repo); }} />}
    </section>
  );
}

