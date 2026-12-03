import { CopyButton } from './CopyButton';
import { useApps, appTitle } from './Apps';
import styles from './Home.module.css';

// Made by your agents: the apps an agent made for you (create_app on fangorn.network/mcp), shown as what they are to a
// person: a page or a search with a link to share. Nothing to configure here: ask the agent to change or remove one.

export function Made() {
  const { apps } = useApps(); // without the personal app
  if (!apps?.length) return null;
  return (
    <section className={styles.section} aria-label="Made by your agents">
      <h2 className={styles.h2}>Made by your agents</h2>
      <ul className={styles.tokenList}>
        {apps.map((a) => (
          <li key={a.name} className={styles.appRow}>
            <span className={styles.cellName}>{appTitle(a)}{a.config.paused ? ' · paused' : ''}</span>
            <span className={styles.cardLinks}>
              <a className={styles.resLink} href={a.url} target="_blank" rel="noreferrer">Open</a>
              <CopyButton text={a.url} label="Copy link" className={styles.ghostBtnSm} />
            </span>
          </li>
        ))}
      </ul>
      <p className={styles.controlNote}>To change or remove one, ask the agent that made it.</p>
    </section>
  );
}
