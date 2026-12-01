import { useEffect, useRef, useState } from 'react';
import styles from './Nav.module.css';
import { useAuth } from './authContext';

// Light/dark switch. The choice is saved; until one is made, index.html follows the system.
function ThemeToggle({ dark, setDark }) {
  function flip() {
    const theme = dark ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    try { localStorage.theme = theme; } catch {}
    setDark(!dark);
  }
  return (
    <button className={styles.theme} onClick={flip} type="button" aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {dark
          ? <><circle cx="12" cy="12" r="4.5" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>
          : <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />}
      </svg>
    </button>
  );
}

// On the landing page, glide to the section; elsewhere the hash takes you there (App.jsx).
function toSection(event) {
  const section = document.getElementById(event.currentTarget.hash.slice(1));
  if (!section) return;
  event.preventDefault();
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  section.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto' });
}

export default function Nav({ page }) {
  const { ready, configured, authenticated, login, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [dark, setDark] = useState(document.documentElement.dataset.theme === 'dark');
  const menu = useRef(null);
  const toggle = useRef(null);

  useEffect(() => {
    if (!open) return;
    function dismiss(event) {
      if (!menu.current?.contains(event.target)) setOpen(false);
    }
    function escape(event) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      toggle.current?.focus();
    }
    const close = () => setOpen(false);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    window.addEventListener('hashchange', close);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('hashchange', close);
    };
  }, [open]);

  return (
    <nav className={styles.nav} aria-label="Main">
      <a href="#" className={styles.logo}>Fangorn</a>
      <a href="#/explore" className={styles.link} aria-current={page === 'explore' ? 'page' : undefined}>Explore</a>
      <a href="#pricing" className={`${styles.link} ${styles.docs}`} onClick={toSection}>Pricing</a>
      <a href="https://docs.fangorn.network" className={`${styles.link} ${styles.docs}`}>Docs</a>
      <div className={styles.right}>
        <div className={styles.desktopTools}><ThemeToggle dark={dark} setDark={setDark} /></div>
        {authenticated ? (
          <a href="#/account" className={styles.btn} aria-current={page === 'account' ? 'page' : undefined}>Account</a>
        ) : (
          <button className={styles.btn} onClick={login} disabled={!ready || !configured} type="button">Sign in</button>
        )}
        <div ref={menu} className={authenticated ? styles.menuWrap : `${styles.menuWrap} ${styles.mobileOnly}`}>
          <button ref={toggle} className={styles.menu} type="button" aria-expanded={open} aria-controls="site-options"
            aria-label={open ? 'Close site options' : 'Site options'} onClick={() => setOpen(!open)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">{open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}</svg>
          </button>
          <div className={styles.menuPanel} id="site-options" hidden={!open}>
            <div className={styles.menuTools}>
              <a href="#pricing" className={styles.link} onClick={(e) => { setOpen(false); toSection(e); }}>Pricing</a>
              <a href="https://docs.fangorn.network" className={styles.link}>Docs</a>
              <ThemeToggle dark={dark} setDark={setDark} />
            </div>
            {authenticated && <button type="button" className={styles.link} onClick={() => { setOpen(false); logout(); }}>Sign out</button>}
          </div>
        </div>
      </div>
    </nav>
  );
}
