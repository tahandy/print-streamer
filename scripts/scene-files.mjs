import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isPackagePath, MAX_PACKAGE_BYTES } from '../src/scenePackage.mjs';

async function inspect(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function directory(path, create) {
  let info = await inspect(path);
  if (!info && create) {
    await mkdir(path, { recursive: true });
    info = await lstat(path);
  }
  if (!info?.isDirectory() || info.isSymbolicLink()) throw new Error('Expected a regular directory at ' + path);
  return realpath(path);
}

function confined(root, path) {
  const sub = relative(root, path);
  return Boolean(sub && sub !== '..' && !sub.startsWith('..' + sep) && !isAbsolute(sub));
}

async function packageFile(root, name, createParents = false) {
  if (!isPackagePath(name)) throw new Error('Invalid package path: ' + name);
  const parts = name.split('/');
  const path = resolve(root, ...parts);
  if (!confined(root, path)) throw new Error('Package path escapes its directory: ' + name);
  let parent = root;
  for (const part of parts.slice(0, -1)) {
    parent = join(parent, part);
    const info = await inspect(parent);
    if (!info && !createParents) return path;
    const actual = await directory(parent, createParents);
    if (!confined(root, actual)) throw new Error('Package directory escapes its root: ' + name);
  }
  return path;
}

// Bound the read even when another process grows or replaces the file.
async function readRegular(path, limit, root) {
  const before = await inspect(path);
  if (!before) return null;
  if (before.isSymbolicLink() || !before.isFile()) throw new Error('Expected a regular file at ' + path);
  if (root && !confined(root, await realpath(path))) throw new Error('Package file escapes its root: ' + path);
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.dev !== before.dev || info.ino !== before.ino) throw new Error('File changed: ' + path);
    if (info.size > limit) throw new Error('Package exceeds the size limit: ' + path);
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error('File changed: ' + path);
      offset += bytesRead;
    }
    if ((await handle.read(Buffer.alloc(1), 0, 1, offset)).bytesRead) throw new Error('File changed: ' + path);
    return bytes;
  } finally { await handle.close(); }
}

export async function folderReader(path) {
  const root = await directory(path, false);
  const cache = new Map();
  let remaining = MAX_PACKAGE_BYTES;
  return async name => {
    if (cache.has(name)) return cache.get(name);
    const value = await readRegular(await packageFile(root, name), remaining, root);
    remaining -= value?.byteLength ?? 0;
    cache.set(name, value);
    return value;
  };
}

export const readArchive = path => readRegular(path, MAX_PACKAGE_BYTES);

async function atomicReplace(path, bytes) {
  const existing = await inspect(path);
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) throw new Error('Expected a regular file at ' + path);
  const tmp = join(dirname(path), '.print-streamer-' + randomUUID() + '.tmp');
  const file = await open(tmp, 'wx');
  try {
    try { await file.writeFile(bytes); await file.sync(); }
    finally { await file.close(); }
    await rename(tmp, path);
  } finally { await rm(tmp, { force: true }); }
}

export async function writeArchive(path, bytes) {
  const parent = await directory(dirname(path), true);
  await atomicReplace(join(parent, basename(path)), bytes);
}

function recognizableManifest(bytes) {
  try {
    const scene = JSON.parse(bytes.toString('utf8'));
    return scene?.version === 1 && typeof scene.name === 'string' &&
      Number.isFinite(scene.width) && Number.isFinite(scene.height) && Array.isArray(scene.widgets);
  } catch { return false; }
}

async function existingAsset(root, path, bytes) {
  const info = await inspect(path);
  if (!info) return false;
  if (!info.isFile() || info.isSymbolicLink() || info.size !== bytes.length ||
      !(await readRegular(path, bytes.length, root))?.equals(bytes)) {
    throw new Error('An existing file conflicts with this asset: ' + path);
  }
  return true;
}

export async function writeFolder(path, files) {
  const root = await directory(path, true);
  const manifest = await packageFile(root, 'scene.json');
  const previous = await readRegular(manifest, MAX_PACKAGE_BYTES, root);
  if (previous && !recognizableManifest(previous)) throw new Error('An unrelated scene.json already exists at ' + root);
  const additions = [];
  for (const [name, bytes] of files) {
    if (name === 'scene.json') continue;
    const target = await packageFile(root, name);
    if (!await existingAsset(root, target, bytes)) additions.push([name, bytes]);
  }
  // Assets have content-specific names. An existing manifest remains usable
  // throughout export, including when a disk error interrupts a later write.
  for (const [name, bytes] of additions) {
    const target = await packageFile(root, name, true);
    let handle;
    try { handle = await open(target, 'wx'); }
    catch (error) {
      if (error.code === 'EEXIST' && await existingAsset(root, target, bytes)) continue;
      throw error;
    }
    try {
      try { await handle.writeFile(bytes); await handle.sync(); }
      finally { await handle.close(); }
    } catch (error) { await rm(target, { force: true }); throw error; }
  }
  await atomicReplace(manifest, files.get('scene.json'));
}
