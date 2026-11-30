import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { networkInterfaces } from 'node:os';
import { cameraUrl as defaultCameraUrl, createCameraRelay } from './camera.mjs';
import { createConnections } from './connections.mjs';
import { createCameraPreviews, testMoonraker } from './connection-tests.mjs';
import { createLayerLapse } from './lapse.mjs';
import { createPrinterStatus, printerUrl } from './printer.mjs';
import { createPrintModels } from './print-models.mjs';
import { createSceneStore, RequestError } from './store.mjs';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const maxJsonBytes = 16 * 1024 * 1024;
const mime = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.wasm': 'application/wasm',
}));

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function method(request, response, allowed) {
  if (!allowed.includes(request.method)) {
    response.setHeader('Allow', allowed.join(', '));
    throw new RequestError(405, 'Method unavailable.');
  }
}

function conditionalResponse(request, response, tag) {
  response.setHeader('ETag', tag);
  const tags = (request.headers['if-none-match'] || '').split(',').map(s => s.trim().replace(/^W\//, ''));
  if (!tags.includes(tag) && !tags.includes('*')) return false;
  response.writeHead(304);
  response.end();
  return true;
}

function isLoopbackPeer(request) {
  const address = request.socket.remoteAddress?.replace(/^::ffff:/, '');
  return address === '::1' || address?.startsWith('127.');
}

function hasLocalHost(request) {
  let host;
  try { host = new URL('http://' + request.headers.host).hostname; } catch { return false; }
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

function requireOperator(request, isOperator) {
  if (!isOperator) {
    throw new RequestError(403, 'Open the editor on this PC using localhost.');
  }
  if (request.headers['sec-fetch-site'] === 'cross-site') {
    throw new RequestError(403, 'The editor requires a same-origin request.');
  }
  const origin = request.headers.origin;
  if (origin && origin !== 'http://' + request.headers.host) {
    throw new RequestError(403, 'The editor requires a same-origin request.');
  }
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'Use application/json for this request.');
  }
  if (Number(request.headers['content-length']) > maxJsonBytes) {
    request.resume();
    throw new RequestError(413, 'Scene data exceeds the 16 MiB limit.');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxJsonBytes) {
      request.resume();
      throw new RequestError(413, 'Scene data exceeds the 16 MiB limit.');
    }
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new RequestError(400, 'Invalid JSON object.'); }
}

async function serveStatic(request, response, directory, pathname, isOperator) {
  method(request, response, ['GET', 'HEAD']);
  const path = pathname.replace(/\/+$/, '') || '/';
  const isPage = ['/', '/index.html', '/editor', '/preview', '/live'].includes(path);
  if (isPage && path !== '/live' && !isOperator) {
    if (path === '/' || path === '/index.html') {
      response.writeHead(302, { Location: '/live' });
      response.end();
      return;
    }
    throw new RequestError(403, 'Open the editor on this PC using localhost.');
  }
  if (/[\\:\x00-\x1f]/.test(path) || path.split('/').some(segment => segment.startsWith('.'))) {
    throw new RequestError(404, 'File unavailable.');
  }
  const file = isPage ? join(directory, 'index.html') : resolve(directory, '.' + path);
  if (!file.startsWith(directory + sep)) throw new RequestError(404, 'File unavailable.');
  let info;
  try { info = await stat(file); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      throw new RequestError(404, isPage ? 'Build the application with npm run build.' : 'File unavailable.');
    }
    throw error;
  }
  if (!info.isFile()) throw new RequestError(404, 'File unavailable.');
  const cache = !isPage && path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
  response.setHeader('Cache-Control', cache);
  if (conditionalResponse(request, response, '"' + info.size + '-' + Math.floor(info.mtimeMs) + '"')) return;
  response.writeHead(200, {
    'Content-Type': mime.get(extname(file)) || 'application/octet-stream',
    'Content-Length': info.size,
  });
  if (request.method === 'HEAD') { response.end(); return; }
  const stream = createReadStream(file);
  stream.on('error', () => response.destroy());
  response.once('close', () => stream.destroy());
  stream.pipe(response);
}

function hasLayerLapse(record) {
  return Array.isArray(record.scene?.widgets) && record.scene.widgets.some(widget =>
    widget?.visible === true && widget.type === 'camera' && widget.cameraMode === 'layer-lapse');
}

