import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { createApp } from './index.mjs';
import { createPrinterStatus, normalizePrinter } from './printer.mjs';

async function start(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function close(server) {
  if (!server.listening) return;
  const done = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await done;
}

async function app(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'print-streamer-test-'));
  const dataDir = join(root, 'data');
  const distDir = join(root, 'dist');
  await mkdir(distDir);
  await writeFile(join(distDir, 'index.html'), '<title>Scene</title>');
  const config = { dataDir, distDir, ...options };
  const server = createApp(config);
  const url = await start(server);
  t.after(async () => {
    await close(server);
    await rm(root, { force: true, recursive: true });
  });
  return { server, url, config, api: (path, options) => fetch(url + path, options) };
}

const write = (method, value, headers = {}) => ({
  method, headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(value),
});

test('drafts and published revisions stay independent and survive restart', async t => {
  const { api, server, config } = await app(t);
  const scene = { name: 'Live scene', widgets: [{ type: 'model' }] };
  assert.deepEqual(await (await api('/api/published')).json(), { scene: null, revision: 0 });
  assert.equal((await api('/api/published', write('POST', { revision: 0 }))).status, 409);
  const race = await Promise.all([
    api('/api/draft', write('PUT', { revision: 0, scene })),
    api('/api/draft', write('PUT', { revision: 0, scene })),
  ]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  assert.equal((await (await api('/api/published')).json()).scene, null);
  assert.equal((await api('/api/published', write('POST', { revision: 0 }))).status, 409);
  assert.deepEqual(await (await api('/api/published', write('POST', { revision: 1 }))).json(), { revision: 1, scene });
  const first = await api('/api/published');
  const check = await api('/api/published', { headers: { 'If-None-Match': first.headers.get('etag') } });
  assert.equal(check.status, 304);
  assert.equal(await check.text(), '');
  assert.deepEqual(await (await api('/api/draft', write('PUT', { revision: 1, scene: { name: 'Private edit' } }))).json(), {
    revision: 2, scene: { name: 'Private edit' },
  });
  await close(server);
  const reopened = createApp(config);
  const url = await start(reopened);
  try {
    assert.deepEqual(await (await fetch(url + '/api/published')).json(), { revision: 1, scene });
    assert.equal((await (await fetch(url + '/api/draft')).json()).scene.name, 'Private edit');
    assert.equal(JSON.parse(await readFile(join(config.dataDir, 'published.json'), 'utf8')).revision, 1);
  } finally { await close(reopened); }
});

test('LAN readers get only the published scene and local writes require same origin', async t => {
  const { api, url } = await app(t);
  // Browser-compatible fetch controls Host itself. Use an HTTP client to
  // simulate opening the origin under its LAN address from this test host.
  function viaLan(path, method = 'GET') {
    return new Promise((resolve, reject) => {
      const req = http.request(url + path, { method, headers: { Host: '192.168.1.42:4173' } }, res => {
        res.resume();
        resolve(res);
      });
      req.on('error', reject);
      req.end();
    });
  }
  assert.equal((await viaLan('/api/published')).statusCode, 200);
  assert.equal((await viaLan('/live')).statusCode, 200);
  assert.equal((await viaLan('/')).headers.location, '/live');
  for (const path of ['/api/draft', '/api/connections', '/preview', '/editor']) {
    assert.equal((await viaLan(path)).statusCode, 403);
  }
  assert.equal((await viaLan('/api/published', 'POST')).statusCode, 403);
  assert.equal((await viaLan('/api/connections', 'PUT')).statusCode, 403);
  for (const path of ['/api/connections/test/moonraker', '/api/connections/test/camera']) {
    assert.equal((await viaLan(path, 'POST')).statusCode, 403);
    assert.equal((await api(path, write('POST', {}, { Origin: 'http://example.com' }))).status, 403);
  }
  assert.equal((await viaLan('/api/connections/test/camera/unused')).statusCode, 403);
  assert.equal((await api('/api/connections', write('PUT', {}, { Origin: 'http://example.com' }))).status, 403);
  assert.equal((await api('/api/draft', write('PUT', { revision: 0, scene: {} }, { Origin: 'http://example.com' }))).status, 403);
  assert.equal((await api('/api/draft', write('PUT', { revision: 0, scene: [] }))).status, 400);
  assert.equal((await api('/api/draft', { method: 'PUT', body: 'bad' })).status, 415);
  assert.equal((await api('/api/draft', { method: 'DELETE' })).status, 405);
  assert.equal((await api('/api/unconfigured')).status, 404);
  assert.equal((await api('/%2e%2e%2fserver%2findex.mjs')).status, 404);
});

test('the Docker live listener blocks editor access even when the peer and Host are loopback', async t => {
  const operatorServer = http.createServer();
  const { api } = await app(t, { operatorServer });
  t.after(() => close(operatorServer));
  const operatorUrl = await start(operatorServer);
  const operator = (path, options) => fetch(operatorUrl + path, options);
  const scene = { name: 'Docker scene' };

  assert.equal((await operator('/editor')).status, 200);
  assert.equal((await operator('/api/draft', write('PUT', { revision: 0, scene }, { Origin: operatorUrl }))).status, 200);
  assert.equal((await operator('/api/published', write('POST', { revision: 1 }, { Origin: operatorUrl }))).status, 200);
  assert.equal((await api('/live')).status, 200);
  assert.deepEqual(await (await api('/api/published')).json(), { revision: 1, scene });

  for (const path of ['/editor', '/preview', '/api/draft', '/api/connections', '/api/layer-lapse']) {
    assert.equal((await api(path)).status, 403);
  }
  assert.equal((await api('/api/published', write('POST', { revision: 1 }))).status, 403);
  assert.equal((await operator('/api/connections', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
});

test('a configured LAN Host can edit and publish through the Docker editor listener', async t => {
  const operatorServer = http.createServer();
  const editorLanHost = '192.168.1.42:4174';
  const { url: liveUrl, api } = await app(t, { operatorServer, editorLanHost });
  t.after(() => close(operatorServer));
  const operatorUrl = await start(operatorServer);
  const origin = 'http://' + editorLanHost;
  function request(url, path, { method = 'GET', headers, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request(url + path, { method, headers: { Host: editorLanHost, ...headers } }, res => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  const scene = { name: 'LAN editor scene' };
  assert.equal(await request(operatorUrl, '/editor'), 200);
  assert.equal(await request(operatorUrl, '/preview'), 200);
  assert.equal(await request(operatorUrl, '/editor', { headers: { Host: 'example.com:4174' } }), 403);
  assert.equal(await request(operatorUrl, '/api/draft', write('PUT', { revision: 0, scene }, { Origin: 'http://example.com' })), 403);
  assert.equal(await request(operatorUrl, '/api/draft', write('PUT', { revision: 0, scene }, { Origin: origin })), 200);
  assert.equal(await request(liveUrl, '/api/published', write('POST', { revision: 1 }, { Origin: origin })), 403);
  assert.equal(await request(operatorUrl, '/api/published', write('POST', { revision: 1 }, { Origin: origin })), 200);
  assert.deepEqual(await (await api('/api/published')).json(), { revision: 1, scene });
});

test('editor connections validate, switch the active feeds, and survive restart independently of scenes', async t => {
  const webcam = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'multipart/x-mixed-replace; boundary=frame');
    res.write('--frame\r\nContent-Type: image/jpeg\r\n\r\n' + req.url);
  });
  const host = await start(webcam);
  t.after(() => close(webcam));
  const fetcher = async url => {
    const prefix = url.pathname.split('/printer/')[0];
    const result = url.pathname.endsWith('/info') ? {hostname: prefix, state: 'ready'}
      : url.pathname.endsWith('/list') ? {objects: ['webhooks']}
      : {status: {webhooks: {state: 'ready'}}};
    return Response.json({result});
  };
  const { api, config, server } = await app(t, { cameraUrl: host + '/original', moonraker: {url: host + '/first/', fetcher} });
  const initial = {revision: 0, moonrakerUrl: host + '/first/', cameraUrl: host + '/original'};
  const settings = () => api('/api/connections').then(r => r.json());
  const change = body => api('/api/connections', write('PUT', body));
  assert.deepEqual(await settings(), initial);
  const oldCamera = await api('/api/camera');
  const reader = oldCamera.body.getReader();
  assert.match(Buffer.from((await reader.read()).value).toString(), /original/);
  assert.equal((await (await api('/api/printer-status')).json()).printer.name, '/first');

  for (const invalid of [{cameraUrl: 'file:///test'}, {moonrakerUrl: 'not a URL'}, {moonrakerUrl: host + '/?q=x'}]) {
    assert.equal((await change({...initial, ...invalid})).status, 400);
  }
  assert.deepEqual(await settings(), initial);
  const update = {...initial, moonrakerUrl: host + '/second', cameraUrl: host + '/webcam/?action=stream'};
  const saves = await Promise.all([change(update), change(update)]);
  assert.deepEqual(saves.map(r => r.status).sort(), [200, 409]);
  const expected = {...update, moonrakerUrl: host + '/second/', revision: 1};
  assert.deepEqual(await settings(), expected);
  await assert.rejects(reader.read());
  const head = await api('/api/camera', {method: 'HEAD'});
  assert.equal(head.headers.get('X-Camera-Revision'), '1');
  const updatedCamera = await api('/api/camera');
  const newReader = updatedCamera.body.getReader();
  assert.match(Buffer.from((await newReader.read()).value).toString(), /webcam\/\?action=stream/);
  await newReader.cancel();
  assert.equal((await (await api('/api/printer-status')).json()).printer.name, '/second');
  assert.deepEqual(await (await change(expected)).json(), expected);
  assert.deepEqual(await (await api('/api/published')).json(), {revision: 0, scene: null});
  assert.deepEqual(await (await api('/api/draft')).json(), {revision: 0, scene: null});
  await close(server);
  const restarted = createApp(config);
  const url = await start(restarted);
  try {
    assert.deepEqual(await (await fetch(url + '/api/connections')).json(), expected);
    assert.equal((await (await fetch(url + '/api/printer-status')).json()).printer.name, '/second');
  } finally { await close(restarted); }
});

test('Moonraker test checks the candidate service, including when Klipper is offline', async t => {
  const upstream = http.createServer((req, res) => {
    switch (req.url) {
      case '/candidate/server/info':
        res.writeHead(200, {'content-type': 'application/json'});
        res.end(JSON.stringify({result: {moonraker_version: 'v1-test', klippy_state: 'disconnected'}}));
        break;
      case '/denied/server/info': res.writeHead(401).end(); break;
      case '/hang/server/info': break;
      default: res.writeHead(200, {'content-type': 'application/json'}).end('{"result":{}}');
    }
  });
  const host = await start(upstream);
  t.after(() => close(upstream));
  const { api, config } = await app(t, {moonraker: {timeout: 350}});
  const initial = await (await api('/api/connections')).json();
  const check = url => api('/api/connections/test/moonraker', write('POST', {url}));
  const success = await check(host + '/candidate');
  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), {version: 'v1-test', klippyState: 'disconnected'});
  assert.equal((await check('file:///bad')).status, 400);
  assert.match((await (await check(host + '/denied')).json()).error, /denied/);
  assert.match((await (await check(host + '/other')).json()).error, /Moonraker server information/);
  assert.equal((await check(host + '/hang')).status, 504);
  assert.deepEqual(await (await api('/api/connections')).json(), initial);
  await assert.rejects(readFile(join(config.dataDir, 'connections.json')), {code: 'ENOENT'});
});

test('camera tests preview the unsaved feed and leave active viewers and settings intact', async t => {
  const paths = [];
  let signalClose;
  const candidateClosed = new Promise(resolve => { signalClose = resolve; });
  const webcam = http.createServer((req, res) => {
    paths.push(req.url);
    if (req.url === '/invalid') { res.end('not MJPEG'); return; }
    res.setHeader('Content-Type', 'multipart/x-mixed-replace; boundary=frame');
    const send = () => res.write('--frame\r\nContent-Type: image/jpeg\r\n\r\n' + req.url + '\r\n');
    send();
    const timer = setInterval(send, 30);
    res.once('close', () => {
      clearInterval(timer);
      if (req.url === '/candidate?stream=1') signalClose();
    });
  });
  const host = await start(webcam);
  t.after(() => close(webcam));
  const { api } = await app(t, { cameraUrl: host + '/saved' });
  const initial = await (await api('/api/connections')).json();
  const live = (await api('/api/camera')).body.getReader();
  const issue = url => api('/api/connections/test/camera', write('POST', {url}));
  const preview = async url => (await (await issue(url)).json()).previewUrl;
  const next = async reader => Buffer.from((await reader.read()).value).toString();
  try {
    assert.match(await next(live), /saved/);
    assert.equal((await issue('bad URL')).status, 400);
    const resource = await preview(host + '/candidate?stream=1');
    assert.doesNotMatch(resource, /candidate|stream=1/);
    assert.deepEqual(paths, ['/saved']);
    const reader = (await api(resource)).body.getReader();
    assert.match(await next(reader), /candidate\?stream=1/);
    assert.equal((await api(resource)).status, 404);
    await reader.cancel();
    await candidateClosed;
    assert.equal((await api(await preview(host + '/invalid'))).status, 502);
    const shared = (await api(await preview(initial.cameraUrl))).body.getReader();
    assert.match(await next(shared), /saved/);
    await shared.cancel();
    assert.equal(paths.filter(p => p === '/saved').length, 1);
    assert.match(await next(live), /saved/);
    assert.deepEqual(await (await api('/api/connections')).json(), initial);
  } finally { await live.cancel(); }
});

test('only changing the printer switches Layer-lapse away from the previous recording', async t => {
  const { api, config } = await app(t);
  const previous = '57fbd029-ec88-4150-b94a-287839d53f39';
  const history = join(config.dataDir, 'layer-lapse');
  await mkdir(history, { recursive: true });
  await writeFile(join(history, 'history.json'), JSON.stringify({
    version: 1, session: previous, revision: 3, frames: [{id: 1, kind: 'layer', layer: 1}],
  }));
  const manifest = () => api('/api/layer-lapse').then(r => r.json());
  const initial = await (await api('/api/connections')).json();
  assert.equal((await manifest()).sessionId, previous);
  const saved = await (await api('/api/connections', write('PUT', {...initial, cameraUrl: 'http://camera.test/stream'}))).json();
  assert.equal((await manifest()).sessionId, previous);
  assert.equal((await api('/api/connections', write('PUT', {...saved, moonrakerUrl: 'http://printer.test/'}))).status, 200);
  assert.deepEqual((await manifest()).frames, []);
  assert.equal((await api('/api/layer-lapse/frames/' + previous + '/1.jpg')).status, 404);
  assert.equal(JSON.parse(await readFile(join(history, 'history.json'))).session, previous);
});

test('interrupted or invalid camera responds promptly with 502', async t => {
  const delayed = http.createServer((_request, _response) => {});
  const upstream = await start(delayed);
  const { api } = await app(t, { cameraUrl: upstream + '/?action=stream', cameraTimeout: 100 });
  try {
    assert.equal((await api('/api/camera')).status, 502);
    delayed.removeAllListeners('request');
    delayed.on('request', (_request, response) => response.end('wrong format'));
    assert.equal((await api('/api/camera')).status, 502);
  } finally { await close(delayed); }
});

test('the camera probe reports an established relay dropping and reopening at the same URL', async t => {
  let upstreamResponse;
  const webcam = http.createServer((_req, res) => {
    upstreamResponse = res;
    res.writeHead(200, {'Content-Type': 'multipart/x-mixed-replace; boundary=frame'});
    res.write('--frame\r\nContent-Type: image/jpeg\r\n\r\nframe data');
  });
  const host = await start(webcam);
  t.after(() => close(webcam));
  const { api } = await app(t, { cameraUrl: host });
  const probe = () => api('/api/camera', {method: 'HEAD'}).then(res => res.headers);
  const initial = await probe();
  const revision = initial.get('x-camera-stream-revision');
  assert.ok(revision);

  const first = await api('/api/camera');
  const reader = first.body.getReader();
  assert.match(Buffer.from((await reader.read()).value).toString(), /^--frame\r\n/);
  assert.equal((await probe()).get('x-camera-stream-revision'), revision);
  upstreamResponse.destroy();
  await assert.rejects(reader.read());

  const dropped = await probe();
  assert.equal(dropped.get('x-camera-revision'), initial.get('x-camera-revision'));
  assert.notEqual(dropped.get('x-camera-stream-revision'), revision);
  const reopened = await api('/api/camera?feed=1');
  assert.equal(reopened.status, 200);
  assert.equal(reopened.headers.get('x-camera-stream-revision'), dropped.get('x-camera-stream-revision'));
  await reopened.body.cancel();
});

test('LAN replay access follows the published camera mode independently of draft edits', async t => {
  const moonraker = {fetcher: async () => new Response('{}', { status: 503 })};
  const {api, url} = await app(t, {moonraker});
  const widget = {type: 'camera', visible: true, cameraMode: 'layer-lapse'};
  const scene = {widgets: [widget]};
  const manifest = '/api/layer-lapse', frame = manifest + '/frames/unknown/1.jpg';
  const lan = path => new Promise((resolve, reject) => {
    http.get(url + path, {headers: {Host: '192.168.1.42'}}, res => {res.resume(); resolve(res.statusCode);}).on('error', reject);
  });
  assert.equal((await api('/api/draft', write('PUT', {revision: 0, scene}))).status, 200);
  assert.equal(await lan(manifest), 403);
  assert.equal(await lan(frame), 403);
  const local = await api(manifest);
  assert.deepEqual((await local.json()).frames, []);
  assert.equal((await api('/api/published', write('POST', {revision: 1}))).status, 200);
  assert.equal(await lan(manifest), 200);
  assert.equal(await lan(frame), 404);
  assert.equal((await api(manifest, {method: 'POST'})).status, 405);
  assert.equal((await api('/api/draft', write('PUT', {revision: 1, scene: {widgets: [{...widget, visible: false}]}}))).status, 200);
  assert.equal(await lan(manifest), 200);
  assert.equal((await api('/api/published', write('POST', {revision: 2}))).status, 200);
  assert.equal(await lan(manifest), 403);
});

test('multiple camera viewers share a socket and late viewers receive a full multipart frame', async t => {
  let connections = 0;
  let incomingPath;
  const webcam = http.createServer((req, res) => {
    connections++;
    incomingPath = req.url;
    res.setHeader('Content-Type', 'multipart/x-mixed-replace; boundary=frame');
    res.write('--frame\r\nContent-Type: image/jpeg\r\n\r\ninitial image');
    const timer = setInterval(() => {
      res.write('\r\n--fr');
      setImmediate(() => res.write('ame\r\nContent-Type: image/jpeg\r\n\r\nnext image'));
    }, 30);
    res.on('close', () => clearInterval(timer));
  });
  const upstream = await start(webcam);
  const { api, server } = await app(t, { cameraUrl: upstream + '/?action=stream' });
  const a = new AbortController(), b = new AbortController();
  try {
    const first = await api('/api/camera', { signal: a.signal });
    const firstRead = await first.body.getReader().read();
    assert.match(Buffer.from(firstRead.value).toString(), /^--frame\r\n/);
    const second = await api('/api/camera?url=http://unused.example', { signal: b.signal });
    const secondRead = await second.body.getReader().read();
    assert.match(Buffer.from(secondRead.value).toString(), /^--frame\r\n/);
    assert.equal(incomingPath, '/?action=stream');
    assert.equal(connections, 1);
  } finally {
    a.abort();
    b.abort();
    await close(server);
    await close(webcam);
  }
});

test('Creator 5 physical tool, mapped AFC target and job metadata retain their distinct meanings', () => {
  const objects = {
    toolhead: { extruder: 'extruder3' },
    webhooks: { state: 'ready' },
    creator5_toolchanger: { active_tool: null, busy: false, sensor_error: null },
    AFC: { current_state: 'Idle', next_lane: null, current_toolchange: 3, number_of_toolchanges: 9 },
    'AFC_lane extruder2': { map: ['T3', 'T7'], current_map: 'T7' },
    print_stats: { filename: 'prints/dragon.gcode', state: 'printing', print_duration: 600,
      filament_used: 2300, info: { current_layer: 0, total_layer: 31 } },
    display_status: { progress: 0.25 }, virtual_sdcard: { progress: 0.21 },
    extruder: { temperature: 203, target: 205 }, 'heater_generic chamber_heater': { temperature: 30, target: 0 },
    'temperature_sensor extruder_servo_value': { temperature: 1500 },
  };
  const read = () => normalizePrinter(objects, 'c5pi', 'ready', '2026-11-29T00:00:00Z');
  assert.deepEqual(read().printer, {
    name: 'c5pi', state: 'ready', activeTool: null, toolMounted: false, toolChanging: false,
    tools: ['T0','T1','T2','T3'].map(id => ({id, color:null, material:null})),
    toolChangePhase: 'Idle', toolChangeCount: 3, totalToolChanges: 9, targetTool: null,
  });
  assert.deepEqual(read().job, {
    name: 'dragon.gcode', filePath:'prints/dragon.gcode', sessionId:null, state: 'printing',
    sourceSha256: null, progress: 25, elapsedSeconds: 600, remainingSeconds: 1800,
    filamentMm: 2300, currentLayer: 0, totalLayers: 31,
  });
  assert.deepEqual(read().temperatures, [
    { name: 'T0 nozzle', id: 'extruder', current: 203, target: 205 },
    { name: 'Chamber', id: 'heater_generic chamber_heater', current: 30, target: 0 },
  ]);
  objects.creator5_toolchanger.active_tool = 0;
  objects.creator5_toolchanger.busy = true;
  objects.AFC.next_lane = 'extruder2';
  objects.AFC.current_state = 'Unloading';
  assert.equal(read().printer.activeTool, 'T0');
  assert.equal(read().printer.toolMounted, true);
  assert.equal(read().printer.toolChanging, true);
  assert.equal(read().printer.targetTool, 'T7');
  assert.equal(read().printer.toolChangePhase, 'Unloading');
  objects.creator5_toolchanger.sensor_error = 'Conflicting sensors';
  assert.equal(read().printer.activeTool, null);
  assert.equal(read().printer.toolMounted, null);
  delete objects.creator5_toolchanger;
  delete objects.AFC;
  delete objects.print_stats.info;
  assert.equal(read().printer.toolChanging, null);
  assert.equal(read().printer.activeTool, 'T3');
  assert.equal(read().job.currentLayer, null);
  assert.equal(read().job.totalLayers, null);
});

test('LAN printer status shares one demand poll, filters query objects and never accepts control requests', async t => {
  const paths = [];
  const methods = [];
  const upstream = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost');
    paths.push(path);
    methods.push(req.method);
    const fixtures = {
      '/printer/info': { hostname: 'test-printer', state: 'ready' },
      '/printer/objects/list': { objects: ['gcode', 'print_stats', 'gcode_macro CHANGE_TOOL',
        'temperature_sensor adc_current_value', 'heater_bed', 'extruder1'] },
      '/printer/objects/query': { status: { heater_bed: { temperature: 25, target: 0 },
        extruder1: { temperature: 28, target: 0 }, print_stats: { state: 'standby' } } },
    };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ result: fixtures[path.pathname] }));
  });
  const moonrakerUrl = await start(upstream);
  try {
    const { api } = await app(t, { moonraker: { url: moonrakerUrl } });
    const values = await Promise.all(Array.from({ length: 6 }, () =>
      api('/api/printer-status?host=ignored.example&method=printer.gcode.script').then(r => r.json())));
    assert.ok(values.every(value => value.connected && value.printer.name === 'test-printer'));
    const rejects = await api('/api/printer-status', write('POST', {}));
    assert.equal(rejects.status, 405);
    assert.equal(paths.length, 3);
    assert.ok(methods.every(method => method === 'GET'));
    assert.deepEqual([...paths.find(path => path.pathname.endsWith('/query')).searchParams.keys()],
      ['print_stats', 'heater_bed', 'extruder1']);
  } finally { await close(upstream); }
});

