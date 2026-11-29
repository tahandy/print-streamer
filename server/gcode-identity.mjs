import { createHash } from 'node:crypto';

// Moonraker supplies a decoded path relative to its gcodes root. Preserve literal
// spaces, +, # and % in real filenames, and refuse alternate encodings of traversal.
function safeFilePath(filename) {
  if (typeof filename !== 'string' || !filename.length || filename.length > 4096) return null;
  const parts = filename.split('/');
  for (const part of parts) {
    let decoded = part;
    for (;;) {
      if (!decoded || decoded === '.' || decoded === '..' || /^[a-z]:/i.test(decoded) ||
          /[/\\\x00-\x1f\x7f]/.test(decoded)) return null;
      const next = decoded.replace(/%([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
      if (next === decoded) break;
      decoded = next;
    }
  }
  try { return parts.map(encodeURIComponent).join('/'); }
  catch { return null; } // Malformed UTF-16 cannot identify a file on the printer.
}

export function createGcodeIdentity({ url, fetcher, timeout, now, sourceSizeBytes }) {
  let entry;

  function clear() {
    entry?.controller?.abort();
    entry = undefined;
  }

  async function hashFile(file, size, signal) {
    const response = await fetcher(new URL('/server/files/gcodes/' + file, url), {
      method: 'GET', redirect: 'error', signal,
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new Error('G-code unavailable');
    }
    const hash = createHash('sha256');
    let received = 0;
    for await (const chunk of response.body) {
      received += chunk.byteLength;
      if (received > size) throw new Error('G-code changed size');
      hash.update(chunk);
    }
    if (received !== size) throw new Error('Incomplete G-code');
    return hash.digest('hex');
  }

  function startDownload(candidate, file, size) {
    candidate.controller = new AbortController();
    const signal = AbortSignal.any([candidate.controller.signal, AbortSignal.timeout(120000)]);
    void hashFile(file, size, signal).then(digest => {
      // A cancelled request can still finish. Its digest belongs only to this
      // exact metadata entry and can never populate a newer job's entry.
      candidate.digest = digest;
    }).catch(() => {
      candidate.retryAt = now() + 30000;
    }).finally(() => { candidate.controller = null; });
  }

  async function resolve(stats) {
    const filename = stats?.filename;
    const file = ['printing', 'paused', 'complete'].includes(stats?.state) && safeFilePath(filename);
    if (!file) { clear(); return null; }
    if (entry && entry.filename !== filename) clear();

    // Verify the current metadata before returning any cached digest, including
    // the first result after a background download. Replacements invalidate it.
    try {
      const query = new URLSearchParams({ filename });
      const response = await fetcher(new URL('/server/files/metadata?' + query, url), {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok) { await response.body?.cancel(); clear(); return null; }
      const { result } = await response.json();
      if (!result || (result.filename != null && result.filename !== filename) ||
          !Number.isSafeInteger(result.size) || result.size <= 0 || !Number.isFinite(result.modified) ||
          (Number.isSafeInteger(sourceSizeBytes) && sourceSizeBytes !== result.size)) {
        clear();
        return null;
      }
      const key = JSON.stringify([filename, result.size, result.modified, result.uuid, result.job_id, result.print_start_time]);
      if (entry?.key !== key) {
        clear();
        entry = { filename, key, digest: null, controller: null, retryAt: 0 };
      }
      if (!entry.digest && !entry.controller && now() >= entry.retryAt) startDownload(entry, file, result.size);
      return entry.digest;
    } catch {
      clear();
      return null;
    }
  }

  return { resolve, clear };
}
