import { randomUUID } from 'node:crypto';
import { RequestError } from './store.mjs';
import { connectionAddress } from './connections.mjs';

export async function testMoonraker(value, signal, { fetcher = fetch, timeout = 5000 } = {}) {
  const url = new URL('server/info', connectionAddress(value, true));
  const deadline = AbortSignal.timeout(timeout);
  const invalid = 'This address did not return Moonraker server information.';
  try {
    const response = await fetcher(url, {
      headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.any([signal, deadline]),
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) throw new RequestError(502, 'Moonraker denied read access.');
      throw new RequestError(502, response.ok ? invalid : 'The server returned HTTP ' + response.status + '.');
    }
    const { result } = await response.json().catch(() => ({})) ?? {};
    if (typeof result?.moonraker_version !== 'string' || !result.moonraker_version.trim()) {
      throw new RequestError(502, invalid);
    }
    return { version: result.moonraker_version, klippyState: typeof result.klippy_state === 'string' ? result.klippy_state : null };
  } catch (error) {
    if (deadline.aborted) throw new RequestError(504, 'Moonraker timed out. Check the address and try again.');
    if (error instanceof RequestError) throw error;
    throw new RequestError(502, 'Could not reach Moonraker. Check the address and port.');
  }
}

// The browser loads MJPEG through an <img>. Keep the candidate URL (which
// can include credentials) on the server and issue a single-use image path.
export function createCameraPreviews() {
  const pending = new Map();
  return {
    issue(value) {
      const url = connectionAddress(value, false);
      const id = randomUUID();
      const timer = setTimeout(() => pending.delete(id), 30000);
      timer.unref();
      pending.set(id, { url, timer });
      return '/api/connections/test/camera/' + id;
    },
    take(id) {
      const entry = pending.get(id);
      if (!entry) throw new RequestError(404, 'Camera preview expired. Test the connection again.');
      clearTimeout(entry.timer);
      pending.delete(id);
      return entry.url;
    },
    close() {
      for (const { timer } of pending.values()) clearTimeout(timer);
      pending.clear();
    },
  };
}