test('stale telemetry keeps the last good timestamp, reconnects, and clears obsolete values', async () => {
  let time = 2000;
  let httpStatus = 403;
  let missingSensor = false;
  const status = createPrinterStatus({ now: () => time, fetcher: async url => {
    if (httpStatus !== 200) return new Response('', { status: httpStatus });
    const fixtures = {
      '/printer/info': { hostname: 'c5pi', state: 'ready' },
      '/printer/objects/list': { objects: ['webhooks', 'print_stats', 'extruder'] },
      '/printer/objects/query': { status: {
        webhooks: { state: 'ready' }, print_stats: { state: 'standby' },
        ...(missingSensor ? {} : { extruder: { temperature: 29, target: 0 } }),
      } },
    };
    return Response.json({ result: fixtures[url.pathname] });
  } });
  const denied = await status();
  assert.equal(denied.connected, false);
  assert.match(denied.error, /denied/);
  assert.equal(denied.updatedAt, null);
  httpStatus = 200; time += 2000;
  const good = await status();
  assert.equal(good.connected, true);
  assert.equal(good.temperatures[0].current, 29);
  httpStatus = 503; time += 2000;
  const stale = await status();
  assert.equal(stale.connected, false);
  assert.equal(stale.updatedAt, good.updatedAt);
  assert.deepEqual(stale.temperatures, good.temperatures);
  httpStatus = 200; missingSensor = true; time += 2000;
  const back = await status();
  assert.equal(back.connected, true);
  assert.notEqual(back.updatedAt, good.updatedAt);
  assert.deepEqual(back.temperatures, []);
});

