import { randomUUID } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

export const cameraUrl = 'http://127.0.0.1:8080/?action=stream';

const maxFrameBytes = 12 * 1024 * 1024;

function jpegFromPart(part) {
  let split = part.indexOf('\r\n\r\n'), delimiterLength = 4;
  if (split < 0) { split = part.indexOf('\n\n'); delimiterLength = 2; }
  if (split < 0 || split > 16384) return null;
  const headers = part.toString('latin1', 0, split);
  if (!/^Content-Type:\s*image\/jpeg(?:\s*;[^\r\n]*)?\s*$/im.test(headers)) return null;
  const start = split + delimiterLength;
  const length = /^Content-Length:\s*(\d+)\s*$/im.exec(headers)?.[1];
  let end = part.length;
  if (part[end - 1] === 13) end--; // CR preceding a multipart boundary.
  if (length !== undefined && Number(length) !== end - start) return null;
  if (end - start < 4 || part[start] !== 255 || part[start + 1] !== 216 ||
      part[end - 2] !== 255 || part[end - 1] !== 217) return null;
  return part.subarray(start, end);
}

// Parse complete multipart parts only while a recorder is waiting. Keep a
// delimiter-sized lookbehind so boundaries may be split at any network byte.
function jpegReader(token) {
  const boundary = ['--' + token];
  if (token.startsWith('--')) boundary.push(token);
  const lines = boundary.flatMap(b => ['\r\n', '\n', '--'].map(end => Buffer.from('\n' + b + end)));
  const keep = Math.max(...lines.map(marker => marker.length)) - 1;
  let previous = Buffer.from('\n'), pieces = null, bytes = 0;
  function append(data) {
    if (!pieces || !data.length) return;
    bytes += data.length;
    if (bytes <= maxFrameBytes) pieces.push(data);
    else pieces = null;
  }
  return chunk => {
    const joined = Buffer.concat([previous, chunk]);
    let at = 0;
    for (;;) {
      let first = -1, boundaryLength = 0;
      for (const line of lines) {
        const index = joined.indexOf(line, at);
        if (index >= 0 && (first < 0 || index < first)) { first = index; boundaryLength = line.length; }
      }
      if (first < 0) break;
      append(joined.subarray(at, first));
      if (pieces) {
        const frame = jpegFromPart(Buffer.concat(pieces, bytes));
        if (frame) return frame;
      }
      pieces = [];
      bytes = 0;
      at = first + boundaryLength;
    }
    const limit = Math.max(at, joined.length - keep);
    append(joined.subarray(at, limit));
    previous = Buffer.from(joined.subarray(limit));
    return null;
  };
}

// All viewers share one upstream socket. A late viewer starts at a complete
// multipart boundary, including when the camera splits it across TCP chunks.
export function createCameraRelay(url = cameraUrl, timeout = 8000) {
  const transport = new URL(url).protocol === 'https:' ? https : http;
  const clients = new Map();
  const waiters = new Set();
  let upstream;
  let contentType;
  let markers = [];
  let previous = Buffer.alloc(0);
  let hasData = false;
  let connectTimer;
  let boundaryToken, readFrame;
  let streamRevision = randomUUID();

  function stopIfIdle() {
    if (!clients.size && !waiters.size) stop();
  }

  function stop() {
    clearTimeout(connectTimer);
    const request = upstream;
    upstream = undefined;
    contentType = undefined;
    previous = Buffer.alloc(0);
    hasData = false;
    boundaryToken = undefined;
    readFrame = undefined;
    request?.destroy();
  }

  function fail() {
    if (hasData && clients.size) streamRevision = randomUUID();
    stop();
    for (const waiter of waiters) waiter.finish(new Error('Camera feed unavailable.'));
    for (const client of clients.keys()) {
      if (client.headersSent) client.destroy();
      else {
        client.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        client.end('Camera feed unavailable.');
      }
    }
    clients.clear();
  }

  function send(client, chunk) {
    if (client.writableLength > 2 * 1024 * 1024) {
      clients.delete(client);
      client.destroy();
      return false;
    }
    if (!client.headersSent) {
      client.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      });
    }
    client.write(chunk);
    return true;
  }

  function broadcast(chunk) {
    let joined;
    let firstBoundary;
    for (const [client, started] of clients) {
      if (started || !hasData) {
        if (send(client, chunk)) clients.set(client, true);
        continue;
      }
      if (!joined) {
        joined = Buffer.concat([previous, chunk]);
        // Some camera servers include the delimiter's "--" in the boundary parameter.
        for (const marker of markers) {
          const index = joined.indexOf(marker);
          if (index >= 0) {
            firstBoundary = index + 1;
            break;
          }
        }
      }
      if (firstBoundary !== undefined) {
        if (send(client, joined.subarray(firstBoundary))) clients.set(client, true);
      }
    }
    hasData = true;
    const tailLength = Math.max(...markers.map(marker => marker.length)) - 1;
    const tail = chunk.length >= tailLength ? chunk : Buffer.concat([previous, chunk]);
    previous = Buffer.from(tail.subarray(Math.max(0, tail.length - tailLength)));
    if (waiters.size) {
      readFrame ??= jpegReader(boundaryToken);
      const frame = readFrame(chunk);
      if (frame) {
        for (const waiter of waiters) waiter.finish(null, frame);
      }
    }
    stopIfIdle();
  }

  function connect() {
    const request = transport.get(url, { agent: false, headers: { Accept: 'multipart/x-mixed-replace' } });
    upstream = request;
    const onFailure = () => {
      if (upstream === request) fail();
    };
    connectTimer = setTimeout(onFailure, timeout);
    request.setTimeout(timeout, onFailure);
    request.on('error', onFailure);
    request.on('response', response => {
      if (request !== upstream) { response.destroy(); return; }
      clearTimeout(connectTimer);
      const type = response.headers['content-type'] ?? '';
      const boundary = /;\s*boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(type);
      const token = boundary?.[1] || boundary?.[2];
      if (response.statusCode !== 200 || !/^multipart\/x-mixed-replace\b/i.test(type) ||
          !token || token.length > 128) {
        response.destroy();
        onFailure();
        return;
      }
      contentType = type;
      boundaryToken = token;
      markers = [Buffer.from('\n--' + token)];
      if (token.startsWith('--')) markers.push(Buffer.from('\n' + token));
      response.on('data', chunk => { if (request === upstream) broadcast(chunk); });
      response.on('end', onFailure);
      response.on('error', onFailure);
      response.on('close', onFailure);
    });
  }

  return {
    get streamRevision() { return streamRevision; },
    add(client) {
      clients.set(client, false);
      client.once('close', () => {
        clients.delete(client);
        stopIfIdle();
      });
      if (!upstream) connect();
    },
    nextFrame({ signal } = {}) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(new Error('Camera capture cancelled.')); return; }
        const cancel = () => waiter.finish(new Error('Camera capture cancelled.'));
        const timer = setTimeout(() => waiter.finish(new Error('Timed out waiting for a camera frame.')), timeout);
        const waiter = { finish(error, frame) {
          clearTimeout(timer);
          signal?.removeEventListener('abort', cancel);
          waiters.delete(waiter);
          if (!waiters.size) readFrame = undefined;
          if (error) reject(error); else resolve(frame);
          stopIfIdle();
        } };
        waiters.add(waiter);
        signal?.addEventListener('abort', cancel, { once: true });
        if (!upstream) connect();
      });
    },
    close: fail,
  };
}
