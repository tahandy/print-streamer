import assert from 'node:assert/strict';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCameraRelay } from './camera.mjs';
import { createLayerLapse } from './lapse.mjs';

function jpeg(n) { return Buffer.from([255, 216, 1, n, 255, 217]); }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(check, message = 'Recorder did not reach expected state') {
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await sleep(5);
  }
  assert.fail(message);
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'layer-lapse-'));
  const f = { directory, cameras: 0, connected: true,
    job: { name: 'dragon.gcode', filePath: 'folder/dragon.gcode', sessionId: 'moonraker:job-1',
      state: 'printing', currentLayer: 3, elapsedSeconds: 20 },
  };
  const camera = { nextFrame: options => f.nextFrame(options) };
  f.nextFrame = async () => jpeg(++f.cameras);
  f.start = () => {
    f.recorder = createLayerLapse({ directory, camera, pollMs: 8, now: () => f.time ?? Date.now(),
      printerStatus: async () => ({ connected: f.connected, job: { ...f.job } }),
    });
    return f.recorder;
  };
  f.start();
  f.wait = (predicate, message) => waitFor(async () => {
    const manifest = await f.recorder.getManifest();
    return predicate(manifest) && manifest;
  }, message);
  t.after(async () => { await f.recorder.close(); await rm(directory, { recursive: true, force: true }); });
  return f;
}

test('records the observed layers without viewers, skips gaps and stale reads, and retains one final frame', async t => {
  const f = await fixture(t);
  const recorder = f.recorder;
  assert.equal((await recorder.getManifest()).state, 'disabled');
  await Promise.all([recorder.enable(true), recorder.enable(true)]);
  const first = await f.wait(m => m.frames.length === 1);
  assert.deepEqual(await recorder.getFrame(first.session, 1), jpeg(1));
  assert.equal(first.frames[0].layer, 3);
  await sleep(35);
  assert.equal(f.cameras, 1);
  f.job.currentLayer = null;
  await sleep(25);
  assert.equal(f.cameras, 1);
  f.job.currentLayer = 5;
  f.job.state = 'paused';
  await f.wait(m => m.state === 'paused');
  f.job.state = 'printing';
  f.connected = false;
  await f.wait(m => m.state === 'offline');
  assert.equal(f.cameras, 1);
  f.connected = true;
  f.job.currentLayer = 9;
  await f.wait(m => m.frames.length === 2);
  f.job.currentLayer = 8;
  await sleep(25);
  assert.equal(f.cameras, 2);
  f.job.currentLayer = 9;
  f.job.state = 'complete';
  const done = await f.wait(m => m.frames.length === 3);
  assert.deepEqual(done.frames.map(frame => [frame.id, frame.kind, frame.layer]), [[1, 'layer', 3], [2, 'layer', 9], [3, 'final', 9]]);
  assert.equal(done.state, 'complete');
  await sleep(30);
  assert.equal(f.cameras, 3);
  f.job.state = 'standby';
  f.job.sessionId = null;
  assert.deepEqual(await recorder.getFrame(done.session, 3), jpeg(3));
  f.job.state = 'printing';
  f.job.sessionId = 'moonraker:job-2';
  f.job.currentLayer = 1;
  const next = await f.wait(m => m.session !== done.session && m.frames.length === 1);
  assert.equal(next.frames[0].layer, 1);
  assert.equal(await recorder.getFrame(done.session, 1), null);
  assert.equal(await recorder.getFrame('../private', 1), null);
  assert.equal(await recorder.getFrame(next.session, -1), null);
});

test('reopens a saved session, resumes without duplication, and retains a cancellation until another run', async t => {
  const f = await fixture(t);
  f.job.sessionId = null;
  await f.recorder.enable(true);
  const first = await f.wait(m => m.frames.length === 1);
  f.job.sessionId = 'history:000123';
  await sleep(35);
  await f.recorder.close();
  f.start();
  assert.deepEqual(await f.recorder.getFrame(first.session, 1), jpeg(1));
  await f.recorder.enable(true);
  await f.wait(m => m.state === 'recording');
  assert.equal(f.cameras, 1);
  f.job.currentLayer = 4;
  await f.wait(m => m.frames.length === 2);
  await f.recorder.enable(false);
  f.job.currentLayer = 6;
  await sleep(30);
  assert.equal(f.cameras, 2);
  await f.recorder.enable(true);
  await f.wait(m => m.frames.length === 3);
  f.job.state = 'cancelled';
  const ended = await f.wait(m => m.state === 'cancelled');
  assert.equal(ended.session, first.session);
  assert.deepEqual(ended.frames.map(frame => frame.layer), [3, 4, 6]);
  f.job.state = 'printing';
  f.job.sessionId = null;
  f.job.currentLayer = 1;
  f.job.elapsedSeconds = 0;
  await f.wait(m => m.session !== first.session && m.frames.length === 1);
});