test('viewers share one retry for a missed status reading and receive the actual printer state', async () => {
  let reads = 0, misses = 0, klipper = 'ready';
  const poll = createPrinterStatus({interval:0, fetcher:async url => {
    if (url.pathname === '/printer/info') return Response.json({result:{state:'ready'}});
    if (url.pathname === '/printer/objects/list') return Response.json({result:{objects:['webhooks','print_stats']}});
    assert.equal(url.pathname, '/printer/objects/query');
    reads++;
    if (misses > 0) { misses--; throw new TypeError('connection reset'); }
    return Response.json({result:{status:{webhooks:{state:klipper}, print_stats:{info:{current_layer:reads}}}}});
  }});
  assert.equal((await poll()).job.currentLayer, 1);
  misses = 1;
  const viewers = await Promise.all([poll(), poll()]);
  assert.equal(reads, 3);
  assert.ok(viewers.every(s => s.connected && s.job.currentLayer === 3 && !s.error));
  misses = 2;
  assert.match((await poll()).error, /reach Moonraker/);
  assert.equal(reads, 5);
  assert.equal((await poll()).connected, true);
  klipper = 'shutdown';
  const stopped = await poll();
  assert.equal(stopped.connected, false);
  assert.equal(stopped.error, 'Klipper is shutdown.');
  assert.equal(reads, 7);
});