export function createApp({
  dataDir = process.env.PRINT_STREAMER_DATA_DIR || join(projectRoot, '.print-streamer'),
  distDir = join(projectRoot, 'dist'), cameraUrl, cameraTimeout, moonraker, lapsePollMs, operatorServer,
  editorLanHost = '',
} = {}) {
  const store = createSceneStore(dataDir);
  const cameraPreviews = createCameraPreviews();
  const directory = resolve(distDir);
  const models = createPrintModels(resolve(dataDir), directory);
  const connections = createConnections(dataDir, {
    cameraUrl: cameraUrl ?? defaultCameraUrl, moonrakerUrl: moonraker?.url ?? printerUrl,
  }, applyConnections);
  let camera = createCameraRelay(connections.current.cameraUrl, cameraTimeout);
  let printerLifetime = new AbortController();
  let printerStatus = connectPrinter(connections.current.moonrakerUrl);
  let lapse = openRecorder(connections.current.printerRevision);

  function connectPrinter(url) {
    const { signal } = printerLifetime;
    const fetcher = moonraker?.fetcher ?? fetch;
    return createPrinterStatus({ ...moonraker, url, models, lifetime:signal,
      fetcher: (input, options) => fetcher(input, { ...options, signal: AbortSignal.any([signal, options.signal]) }),
    });
  }

  function openRecorder(printerRevision) {
    // Keep existing installations' recordings; a new printer may report identical job IDs.
    const root = join(dataDir, 'layer-lapse');
    return createLayerLapse({ directory: printerRevision ? join(root, 'printer-' + printerRevision) : root,
      printerStatus, camera: { nextFrame: options => camera.nextFrame(options) }, pollMs: lapsePollMs });
  }

  function applyConnections(next, previous) {
    if (next.cameraUrl !== previous.cameraUrl) {
      camera.close();
      camera = createCameraRelay(next.cameraUrl, cameraTimeout);
    }
    if (next.moonrakerUrl !== previous.moonrakerUrl) {
      printerLifetime.abort();
      void lapse.close().catch(error => console.error('Layer-lapse shutdown:', error.message));
      printerLifetime = new AbortController();
      printerStatus = connectPrinter(next.moonrakerUrl);
      lapse = openRecorder(next.printerRevision);
      void updateCapture();
    }
  }

  async function updateCapture() {
    try {
      const [draft, published] = await Promise.all([store.get('draft'), store.get('published')]);
      await lapse.enable(hasLayerLapse(draft) || hasLayerLapse(published));
    } catch (error) {
      console.error('Layer-lapse configuration:', error.message);
    }
  }
  async function handleRequest(request, response, isOperator) {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('Cache-Control', 'no-store');
    try {
      let path;
      try { path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); }
      catch { throw new RequestError(400, 'Invalid request path.'); }
      if (path === '/api/connections') {
        requireOperator(request, isOperator);
        method(request, response, ['GET', 'PUT']);
        const settings = request.method === 'PUT'
          ? await connections.save(await readJson(request)) : connections.current;
        const { revision, moonrakerUrl, cameraUrl } = settings;
        json(response, 200, { revision, moonrakerUrl, cameraUrl });
      } else if (path === '/api/connections/test/moonraker' || path === '/api/connections/test/camera') {
        requireOperator(request, isOperator);
        method(request, response, ['POST']);
        const { url } = await readJson(request);
        if (path.endsWith('/camera')) {
          json(response, 200, { previewUrl: cameraPreviews.issue(url) });
        } else {
          const controller = new AbortController();
          response.once('close', () => controller.abort());
          json(response, 200, await testMoonraker(url, controller.signal, moonraker));
        }
      } else if (path.startsWith('/api/connections/test/camera/')) {
        requireOperator(request, isOperator);
        method(request, response, ['GET']);
        const url = cameraPreviews.take(path.slice('/api/connections/test/camera/'.length));
        const relay = url === connections.current.cameraUrl ? camera : createCameraRelay(url, cameraTimeout);
        relay.add(response);
      } else if (path === '/api/camera') {
        method(request, response, ['GET', 'HEAD']);
        response.setHeader('X-Camera-Revision', String(connections.current.cameraRevision));
        response.setHeader('X-Camera-Stream-Revision', camera.streamRevision);
        if (request.method === 'HEAD') { response.end(); return; }
        camera.add(response);
      } else if (path === '/api/printer-status') {
        method(request, response, ['GET']);
        json(response, 200, await printerStatus());
      } else if (path.startsWith('/api/models/')) {
        const asset = models.assetPath(path);
        if (!asset) throw new RequestError(404, 'Model asset unavailable.');
        await serveStatic(request, response, models.directory, asset, isOperator);
      } else if (path === '/api/layer-lapse' || path.startsWith('/api/layer-lapse/')) {
        method(request, response, ['GET']);
        if (!hasLayerLapse(await store.get('published'))) requireOperator(request, isOperator);
        if (path === '/api/layer-lapse') {
          const {session, revision, state, frames} = await lapse.getManifest();
          if (conditionalResponse(request, response, '"lapse-' + (session ?? 'empty') + '-' + revision + '-' + state + '"')) return;
          json(response, 200, {sessionId: session, state, frames: frames.map(({id, layer, kind}) => ({
            id, layer, kind, url: '/api/layer-lapse/frames/' + encodeURIComponent(session) + '/' + id + '.jpg',
          }))});
        } else {
          const match = /^\/api\/layer-lapse\/frames\/([A-Za-z0-9_-]+)\/(\d+)\.jpg$/.exec(path);
          const frame = match && Number.isSafeInteger(Number(match[2])) && await lapse.getFrame(match[1], Number(match[2]));
          if (!frame) throw new RequestError(404, 'Replay frame unavailable.');
          response.writeHead(200, {'Content-Type': 'image/jpeg', 'Content-Length': frame.length});
          response.end(frame);
        }
      } else if (path === '/api/draft' || path === '/api/published') {
        const isDraft = path === '/api/draft';
        method(request, response, isDraft ? ['GET', 'PUT'] : ['GET', 'POST']);
        if (isDraft || request.method !== 'GET') requireOperator(request, isOperator);
        if (request.method === 'GET') {
          const name = isDraft ? 'draft' : 'published';
          const value = await store.get(name);
          if (!conditionalResponse(request, response, '"' + name + '-' + value.revision + '"')) {
            json(response, 200, value);
          }
        } else {
          const body = await readJson(request);
          const saved = await (isDraft ? store.save(body) : store.publish(body));
          await updateCapture();
          json(response, 200, saved);
        }
      } else if (path.startsWith('/api/')) {
        throw new RequestError(404, 'Endpoint unavailable.');
      } else {
        await serveStatic(request, response, directory, path, isOperator);
      }
    } catch (error) {
      if (response.destroyed || response.headersSent) return;
      if (!(error instanceof RequestError)) console.error('Request failed:', error.message);
      json(response, error instanceof RequestError ? error.status : 500, {
        error: error instanceof RequestError ? error.message : 'Local server error.',
      });
    }
  }
  const server = http.createServer((request, response) => {
    void handleRequest(request, response, !operatorServer && isLoopbackPeer(request) && hasLocalHost(request));
  });
  operatorServer?.on('request', (request, response) => {
    void handleRequest(request, response, hasLocalHost(request) || request.headers.host === editorLanHost);
  });
  let monitor;
  server.once('listening', () => {
    void updateCapture();
    void printerStatus();
    monitor = setInterval(() => { void printerStatus(); }, 5000);
    monitor.unref();
  });
  server.once('close', () => {
    clearInterval(monitor);
    cameraPreviews.close();
    printerLifetime.abort();
    void lapse.close().catch(error => console.error('Layer-lapse shutdown:', error.message));
    camera.close();
  });
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    process.loadEnvFile(join(projectRoot, '.env'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const port = Number(process.env.PORT || 4173);
  const bindHost = process.env.HOST || '0.0.0.0';
  const operatorPort = process.env.PRINT_STREAMER_OPERATOR_PORT;
  const operatorHost = process.env.PRINT_STREAMER_OPERATOR_HOST || '127.0.0.1';
  const operatorServer = operatorPort ? http.createServer() : undefined;
  const server = createApp({
    cameraUrl: process.env.CAMERA_STREAM_URL,
    moonraker: { url: process.env.MOONRAKER_URL },
    operatorServer,
    editorLanHost: process.env.PRINT_STREAMER_EDITOR_LAN_HOST,
  });
  function listenError(error) {
    console.error(error.message);
    process.exitCode = 1;
    operatorServer?.close();
    server.close();
  }
  server.on('error', listenError);
  if (operatorServer) {
    operatorServer.on('error', listenError);
    operatorServer.listen(Number(operatorPort), operatorHost, () => {
      console.log('Editor  http://127.0.0.1:' + operatorServer.address().port + '/editor');
    });
  }
  server.listen(port, bindHost, () => {
    const actualPort = server.address().port;
    if (!operatorServer) console.log('Editor  http://localhost:' + actualPort + '/editor');
    console.log('OBS     http://localhost:' + actualPort + '/live');
    if (!operatorServer && bindHost === '0.0.0.0') {
      for (const nic of Object.values(networkInterfaces()).flat()) {
        if (nic && !nic.internal && nic.family === 'IPv4') {
          console.log('LAN     http://' + nic.address + ':' + actualPort + '/live');
        }
      }
    }
  });
}
