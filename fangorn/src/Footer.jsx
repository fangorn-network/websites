import styles from './Footer.module.css';

export function Footer() {
  return (
    <footer className={styles.footer}>
      <a href="#" className={styles.brand}>Fangorn Network</a>
      <nav className={styles.links} aria-label="Footer">
        <a href="https://docs.fangorn.network">Docs</a>
        <a href="https://github.com/fangorn-network">GitHub</a>
        <a href="https://discord.gg/JDj8RdCVyU">Discord</a>
        <a href="mailto:fangorn@fangorn.network">Contact</a>
        <a href="/terms.html">Terms</a>
        <a href="/privacy.html">Privacy</a>
      </nav>
    </footer>
  );
}
