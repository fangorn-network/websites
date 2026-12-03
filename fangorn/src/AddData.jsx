import { useRef, useState } from 'react';
import { Modal } from './Modal';
import { CopyButton } from './CopyButton';
import styles from './Home.module.css';
import { useAuth } from './authContext';
import { DEFAULT_NET } from './fangorn';
import { formatBytes } from './format';
import { readFiles, recordId, repoLink, repoHref, relayPublish, withOpaqueIds, PlanUsedError } from './account';
import { ensureSigner } from './signer';
import { pay402 } from './x402';
import { REPO_NAME, localHeaders } from './Apps';

// Adding data from the browser: files or a CSV, relayed through /api/publish (Fangorn signs as your wallet and pays the
// gas, metered against your plan). Into `me` it's private: sealed by your personal app, and every record gets a random
// id, since ids are public on chain (westmarch docs/SECURITY_AUDIT.md H3). Into any other repo it's public.

const PERSONAL = 'me';

function friendlyError(err) {
  const msg = err?.shortMessage || err?.message || String(err);
  if (/rejected|denied|closed/i.test(msg)) return 'Cancelled.';
  return msg;
}

function Field({ label, children }) {
  return (
    <div className={styles.field}>
      <div className={styles.fieldLabel}>{label}</div>
      {children}
    </div>
  );
}

const MAX_ROWS = 1000; // bigger batches go through the CLI