function fileIdentityFixture(sourceSizeBytes) {
  const fixture = { filename: '', modified: 1, size: sourceSizeBytes, online: true, state: 'printing',
    metadataPaths: [], downloads: [], metadataStatus: 200 };
  const fetcher = async (url, options) => {
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    if (!fixture.online) return new Response('', { status: 503 });
    if (url.pathname === '/printer/info') return Response.json({ result: { state: 'ready' } });
    if (url.pathname === '/printer/objects/list') return Response.json({ result: { objects: ['print_stats'] } });
    if (url.pathname === '/server/history/list') return Response.json({ result: { jobs: [] } });
    if (url.pathname === '/printer/objects/query') return Response.json({ result: { status: {
      print_stats: { state: fixture.state, filename: fixture.filename, info: { current_layer: 7 } },
    } } });
    if (url.pathname === '/server/files/metadata') {
      fixture.metadataPaths.push(url.searchParams.get('filename'));
      if (fixture.metadataStatus !== 200) return new Response('', { status: fixture.metadataStatus });
      return Response.json({ result: { filename: fixture.filename, size: fixture.size, modified: fixture.modified } });
    }
    assert.ok(url.pathname.startsWith('/server/files/gcodes/'));
    assert.equal(url.search, '');
    assert.equal(url.hash, '');
    return new Promise(resolve => fixture.downloads.push({
      path: url.pathname, signal: options.signal, finish: data => resolve(new Response(data)),
    }));
  };
  fixture.status = createPrinterStatus({ fetcher, interval: 0 });
  return fixture;
}

