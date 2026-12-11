import { useEffect, useRef, useState } from 'react';

export function CopyButton({ text, label = 'Copy', className }) {
  const [status, setStatus] = useState('');
  const timer = useRef(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Copied');
    } catch {
      setStatus('Could not copy');
    }
    timer.current = setTimeout(() => setStatus(''), 2000);
  }

  return <button type="button" className={className} onClick={copy} aria-live="polite">{status || label}</button>;
}
