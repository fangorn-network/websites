import { CopyButton } from './CopyButton';
import styles from './Home.module.css';

// A command with a copy button. Wraps instead of scrolling: a command you can't see the end of gets pasted wrong.
export function Cmd({ text, label }) {
  return (
    <div className={styles.cmd}>
      <pre>{text}</pre>
      <CopyButton text={text} label={label} className={styles.ghostBtnSm} />
    </div>
  );
}