const digest = data => createHash('sha256').update(data).digest('hex');
const tick = () => new Promise(resolve => setImmediate(resolve));

test('automatically prepares the current print, switches assets and reuses a cached reprint', async t => {
  const original = [
    '; filament_colour = #cc5500;#334477', 'EXCLUDE_OBJECT_DEFINE NAME=Cube', 'M83',
    'SET_PRINT_STATS_INFO TOTAL_LAYER=2', 'SET_PRINT_STATS_INFO CURRENT_LAYER=1',
    'G1 Z0.2', 'EXCLUDE_OBJECT_START NAME=Cube', ';TYPE:Outer wall',
    'G1 X4 E1', 'G1 Y4 E1', 'EXCLUDE_OBJECT_END NAME=Cube',
    'SET_PRINT_STATS_INFO CURRENT_LAYER=2', 'G1 Z0.4', 'T1', 'EXCLUDE_OBJECT_START NAME=Cube',
    'G1 X0 E1', 'G1 Y0 E1', 'EXCLUDE_OBJECT_END NAME=Cube',
    ';TYPE:Prime tower', 'G1 X10', 'G1 X12 E1',
  ].join('\n');
  let file = 'nested/Cube #1.gcode', body = original, revision = 1, state = 'printing', downloads = 0;
  const fetcher = async url => {
    if (url.pathname.startsWith('/server/files/gcodes/')) {
      assert.equal(decodeURIComponent(url.pathname.slice('/server/files/gcodes/'.length)), file);
      downloads++;
      return new Response(body);
    }
    const results = {
      '/printer/info':{state:'ready'}, '/printer/objects/list':{objects:['print_stats','AFC_lane extruder3']},
      '/printer/objects/query':{status:{print_stats:{filename:file, state, info:{current_layer:2}},
        'AFC_lane extruder3':{current_map:'T0', color:'#00ff00'}}},
      '/server/history/list':{jobs:[]}, '/server/files/metadata':{filename:file, size:Buffer.byteLength(body), modified:revision},
    };
    return Response.json({result:results[url.pathname]});
  };
  const {api, config} = await app(t, {moonraker:{fetcher, interval:0}});
  const status = () => api('/api/printer-status').then(r => r.json());
  async function until(read, accepts) {
    const deadline = Date.now() + 15000;
    do {
      const result = await read();
      if (accepts(result)) return result;
      await new Promise(resolve => setTimeout(resolve, 30));
    } while (Date.now() < deadline);
    assert.fail('Timed out waiting for current print model');
  }
  // The monitor starts work even before a browser requests printer status.
  await until(() => downloads, count => count === 1);
  const first = await until(status, s => s.model.state === 'ready');
  assert.equal(first.job.sourceSha256, digest(body));
  assert.equal(first.job.filamentAssignments[0].color, '#00FF00');
  const base = first.model.baseUrl;
  const manifest = await (await api(base + '/dragon.json')).json();
  assert.equal(manifest.sourceFile, 'Cube #1.gcode');
  assert.equal(manifest.hasFilamentInterior, true);
  assert.equal(manifest.hasPurgeTower, true);
  for (const name of ['dragon.glb.gz','dragon-filaments.glb.gz','tower.glb.gz','dragon-unique-with-tower.png']) {
    assert.equal((await api(base + '/' + name, {method:'HEAD'})).status, 200);
  }
  const slices = await api(base + '/dragon-xray.json.gz');
  assert.equal(JSON.parse(gunzipSync(await slices.arrayBuffer())).sourceSha256, first.job.sourceSha256);
  assert.equal((await api(base + '/source.gcode')).status, 404);
  const manifestPath = join(config.dataDir, 'models', 'v1', digest(body), 'dragon.json');
  const modified = (await stat(manifestPath)).mtimeMs;

  // Same path replaced with a new, unlabeled single-filament file of another size.
  body = 'M83\nG1 Z0.2\nG1 X3 E1\nG1 Y1 E1'; revision++; state = 'paused';
  assert.equal((await status()).model.state, 'preparing');
  const second = await until(status, s => s.model.state === 'ready');
  assert.notEqual(second.model.baseUrl, base);
  const single = await (await api(second.model.baseUrl + '/dragon.json')).json();
  assert.equal(single.sourceSha256, digest(body));
  assert.equal(single.hasFilamentInterior, false);
  assert.equal(single.filaments.length, 1);

  body = 'G20\n'; revision++; state = 'printing';
  const failed = await until(status, s => s.model.state === 'unavailable');
  assert.match(failed.model.message, /millimetre linear/);
  assert.equal(failed.model.baseUrl, undefined);
  assert.equal(failed.connected, true);
  body = original; file = 'renamed.gcode'; revision++;
  const reprint = await until(status, s => s.model.state === 'ready');
  assert.equal(reprint.model.baseUrl, base);
  assert.equal((await stat(manifestPath)).mtimeMs, modified);
  assert.equal(downloads, 4);
  state = 'complete';
  assert.equal((await status()).model.baseUrl, base);
  state = 'standby';
  assert.equal((await status()).model.state, 'idle');
});

