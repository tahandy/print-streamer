// @ts-check
import { unzipSync, zipSync } from 'fflate';
import { isPackagePath, MAX_PACKAGE_BYTES } from './scenePackage.mjs';

/** @param {Map<string, Uint8Array>} files */
export function packSceneZip(files) {
  /** @type {import('fflate').Zippable} */
  const entries = Object.create(null);
  for (const [path, bytes] of files) {
    if (!isPackagePath(path)) throw new Error('Invalid package path: ' + path);
    // PNG, JPEG, GIF and WebP are already compressed.
    entries[path] = [bytes, {level: /\.(json|svg)$/i.test(path) ? 6 : 0}];
  }
  const zip = zipSync(entries);
  if (zip.byteLength > MAX_PACKAGE_BYTES) throw new Error('Scene ZIP exceeds the package size limit.');
  return zip;
}

const crcTable = Uint32Array.from({length: 256}, (_, i) => {
  let value = i;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value >>> 0;
});

/** @param {Uint8Array} bytes */
function checksum(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

// fflate handles compression and filename decoding. Its synchronous reader does
// not check ZIP checksums, so also read the central headers in the same order.
/** @param {DataView} view */
function centralDirectory(view) {
  const last = view.byteLength - 22;
  for (let i = last; i >= Math.max(0, last - 65535); i--) {
    if (view.getUint32(i, true) !== 0x06054b50 || i + view.getUint16(i + 20, true) !== last) continue;
    const start = view.getUint32(i + 16, true);
    if (view.getUint32(i + 4, true) !== 0 || start + view.getUint32(i + 12, true) !== i) break;
    return {start, end: i};
  }
  throw new Error('Invalid or incomplete scene ZIP.');
}

/** @param {Uint8Array} bytes @returns {Map<string, Uint8Array>} */
export function unpackSceneZip(bytes) {
  if (bytes.byteLength > MAX_PACKAGE_BYTES) throw new Error('Scene ZIP exceeds the package size limit.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const directory = centralDirectory(view);
  let header = directory.start;
  let expanded = 0;
  const names = new Set();
  const checks = new Map();
  const contents = unzipSync(bytes, {filter(entry) {
    if (header + 46 > directory.end || view.getUint32(header, true) !== 0x02014b50) {
      throw new Error('Invalid scene ZIP directory.');
    }
    if (view.getUint16(header + 8, true) & 1) throw new Error('Choose a ZIP without a password.');
    const crc = view.getUint32(header + 16, true);
    header += 46 + view.getUint16(header + 28, true) + view.getUint16(header + 30, true) + view.getUint16(header + 32, true);
    const path = entry.name.replaceAll('\\', '/');
    // An unpacked scene may also be a working folder containing notes or
    // other project files. Only package entries are available to the reader.
    if (path !== 'scene.json' && !path.startsWith('assets/')) return false;
    if (path.endsWith('/') && isPackagePath(path + 'directory.png')) return false;
    if (!isPackagePath(path)) throw new Error('Unexpected path in scene ZIP: ' + path);
    const folded = path.toLowerCase();
    if (names.has(folded)) throw new Error('Duplicate path in scene ZIP: ' + path);
    names.add(folded);
    expanded += entry.originalSize;
    if (expanded > MAX_PACKAGE_BYTES) throw new Error('Expanded scene ZIP exceeds the package size limit.');
    if (entry.compression === 0 && entry.originalSize !== entry.size) throw new Error('Invalid size for ' + path);
    checks.set(entry.name, {path, crc, size: entry.originalSize});
    return true;
  }});
  if (header !== directory.end) throw new Error('Incomplete scene ZIP directory.');
  const files = new Map();
  for (const [name, {path, crc, size}] of checks) {
    const blob = contents[name];
    if (!blob || blob.length !== size || checksum(blob) !== crc) throw new Error('Damaged file in scene ZIP: ' + path);
    files.set(path, blob);
  }
  if (!files.has('scene.json')) throw new Error('The ZIP must contain scene.json at its root.');
  return files;
}
