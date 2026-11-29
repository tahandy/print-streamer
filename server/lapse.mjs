import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

const sessionPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const isLayer = layer => Number.isSafeInteger(layer) && layer >= 0;
const freshRecord = () => ({
  version: 1, session: null, revision: 0, filePath: null, historyId: null,
  terminal: null, lastElapsed: null, frames: [],
});

async function atomicWrite(destination, value) {
  const temp = destination + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, value, { flag: 'wx', flush: true });
    await rename(temp, destination);
  } finally { await rm(temp, { force: true }); }
}

export function createLayerLapse({ directory, printerStatus, camera, pollMs = 1000, now = Date.now }) {
  const root = resolve(directory);
  const manifestPath = join(root, 'history.json');
  let record = freshRecord(), loaded, state = 'waiting', recentElapsed = null;
  let enabled = false, closed = false, generation = 0, timer, worker, capture;
  const continuityMs = Math.max(10000, 4 * pollMs);
  const finalWindowMs = 10000;
  let uncertain = true, lastObservation, lastActive, finalShot;

  function forgetContinuity() {
    uncertain = true;
    lastActive = undefined;
    finalShot = undefined;
    lastObservation = undefined;
  }

  function sessionDirectory(session) {
    if (!sessionPattern.test(session)) throw new Error('Invalid layer-lapse session.');
    const path = resolve(root, 'frames-' + session);
    if (!path.startsWith(root + sep)) throw new Error('Invalid frame directory.');
    return path;
  }

  async function pruneSessions(keep) {
    for (const item of await readdir(root, { withFileTypes: true })) {
      if (item.isSymbolicLink() || !item.isDirectory() || !item.name.startsWith('frames-')) continue;
      const id = item.name.slice(7);
      if (sessionPattern.test(id) && id.toLowerCase() !== keep.toLowerCase()) {
        await rm(sessionDirectory(id), { force: true, recursive: true });
      }
    }
  }

  async function loadRecord() {
    try {
      const stored = JSON.parse(await readFile(manifestPath, 'utf8'));
      if (stored.version !== 1 || !sessionPattern.test(stored.session) ||
          !Number.isSafeInteger(stored.revision) || !Array.isArray(stored.frames) ||
          !stored.frames.every((frame, i) => frame.id === i + 1 &&
            (frame.kind === 'layer' ? isLayer(frame.layer) : frame.kind === 'final' && (frame.layer === null || isLayer(frame.layer))))) {
        throw new Error('Invalid layer-lapse manifest.');
      }
      record = stored;
      recentElapsed = stored.lastElapsed;
      state = stored.terminal === 'standby' ? 'waiting' : stored.terminal || 'waiting';
      // Recovery after a process stopped between a manifest swap and cleanup.
      await pruneSessions(record.session);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }

  function ready() {
    loaded ??= loadRecord().catch(error => { loaded = undefined; throw error; });
    return loaded;
  }

  async function save(next) {
    next.revision = record.revision + 1;
    await mkdir(root, { recursive: true });
    await atomicWrite(manifestPath, JSON.stringify(next));
    record = next;
  }

  async function begin(job) {
    const next = { ...freshRecord(), session: randomUUID(), historyId: job.sessionId || null,
      filePath: job.filePath || job.name || null, lastElapsed: job.elapsedSeconds ?? null };
    await mkdir(sessionDirectory(next.session), { recursive: true });
    await save(next);
    recentElapsed = next.lastElapsed;
    // A crash between the manifest swap and cleanup can leave more than one
    // stale directory. Only remove our UUID session directories after commit.
    await pruneSessions(next.session);
  }

  function matches(job) {
    if (!record.session || !job) return false;
    if (job.filePath && record.filePath && job.filePath !== record.filePath) return false;
    if (job.sessionId && record.historyId) return job.sessionId === record.historyId;
    const path = job.filePath || job.name;
    return Boolean(path && path === record.filePath);
  }

  function newRun(job) {
    if (!matches(job) || record.terminal) return true;
    if (job.sessionId && record.historyId) return false;
    // History can be unavailable after a reconnect. A reset of the measured
    // print time distinguishes a new run of the same file in that case.
    if (Number.isFinite(recentElapsed) && Number.isFinite(job.elapsedSeconds)) {
      return job.elapsedSeconds + 2 < recentElapsed;
    }
    return isLayer(job.currentLayer) && isLayer(record.frames.at(-1)?.layer) &&
      job.currentLayer < record.frames.at(-1).layer;
  }

  async function captureFrame(job, kind, epoch, deadline = Infinity) {
    capture = new AbortController();
    let bytes;
    try { bytes = await camera.nextFrame({ signal: capture.signal }); }
    catch { return; }
    finally { capture = undefined; }
    if (epoch !== generation || now() > deadline) return;
    const capturedAt = new Date(now()).toISOString();
    // A reconnect or slow camera can span an entire layer or even a new job.
    // Only label the image when the observations on either side agree.
    const after = await printerStatus();
    if (epoch !== generation) return;
    if (!after?.connected) { forgetContinuity(); state = 'offline'; return; }
    if (now() > deadline || !matches(after.job) ||
        after.job.state !== job.state || (job.sessionId && after.job.sessionId && job.sessionId !== after.job.sessionId) ||
        (kind === 'layer' && (after.job.currentLayer !== job.currentLayer || newRun(after.job)))) return;
    let layer = isLayer(job.currentLayer) ? job.currentLayer : null;
    const lastLayer = record.frames.at(-1)?.layer;
    if (kind === 'final' && isLayer(lastLayer)) layer = Math.max(lastLayer, layer ?? 0);
    const frame = { id: record.frames.length + 1, kind, layer, capturedAt };
    const file = join(sessionDirectory(record.session), frame.id + '.jpg');
    await atomicWrite(file, bytes);
    await save({ ...record, terminal: kind === 'final' ? 'complete' : null,
      lastElapsed: after.job.elapsedSeconds ?? recentElapsed, frames: [...record.frames, frame] });
    return true;
  }

  async function poll(epoch) {
    const snapshot = await printerStatus();
    if (epoch !== generation) return;
    if (!snapshot?.connected) { forgetContinuity(); state = 'offline'; return; }
    const at = now();
    if (lastObservation != null && (at < lastObservation || at - lastObservation > continuityMs)) forgetContinuity();
    lastObservation = at;
    const job = snapshot.job;
    if (!job) { forgetContinuity(); state = 'waiting'; return; }
    if (job.state === 'printing' || job.state === 'paused') {
      if (!job.sessionId && !job.filePath && !job.name) { forgetContinuity(); state = 'waiting'; return; }
      // After a gap, a matching filename alone cannot identify a previously
      // confirmed run. Keep its frames until Moonraker corroborates the job.
      if (uncertain && record.historyId && !job.sessionId && !record.terminal && matches(job)) {
        state = 'waiting';
        return;
      }
      if (newRun(job)) await begin(job);
      else if (job.sessionId && !record.historyId) await save({ ...record, historyId: job.sessionId });
      if (epoch !== generation) return;
      uncertain = false;
      lastActive = { session: record.session, at };
      finalShot = undefined;
      if (Number.isFinite(job.elapsedSeconds)) recentElapsed = job.elapsedSeconds;
      state = job.state === 'paused' ? 'paused' : 'recording';
      const previous = record.frames.at(-1)?.layer;
      if (job.state === 'printing' && isLayer(job.currentLayer) &&
          (!isLayer(previous) || job.currentLayer > previous)) await captureFrame(job, 'layer', epoch);
      return;
    }
    if (job.state === 'complete') {
      state = 'complete';
      if (!matches(job)) { forgetContinuity(); return; }
      if (uncertain && record.historyId && !job.sessionId) return;
      if (!record.terminal) {
        // Close the persisted run before capture. A process restart while the
        // printer still says "complete" must not photograph a much later bed.
        const fresh = lastActive?.session === record.session && at - lastActive.at <= continuityMs;
        await save({ ...record, terminal: 'complete', lastElapsed: recentElapsed });
        if (fresh && epoch === generation) finalShot = { session: record.session, deadline: at + finalWindowMs };
      }
      lastActive = undefined;
      if (finalShot?.session === record.session) {
        if (at > finalShot.deadline || await captureFrame(job, 'final', epoch, finalShot.deadline)) finalShot = undefined;
      }
      return;
    }
    forgetContinuity();
    if (['standby', 'cancelled', 'error'].includes(job.state)) {
      const unidentified = !job.sessionId && !job.filePath && !job.name;
      if (record.session && !record.terminal && (job.state === 'standby' || unidentified || matches(job))) {
        await save({ ...record, terminal: job.state, lastElapsed: recentElapsed });
      }
      state = job.state === 'standby' ? (record.terminal === 'standby' ? 'waiting' : record.terminal || 'waiting') : job.state;
    } else state = 'waiting';
  }

  function schedule(delay) {
    if (!enabled || closed || timer || worker) return;
    timer = setTimeout(() => {
      timer = undefined;
      const epoch = generation;
      worker = poll(epoch).catch(() => {
        if (epoch === generation) { forgetContinuity(); state = 'error'; }
      }).finally(() => {
        worker = undefined;
        schedule(pollMs);
      });
    }, delay);
    timer.unref?.();
  }

  async function enable(value) {
    value = Boolean(value);
    if (closed) return;
    if (enabled !== value) {
      enabled = value;
      generation++;
      forgetContinuity();
      clearTimeout(timer);
      timer = undefined;
      capture?.abort();
    }
    if (!enabled) { await worker; return; }
    await ready();
    schedule(0);
  }

  return {
    enable,
    async close() {
      closed = true;
      enabled = false;
      generation++;
      forgetContinuity();
      clearTimeout(timer);
      capture?.abort();
      await worker;
    },
    async getManifest() {
      await ready();
      return { session: record.session, revision: record.revision, state: enabled ? state : 'disabled', frames: record.frames };
    },
    async getFrame(session, id) {
      await ready();
      if (session !== record.session || !sessionPattern.test(session) || !Number.isSafeInteger(id) ||
          id < 1 || record.frames[id - 1]?.id !== id) return null;
      try { return await readFile(join(sessionDirectory(session), id + '.jpg')); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    },
  };
}
