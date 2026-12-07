// Your private repos (`me`, and any others you made), opened, for the account page: the site reads your private personal
// app for you (worker/mine.js). Each record names its repo.
//   records()                every record, payloads opened        GET /api/me/records
//   search(q, k)             by meaning                           GET /api/me/search
//   file(id, inline, repo)   a file's decrypted bytes, as a Blob  GET /api/me/file/<id>?repo=
// The browser can't put a bearer on an <img src> or a download link, so files come back as Blobs: show one through an
// object URL, save one with a temporary <a download>.
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from './authContext';
import { localHeaders } from './Apps';
import { opaqueId, relayPublish, MAX_FILE_BYTES } from './account';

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

/** Your private records, every private repo's, in the server's order, with search and files. A new `tick` reads them again. */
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
  // A file's bytes, read once per page: the tile, the panel and a download share it. A failed read isn't kept.
  const [files] = useState(() => new Map());
  const file = useCallback((id, inline = false, repo = 'me') => {
    const key = `${inline ? 'i' : 'a'}:${repo}:${id}`;
    if (!files.has(key)) {
      const p = get(`/api/me/file/${encodeURIComponent(id)}?${new URLSearchParams({ repo, ...(inline && { inline: '1' }) })}`).then((r) => r.blob());
      p.catch(() => files.delete(key));
      files.set(key, p);
    }
    return files.get(key);
  }, [get, files]);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { records, error, search, file, refresh };
}

/** An object URL for a record's image, while mounted: null until it's read (or when it isn't an image). */
export function usePreview(record, file) {
  const [url, setUrl] = useState(null);
  const id = canPreview(record) ? record.id : null, repo = record?.repo ?? 'me';
  useEffect(() => {
    if (!id) return undefined;
    let made = null, cancelled = false;
    file(id, true, repo).then((blob) => { if (!cancelled) { made = URL.createObjectURL(blob); setUrl(made); } }, () => {});
    return () => { cancelled = true; if (made) URL.revokeObjectURL(made); setUrl(null); };
  }, [id, repo, file]);
  return url;
}

/** Saves a Blob as a download called `name`. */
export function save(blob, name) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Picked or dropped files → records for a private repo: one file record each, a random id, its name in the payload. Throws on a big one. */
export function recordsOf(files) {
  return [...files].map((f) => {
    if (f.size > MAX_FILE_BYTES) throw new Error(`${f.name} is over ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
    return { id: opaqueId(), type: 'file', payload: { title: f.name, mime: f.type || 'application/octet-stream', size: f.size, file: f } };
  });
}
