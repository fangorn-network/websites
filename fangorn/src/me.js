// Your `me` repo, opened, for the account page: the site reads your private personal app for you (worker/mine.js).
//   records()          every record, payloads opened        GET /api/me/records
//   search(q, k)       by meaning                           GET /api/me/search
//   file(id, inline)   a file's decrypted bytes, as a Blob  GET /api/me/file/<id>
// The browser can't put a bearer on an <img src> or a download link, so files come back as Blobs: show one through an
// object URL, save one with a temporary <a download>.
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from './authContext';
import { localHeaders } from './Apps';

/** Raster images, the only files shown inline (westmarch src/indexer/reads.js INLINE_TYPES). */
export const PREVIEWABLE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);
export const isFile = (r) => typeof r?.payload?.src === 'string';
export const canPreview = (r) => isFile(r) && PREVIEWABLE.has(r.payload.mime);
/** What to call a record: its title or name, else its type. Never its id: in `me` that's random. */
export const titleOf = (r) => [r?.payload?.title, r?.payload?.name].find((v) => typeof v === 'string' && v.trim()) ?? r?.type ?? 'Untitled';

/** → { get(path) → Response }: fetch with the signed-in session, errors as Errors with the server's message. */
function useSession() {
  const { getAccessToken, user } = useAuth();
  const address = user?.wallet?.address;
  return useCallback(async (path) => {
    const res = await fetch(path, { headers: { authorization: `Bearer ${await getAccessToken()}`, ...localHeaders(address) } });
    if (!res.ok) {
      const out = await res.json().catch(() => ({}));
      throw Object.assign(new Error(out.error || `Couldn’t read your data (${res.status}).`), { status: res.status });
    }
    return res;
  }, [getAccessToken, address]);
}

/** Your `me` records, in the server's order, with search and files. A new `tick` reads them again. */
export function useMine(tick0 = 0) {
  const get = useSession();
  const [records, setRecords] = useState(undefined); // undefined loading, null failed, [...]
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    get('/api/me/records').then((r) => r.json()).then(
      (v) => { if (!cancelled) { setRecords(v.records ?? []); setError(null); } },
      (e) => { if (!cancelled) { setRecords(null); setError(e.message); } },
    );
    return () => { cancelled = true; };
  }, [get, tick, tick0]);
  const search = useCallback(async (q, k = 20) => (await get(`/api/me/search?${new URLSearchParams({ q, k: String(k) })}`)).json(), [get]);
  const file = useCallback(async (id, inline = false) => (await get(`/api/me/file/${encodeURIComponent(id)}${inline ? '?inline=1' : ''}`)).blob(), [get]);
  return { records, error, search, file, refresh: () => setTick((n) => n + 1) };
}

/** An object URL for a record's image, while mounted: null until it's read (or when it isn't an image). */
export function usePreview(record, file) {
  const [url, setUrl] = useState(null);
  const id = canPreview(record) ? record.id : null;
  useEffect(() => {
    if (!id) return undefined;
    let made = null, cancelled = false;
    file(id, true).then((blob) => { if (!cancelled) { made = URL.createObjectURL(blob); setUrl(made); } }, () => {});
    return () => { cancelled = true; if (made) URL.revokeObjectURL(made); setUrl(null); };
  }, [id, file]);
  return url;
}

/** Saves a record's file under its title. */
export async function download(record, file) {
  const blob = await file(record.id);
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url;
  a.download = titleOf(record);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
