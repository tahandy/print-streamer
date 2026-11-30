import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { ModelConversionError } from './print-models.mjs';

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

export function createGcodeIdentity({ url, fetcher, timeout, now, models, lifetime }) {
  let entry;
  let verifiedMetadata = false;

  function clear() {
    entry?.controller?.abort();
    entry = undefined;
    verifiedMetadata = false;
  }

  async function hashFile(file, size, signal, destination) {
    const response = await fetcher(new URL('server/files/gcodes/' + file, url), {
      method: 'GET', redirect: 'error', signal,
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new Error('G-code unavailable');
    }
    const hash = createHash('sha256');
    let received = 0;
    async function* chunks() {
      for await (const chunk of response.body) {
        received += chunk.byteLength;
        if (received > size) throw new Error('G-code changed size');
        hash.update(chunk);
        yield chunk;
      }
    }
    if (destination) await pipeline(chunks(), createWriteStream(destination), {signal});
    else for await (const _ of chunks()) { /* Verification without model storage. */ }
    if (received !== size) throw new Error('Incomplete G-code');
    return hash.digest('hex');
  }

  function startDownload(candidate, file, size) {
    candidate.controller = new AbortController();
    const signal = lifetime ? AbortSignal.any([candidate.controller.signal, lifetime]) : candidate.controller.signal;
    const download = destination => hashFile(file, size, AbortSignal.any([signal, AbortSignal.timeout(120000)]), destination);
    candidate.model = {state:'preparing', message:'Downloading print G-code…'};
    const verified = hash => {
      candidate.digest = hash;
      candidate.model = {state:'preparing', message:'Building print model…'};
    };
    const task = models ? models.prepare(candidate.filename, download, signal, verified) : download().then(verified);
    void task.then(baseUrl => {
      candidate.done = true;
      candidate.model = {state:'ready', baseUrl};
    }).catch(error => {
      if (error instanceof ModelConversionError) {
        candidate.done = true;
        candidate.model = {state:'unavailable', message:error.message};
      } else {
        candidate.model = {state:'unavailable', message:'Print model unavailable. Retrying…'};
        candidate.retryAt = now() + 30000;
      }
    }).finally(() => { candidate.controller = null; });
  }

  async function resolve(stats) {
    verifiedMetadata = false;
    const filename = stats?.filename;
    const file = ['printing', 'paused', 'complete'].includes(stats?.state) && safeFilePath(filename);
    if (!file) { clear(); return null; }
    if (entry && entry.filename !== filename) clear();

    // Verify the current metadata before returning any cached digest, including
    // the first result after a background download. Replacements invalidate it.
    try {
      const query = new URLSearchParams({ filename });
      const response = await fetcher(new URL('server/files/metadata?' + query, url), {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeout),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status < 500) clear();
        return null;
      }
      const { result } = await response.json();
      if (!result || (result.filename != null && result.filename !== filename) ||
          !Number.isSafeInteger(result.size) || result.size <= 0 || !Number.isFinite(result.modified)) {
        clear();
        return null;
      }
      const key = JSON.stringify([filename, result.size, result.modified, result.uuid, result.job_id, result.print_start_time]);
      if (entry?.key !== key) {
        clear();
        entry = { filename, key, digest: null, controller: null, retryAt: 0 };
      }
      verifiedMetadata = true;
      if (result.size > 256 * 1024 * 1024) {
        entry.model = {state:'unavailable', message:'G-code exceeds the 256 MiB model limit.'};
      } else if (!entry.done && !entry.controller && now() >= entry.retryAt) startDownload(entry, file, result.size);
      return entry.digest;
    } catch {
      // Keep the bytes across transport failures. The digest and model stay
      // private until a successful metadata read confirms the same revision.
      return null;
    }
  }

  return { resolve, clear, model: () => (verifiedMetadata && entry?.model) || {state:'unavailable', message:'Waiting for print file metadata…'} };
}