test('hashes bytes once per path and metadata revision, even with aliases or same-size replacements', async () => {
  const fixture = fileIdentityFixture(6);
  fixture.filename = 'nested +/100% #?dragon.gcode';
  const before = await fixture.status();
  assert.equal(before.connected, true);
  assert.equal(before.job.currentLayer, 7);
  assert.equal(before.job.sourceSha256, null);
  assert.equal(fixture.metadataPaths[0], fixture.filename);
  assert.equal(fixture.downloads[0].path, '/server/files/gcodes/nested%20%2B/100%25%20%23%3Fdragon.gcode');
  await Promise.all([fixture.status(), fixture.status()]);
  assert.equal(fixture.downloads.length, 1);
  fixture.downloads[0].finish('file A');
  await tick();
  assert.equal((await fixture.status()).job.sourceSha256, digest('file A'));
  fixture.modified++;
  assert.equal((await fixture.status()).job.sourceSha256, null);
  fixture.downloads[1].finish('file B');
  await tick();
  assert.equal((await fixture.status()).job.sourceSha256, digest('file B'));
  fixture.filename = 'renamed.gcode';
  assert.equal((await fixture.status()).job.sourceSha256, null);
  fixture.downloads[2].finish('file B');
  await tick();
  assert.equal((await fixture.status()).job.sourceSha256, digest('file B'));
  fixture.online = false;
  const stale = await fixture.status();
  assert.equal(stale.connected, false);
  assert.equal(stale.job.sourceSha256, null);
  fixture.online = true;
  fixture.metadataStatus = 503;
  const unverified = await fixture.status();
  assert.equal(unverified.connected, true);
  assert.equal(unverified.job.sourceSha256, null);
  fixture.metadataStatus = 200;
  assert.equal((await fixture.status()).job.sourceSha256, digest('file B'));
  assert.equal(fixture.downloads.length, 3);
});

