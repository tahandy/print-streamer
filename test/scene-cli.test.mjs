import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runScene } from '../scripts/scene.mjs';
import { createApp } from '../server/index.mjs';
import { unpackSceneZip } from '../src/sceneZip.mjs';

const cli = fileURLToPath(new URL('../scripts/scene.mjs', import.meta.url));
const execute = promisify(execFile);
const json = async path => JSON.parse(await readFile(path, 'utf8'));
function scene(name, fill = 'blue') {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="' + fill + '"/></svg>';
  return { version: 1, name, width: 1920, height: 1080, background: '#222222', widgets: [{
    id: 'brand', name: 'Corner logo', type: 'image', x: 20, y: 20, w: 100, h: 100,
    rotation: 0, locked: false, visible: true, opacity: 1, background: 'transparent',
    borderColor: '#ff8833', borderWidth: 0, radius: 0, color: '#ffffff',
    fontSize: 36, text: '', rotating: true,
    src: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'),
  }] };
}

async function fixture(t, serverFactory) {
  const root = await mkdtemp(join(tmpdir(), 'print-streamer-cli-'));
  const server = serverFactory?.() ?? createApp({ dataDir: join(root, 'drafts'), distDir: join(root, 'dist') });
  const requests = [];
  server.prependListener('request', req => requests.push(req.method + ' ' + req.url));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const origin = 'http://127.0.0.1:' + port;
  t.after(async () => {
    const ended = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await ended;
    await rm(root, { recursive: true, force: true });
  });
  async function run(...args) {
    const lines = [];
    const code = await runScene(args, { port, log: line => lines.push(line), error: line => lines.push(line) });
    return { code, message: lines.join('\n') };
  }
  function api(name, method = 'GET', data) {
    return fetch(origin + '/api/' + name, { method, headers: { 'Content-Type': 'application/json' },
      body: data && JSON.stringify(data) }).then(r => r.json());
  }
  return { api, run, root, requests, port };
}

test('exports draft or published, round-trips edited folders and ZIPs, and imports only the draft', async t => {
  const { api, run, root, requests, port } = await fixture(t);
  const folder = join(root, 'hand editable'), zip = join(root, 'published.zip');
  assert.match((await run('export', folder)).message, /save a draft/i);
  await api('draft', 'PUT', { revision: 0, scene: scene('Published artwork') });
  await api('published', 'POST', { revision: 1 });
  await api('draft', 'PUT', { revision: 1, scene: scene('Draft artwork', 'red') });
  requests.length = 0;
  const subprocess = await execute(process.execPath, [cli, 'export', folder], { env: { ...process.env, PORT: String(port) } });
  assert.match(subprocess.stdout, /draft revision 2/);
  assert.equal((await run('export', zip, '--published')).code, 0);
  const archive = unpackSceneZip(await readFile(zip));
  assert.equal(JSON.parse(new TextDecoder().decode(archive.get('scene.json'))).name, 'Published artwork');
  const edited = await json(join(folder, 'scene.json'));
  assert.equal(edited.name, 'Draft artwork');
  assert.match(edited.widgets[0].src, /^assets\//);
  edited.name = 'Hand edited';
  await writeFile(join(folder, 'scene.json'), JSON.stringify(edited));
  assert.equal((await run('import', folder)).code, 0);
  assert.equal((await api('draft')).scene.name, 'Hand edited');
  assert.match((await api('draft')).scene.widgets[0].src, /^data:image\//);
  assert.equal((await run('import', zip)).code, 0);
  assert.equal((await api('draft')).scene.name, 'Published artwork');
  assert.equal((await api('published')).revision, 1);
  assert.equal(requests.filter(item => item === 'PUT /api/draft').length, 2);
  assert.ok(!requests.includes('POST /api/published'));
});

test('repeated exports preserve unrelated files, and conflicts leave the earlier manifest intact', async t => {
  const { api, run, root } = await fixture(t);
  const folder = join(root, 'existing');
  await mkdir(folder);
  await writeFile(join(folder, 'notes.txt'), 'keep');
  await writeFile(join(folder, 'scene.json'), '{"another":"application"}');
  await api('draft', 'PUT', { revision: 0, scene: scene('Blue') });
  assert.match((await run('export', folder)).message, /unrelated scene.json/i);
  assert.equal((await json(join(folder, 'scene.json'))).another, 'application');
  await rm(join(folder, 'scene.json'));
  assert.equal((await run('export', folder)).code, 0);
  const first = await json(join(folder, 'scene.json'));
  const firstAsset = await readFile(join(folder, first.widgets[0].src));
  await api('draft', 'PUT', { revision: 1, scene: scene('Green', 'green') });
  assert.equal((await run('export', folder)).code, 0);
  const second = await json(join(folder, 'scene.json'));
  assert.notEqual(first.widgets[0].src, second.widgets[0].src);
  assert.deepEqual(await readFile(join(folder, first.widgets[0].src)), firstAsset);
  assert.equal(await readFile(join(folder, 'notes.txt'), 'utf8'), 'keep');
  await api('draft', 'PUT', { revision: 2, scene: scene('Blue again') });
  await writeFile(join(folder, first.widgets[0].src), 'some other file');
  assert.match((await run('export', folder)).message, /conflicts/i);
  assert.equal(await readFile(join(folder, first.widgets[0].src), 'utf8'), 'some other file');
  assert.deepEqual(await json(join(folder, 'scene.json')), second);
});

test('an assets junction cannot read or replace an outside file', async t => {
  const { api, run, root, requests } = await fixture(t);
  const folder = join(root, 'with-junction'), outside = join(root, 'outside');
  await api('draft', 'PUT', { revision: 0, scene: scene('Original') });
  assert.equal((await run('export', folder)).code, 0);
  const assets = join(folder, 'assets');
  await rename(assets, outside);
  try { await symlink(outside, assets, 'junction'); }
  catch (error) { if (error.code === 'EPERM') { t.skip('Directory links unavailable on this host'); return; } throw error; }
  requests.length = 0;
  assert.equal((await run('import', folder)).code, 1);
  assert.equal((await run('export', folder)).code, 1);
  assert.deepEqual(requests, ['GET /api/draft', 'GET /api/draft']);
});

test('import reads the revision first and does not retry a stale draft', async t => {
  let requestedRevision;
  const { run, root, requests } = await fixture(t, () => http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET') { res.end(JSON.stringify({ revision: 8, scene: scene('Current') })); return; }
    let body = '';
    for await (const chunk of req) body += chunk;
    requestedRevision = JSON.parse(body).revision;
    res.statusCode = 409;
    res.end('{"error":"concurrent edit"}');
  }));
  assert.equal((await run('import', join(root, 'missing.zip'))).code, 1);
  assert.deepEqual(requests, ['GET /api/draft']);
  const zip = join(root, 'before-edit.zip');
  assert.equal((await run('export', zip)).code, 0);
  requests.length = 0;
  const conflict = await run('import', zip);
  assert.equal(conflict.code, 1);
  assert.match(conflict.message, /draft changed/i);
  assert.deepEqual(requests, ['GET /api/draft', 'PUT /api/draft']);
  assert.equal(requestedRevision, 8);
});

test('help succeeds and invalid arguments fail before contacting a server', async () => {
  const silent = { log: () => {}, error: () => {} };
  assert.equal(await runScene(['--help'], silent), 0);
  assert.equal(await runScene(['import', 'draft.zip', '--published'], silent), 2);
  assert.equal(await runScene(['export', 'draft.zip'], { ...silent, port: 'host/path' }), 2);
});