export function AddDataModal({ onClose, target, wallet, repos, onDone }) {
  const { signers, getAccessToken, wallet: signer } = useAuth();
  const [quote, setQuote] = useState(null); // { price, answer(yes) } while asking whether to pay past the allowance
  const [file, setFile] = useState(null); // { records, columns } | { error }
  const [choice, setChoice] = useState(target ?? PERSONAL);
  const choices = [...new Set([PERSONAL, ...(repos ?? []).map((r) => r.repo), ...(target ? [target] : [])])];
  const [name, setName] = useState('');
  const [step, setStep] = useState(null);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  const [reading, setReading] = useState(false);
  const selection = useRef(0);

  const repo = choice || name.trim();
  const validName = !!choice || REPO_NAME.test(repo);
  const rows = file?.records?.length ?? 0;
  const ids = file?.records?.map((r) => r.id) ?? [];
  const priv = repo === PERSONAL;
  const clash = !priv && new Set(ids).size !== ids.length; // `me` gets random ids: names may repeat
  const unnamed = file?.records?.some((r) => r.type === 'file' && !r.payload.title.trim());
  const ready = rows > 0 && rows <= MAX_ROWS && validName && !clash && !unnamed && !step && !reading;

  // A file record's name (and so its id), edited before publishing.
  function rename(i, title) {
    setFile((f) => ({ ...f, records: f.records.map((r, j) => (j !== i ? r : { ...r, id: recordId(title.trim()), payload: { ...r.payload, title } })) }));
  }
  function close() { if (!step) onClose(); }

  async function pick(event) {
    const files = [...(event.target.files ?? [])];
    const request = ++selection.current;
    setFile(null); setError(null); setReading(files.length > 0);
    if (!files.length) return;
    try {
      const parsed = await readFiles(files);
      if (request === selection.current) setFile(parsed);
    } catch (err) {
      if (request === selection.current) setFile({ error: err.message });
    } finally {
      if (request === selection.current) setReading(false);
    }
  }

  async function go() {
    if (!ready) return;
    setError(null);
    try {
      setStep('Allowing Fangorn to sign for you…');
      await ensureSigner(signers);
      const named = file.records.map((r) => (r.type === 'file' ? { ...r, payload: { ...r.payload, title: r.payload.title.trim() } } : r));
      const records = priv ? withOpaqueIds(named) : named;
      // Past the free allowance: ask once, then pay each call of this upload as it comes (one signature each).
      let agreed = false;
      const pay = async (res, price) => {
        if (!agreed) agreed = await new Promise((answer) => setQuote({ price, answer }));
        setQuote(null);
        if (!agreed) return null;
        setStep(`Paying ${price ?? ''} in USDC…`);
        return (await pay402(res, signer, wallet)).headers;
      };
      await relayPublish(getAccessToken, { repo, records }, setStep, localHeaders(wallet), { pay });
      setDone(true);
      onDone();
    } catch (err) {
      console.error('Publish failed:', err);
      setError({ text: friendlyError(err), plan: err instanceof PlanUsedError });
    } finally {
      setStep(null);
    }
  }

  if (done) {
    return (
      <Modal open onClose={close} title="Published">
        <p className={styles.colText}>
          {rows} {rows === 1 ? 'record' : 'records'} in <b>{priv ? 'your data' : repo}</b>. Searchable in about a minute{priv ? ', by you and your agents' : ''}.
        </p>
        {!priv && (
          <div className={styles.btnRow}>
            <a className={styles.resLink} href={repoHref(wallet, repo, DEFAULT_NET)} onClick={onClose}>View public page</a>
            <CopyButton text={repoLink(wallet, repo, DEFAULT_NET)} label="Copy public link" className={styles.ghostBtnSm} />
          </div>
        )}
        <div className={styles.btnRow}><button className={styles.primaryBtn} type="button" onClick={close}>Done</button></div>
      </Modal>
    );
  }

  return (
    <Modal open onClose={close} title="Add data" footer={(
      <>
        {error && <p className={styles.formError} role="alert">{error.text}</p>}
        {quote ? (
          <div className={styles.upgradeBox} role="alertdialog" aria-label="Pay to publish">
            <p className={styles.colText}>
              This month’s free publishes are used. Each publish past them costs <b>{quote.price}</b> in USDC, from your wallet.
              {' '}An upload of many files is one publish per file; you’ll sign each payment.
            </p>
            <div className={styles.btnRow}>
              <button className={styles.primaryBtn} type="button" onClick={() => quote.answer(true)}>Pay and publish</button>
              <button className={styles.ghostBtnSm} type="button" onClick={() => quote.answer(false)}>Cancel</button>
            </div>
          </div>
        ) : step && <p className={styles.pending} role="status">{step}</p>}
        {!quote && <button className={styles.primaryBtn} type="button" onClick={go} disabled={!ready}>{step ? 'Publishing…' : 'Publish'}</button>}
      </>
    )}>
      <p className={styles.publishNotice}>
        {priv
          ? 'Private: encrypted before it’s stored, and read only by you and the agents you connect. Its size and when you added it are public.'
          : 'Public: anyone can read it. Earlier versions stay readable after you replace them.'}
      </p>
      <Field label="Files">
        <input type="file" multiple onChange={pick} disabled={!!step} aria-label="Files" />
        <div className={styles.pending}>
          {reading ? 'Reading files…'
            : !file ? 'Up to 5 MB per file. CSV and JSON tables become one record per row.'
            : file.error ? <span className={styles.formError}>{file.error}</span>
              : rows > MAX_ROWS ? <span className={styles.formError}>{rows.toLocaleString()} records. The browser publishes up to {MAX_ROWS.toLocaleString()}; use the command line for more.</span>
                : `${rows.toLocaleString()} ${rows === 1 ? 'record' : 'records'} ready`}
        </div>
        {file?.records?.map((r, i) => r.type === 'file' && (
          <div key={i} className={styles.inlineValue}>
            <input className={styles.input} value={r.payload.title} onChange={(e) => rename(i, e.target.value)} aria-label={`Name of file ${i + 1}`} disabled={!!step} />
            <span className={styles.fileSize}>{formatBytes(r.payload.size)}</span>
          </div>
        ))}
        {clash && <div className={styles.formError}>Two files share a name (spaces and accents count as dashes). Rename one.</div>}
        {unnamed && <div className={styles.formError}>Every file needs a name.</div>}
      </Field>
      <Field label="Repository">
        <select className={styles.input} value={choice} onChange={(event) => setChoice(event.target.value)} disabled={!!step} aria-label="Repository">
          {choices.map((r) => <option key={r} value={r}>{r === PERSONAL ? 'Your data (private)' : `${r} (public)`}</option>)}
          <option value="">New public repository…</option>
        </select>
        {!choice && <>
          <input className={styles.input} value={name} onChange={(event) => setName(event.target.value.toLowerCase())} placeholder="my-notes" aria-label="New repository name" disabled={!!step} />
          <div className={styles.pending}>Lowercase letters, numbers, dots, dashes and underscores.</div>
        </>}
        {choice && !priv && <div className={styles.pending}>Records with the same name replace the old ones.</div>}
        {!priv && <div className={styles.pending}>To publish into {repo || 'a public repo'}, one of your apps has to follow it.</div>}
      </Field>
    </Modal>
  );
}