test('a late download never supplies a different job with the same basename or a replacement', async () => {
  const fixture = fileIdentityFixture(6);
  fixture.filename = 'a/dragon.gcode';
  await fixture.status();
  fixture.filename = 'b/dragon.gcode';
  await fixture.status();
  assert.equal(fixture.downloads[0].signal.aborted, true);
  fixture.downloads[0].finish('file A');
  await tick();
  assert.equal((await fixture.status()).job.sourceSha256, null);
  fixture.modified++;
  await fixture.status();
  assert.equal(fixture.downloads[1].signal.aborted, true);
  fixture.downloads[2].finish('file C');
  fixture.downloads[1].finish('file B');
  await tick();
  assert.equal((await fixture.status()).job.sourceSha256, digest('file C'));
  fixture.state = 'standby';
  assert.equal((await fixture.status()).job.sourceSha256, null);
});

test('unsafe paths, oversized files, incomplete transfers and missing metadata keep identity unknown', async () => {
  const fixture = fileIdentityFixture(6);
  for (const path of ['/etc/x', 'C:\\files\\x', '\\\\host\\file', 'a//x', '../secret', 'a/./x',
    'a/%252e%252e/x', 'a/%2Fetc/x', 'a/%255cserver/x', 'a/\u0000x', 'a/%2500x']) {
    fixture.filename = path;
    assert.equal((await fixture.status()).job.sourceSha256, null);
  }
  assert.equal(fixture.metadataPaths.length, 0);
  assert.equal(fixture.downloads.length, 0);
  fixture.filename = 'foreign.gcode';
  fixture.size = 256 * 1024 * 1024 + 1;
  await fixture.status();
  assert.equal(fixture.downloads.length, 0);
  fixture.size = 6;
  await fixture.status();
  fixture.downloads[0].finish('short');
  await tick();
  assert.equal((await fixture.status()).job.sourceSha256, null);
  assert.equal(fixture.downloads.length, 1);
  fixture.filename = 'missing.gcode';
  fixture.metadataStatus = 404;
  const live = await fixture.status();
  assert.equal(live.connected, true);
  assert.equal(live.job.sourceSha256, null);
});