test('discards an in-flight JPEG spanning a layer transition and cancels a pending shot on disable', async t => {
  const f = await fixture(t);
  let deliver, signal;
  f.nextFrame = options => new Promise((resolve, reject) => {
    signal = options.signal;
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    deliver = resolve;
  });
  await f.recorder.enable(true);
  await waitFor(() => deliver);
  f.job.currentLayer = 5;
  const release = deliver;
  deliver = undefined;
  release(jpeg(3));
  await waitFor(() => deliver);
  deliver(jpeg(5));
  const first = await f.wait(m => m.frames.length === 1);
  assert.deepEqual(first.frames.map(frame => frame.layer), [5]);
  assert.deepEqual(await f.recorder.getFrame(first.session, 1), jpeg(5));
  f.job.currentLayer = 6;
  deliver = undefined;
  await waitFor(() => deliver);
  await f.recorder.enable(false);
  assert.equal(signal.aborted, true);
  assert.equal((await f.recorder.getManifest()).frames.length, 1);
});

test('a stored confirmed run waits for history corroboration after restart or a disconnect', async t => {
  const f = await fixture(t);
  await f.recorder.enable(true);
  const first = await f.wait(m => m.frames.length === 1);
  await f.recorder.close();
  f.start();
  f.job.sessionId = null;
  f.job.currentLayer = 5;
  await f.recorder.enable(true);
  await sleep(45);
  assert.equal((await f.recorder.getManifest()).state, 'waiting');
  assert.equal(f.cameras, 1);
  f.job.sessionId = 'moonraker:job-1';
  await f.wait(m => m.session === first.session && m.frames.length === 2);
  f.connected = false;
  await f.wait(m => m.state === 'offline');
  f.job.sessionId = null;
  f.job.currentLayer = 6;
  f.connected = true;
  await f.wait(m => m.state === 'waiting');
  assert.equal(f.cameras, 2);
  f.job.sessionId = 'moonraker:job-2';
  await f.wait(m => m.session !== first.session && m.frames.length === 1);
});

test('a missed completion JPEG cannot capture a cleared bed later or after a restart', async t => {
  const f = await fixture(t);
  f.time = Date.now();
  await f.recorder.enable(true);
  await f.wait(m => m.frames.length === 1);
  f.nextFrame = async () => { f.cameras++; throw new Error('camera offline'); };
  f.job.state = 'complete';
  await waitFor(() => f.cameras >= 2);
  f.time += 60000;
  f.nextFrame = async () => jpeg(++f.cameras);
  await sleep(35);
  assert.equal((await f.recorder.getManifest()).frames.length, 1);
  await f.recorder.close();
  f.start();
  await f.recorder.enable(true);
  const attempts = f.cameras;
  await sleep(35);
  assert.equal((await f.recorder.getManifest()).state, 'complete');
  assert.equal((await f.recorder.getManifest()).frames.length, 1);
  assert.equal(f.cameras, attempts);
});

test('recovery prunes abandoned frame directories and preserves the current session, unrelated files and links', async t => {
  const f = await fixture(t);
  await f.recorder.enable(true);
  const first = await f.wait(m => m.frames.length === 1);
  await f.recorder.close();
  const abandoned = join(f.directory, 'frames-00000000-0000-4000-8000-000000000001');
  const unrelated = join(f.directory, 'frames-private');
  const link = join(f.directory, 'frames-00000000-0000-4000-8000-000000000002');
  await mkdir(abandoned);
  await writeFile(join(abandoned, '1.jpg'), jpeg(6));
  await mkdir(unrelated);
  await writeFile(join(unrelated, 'keep.txt'), 'keep');
  let linked = false;
  try { await symlink(unrelated, link, 'junction'); linked = true; }
  catch (error) { if (error.code !== 'EPERM') throw error; }
  f.start();
  const reopened = await f.recorder.getManifest();
  assert.equal(reopened.session, first.session);
  assert.deepEqual(await f.recorder.getFrame(first.session, 1), jpeg(1));
  await assert.rejects(lstat(abandoned), { code: 'ENOENT' });
  assert.equal(await readFile(join(unrelated, 'keep.txt'), 'utf8'), 'keep');
  if (linked) assert.equal((await lstat(link)).isSymbolicLink(), true);
});

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function stop(server) {
  const end = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await end;
}

test('a layer capture and live viewers share one camera connection and handle split JPEG boundaries', async t => {
  let connections = 0, sequence = 0;
  const webcam = http.createServer((_req, res) => {
    connections++;
    res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=shot' });
    res.write('--shot\r\n');
    const timer = setInterval(() => {
      // A truncated JPEG is sent before each valid frame. It must never be captured.
      res.write('Content-Type: image/jpeg\r\n\r\nincomplete\r\n--shot\r\n');
      res.write('Content-Type: image/jpeg\r\nContent-Length: 6\r\n\r\n');
      res.write(jpeg(++sequence));
      res.write('\r\n--sh');
      setImmediate(() => res.write('ot\r\n'));
    }, 15);
    res.on('close', () => clearInterval(timer));
  });
  const relay = createCameraRelay(await listen(webcam), 1500);
  const proxy = http.createServer((_req, res) => relay.add(res));
  const local = await listen(proxy);
  const view = new AbortController();
  t.after(async () => { view.abort(); relay.close(); await stop(proxy); await stop(webcam); });
  const live = await fetch(local, { signal: view.signal });
  assert.equal(live.status, 200);
  const [a, b] = await Promise.all([relay.nextFrame(), relay.nextFrame()]);
  assert.equal(a.length, 6);
  assert.deepEqual(a, jpeg(a[3]));
  assert.deepEqual(a, b);
  assert.equal(connections, 1);
});
