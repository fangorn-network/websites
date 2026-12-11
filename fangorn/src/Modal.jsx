import { useEffect, useRef } from 'react';
import styles from './Home.module.css';

// A modal built on the native <dialog>, opened with show(), not showModal(): showModal() makes the rest of the page
// inert, Privy's own modal (portalled into <body>) included, so a wallet confirm raised from a dialog was unclickable.
// ponytail: no focus trap; tab can leave the dialog. Esc and scrim-click close it.
// `side`: a drawer on the right edge instead.
export function Modal({ open, onClose, title, children, side, footer }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    const trigger = document.activeElement;
    el.show();
    return () => {
      el.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open]);
  return (
    <>
      {open && <div className={styles.scrim} onClick={onClose} />}
      <dialog
        ref={ref}
        className={side ? `${styles.modal} ${styles.drawer}` : styles.modal}
        onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } }}
        aria-label={title}
        aria-modal="true"
      >
        <div className={styles.modalHead}>
          <span className={styles.colTitle}>{title}</span>
          <button className={styles.ghostBtnSm} onClick={onClose} type="button">Close</button>
        </div>
        <div className={styles.modalBody}>{children}</div>
        {footer && <div className={styles.modalFoot}>{footer}</div>}
      </dialog>
    </>
  );
}
