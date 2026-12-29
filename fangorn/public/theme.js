// Before first paint, so a dark-mode visitor never sees a light flash. A file, not inline,
// so the CSP (public/_headers) needs no 'unsafe-inline' for scripts.
{
  let saved;
  try { saved = localStorage.theme; } catch { /* Storage blocked. Use the system preference below. */ }
  document.documentElement.dataset.theme =
    saved || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}
