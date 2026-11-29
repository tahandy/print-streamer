import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWrite, RequestError } from './store.mjs';

export function connectionAddress(value, printer) {
  const label = printer ? 'Moonraker' : 'camera';
  const text = typeof value === 'string' ? value.trim() : '';
  let url;
  try { url = new URL(text); } catch { /* Report the field below. */ }
  if (!url || !/^https?:\/\//i.test(text) || /[\s\\]/u.test(text) || text.length > 8192) {
    throw new RequestError(400, 'Enter a full HTTP or HTTPS URL for the ' + label + ' address.');
  }
  if (url.hash || (printer && (url.username || url.password || url.search))) {
    throw new RequestError(400, printer
      ? 'Use a Moonraker base URL without credentials, a query, or a fragment.'
      : 'Remove the fragment from the camera stream URL.');
  }
  if (printer && !url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}

export function createConnections(directory, defaults, onChange) {
  const path = join(directory, 'connections.json');
  let current;
  try {
    current = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    current = { ...defaults, revision: 0, cameraRevision: 0, printerRevision: 0 };
  }
  current.moonrakerUrl = connectionAddress(current.moonrakerUrl, true);
  current.cameraUrl = connectionAddress(current.cameraUrl, false);
  let pending = Promise.resolve();

  async function save(input) {
    if (input.revision !== current.revision) {
      throw new RequestError(409, 'Connections changed in another editor. Reload the addresses to continue.');
    }
    const moonrakerUrl = connectionAddress(input.moonrakerUrl, true);
    const cameraUrl = connectionAddress(input.cameraUrl, false);
    const revision = current.revision + 1;
    if (moonrakerUrl === current.moonrakerUrl && cameraUrl === current.cameraUrl) return current;
    const next = { revision, moonrakerUrl, cameraUrl,
      cameraRevision: cameraUrl === current.cameraUrl ? current.cameraRevision : revision,
      printerRevision: moonrakerUrl === current.moonrakerUrl ? current.printerRevision : revision };
    await mkdir(directory, { recursive: true });
    await atomicWrite(path, JSON.stringify(next, null, 2));
    const previous = current;
    current = next;
    onChange(next, previous);
    return current;
  }

  return {
    get current() { return current; },
    save(input) {
      const result = pending.then(() => save(input));
      pending = result.catch(() => {});
      return result;
    },
  };
}
