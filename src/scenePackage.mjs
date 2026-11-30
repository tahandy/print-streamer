import { sha256 } from '@noble/hashes/sha256';

/** @typedef {import('./scene').Scene} Scene */
export const MAX_SCENE_BYTES = 16 * 1024 * 1024;
export const MAX_PACKAGE_BYTES = 64 * 1024 * 1024;

const encoder = new TextEncoder();
const imageTypes = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'], ['webp', 'image/webp'], ['svg', 'image/svg+xml'],
]);
const widgetTypes = new Set(['text', 'image', 'shape', 'progress', 'camera', 'model', 'layers', 'toolchange', 'xray']);
const requiredStrings = ['id', 'name', 'background', 'borderColor', 'color', 'text', 'src'];
const requiredNumbers = ['x', 'y', 'w', 'h', 'rotation', 'opacity', 'borderWidth', 'radius', 'fontSize'];
const optionalFlags = ['hideDuplicates', 'showPurgeTower', 'ghostLayers', 'showCameraLabel', 'filamentXray'];
const widgetEnums = {
  cameraMode: ['live', 'layer-lapse'], replaySpan: ['whole', 'recent'],
  toolLayout: ['compact', 'rack'], telemetrySource: ['demo', 'moonraker'],
  font: ['display', 'sans', 'mono'], align: ['left', 'center', 'right'],
};

/** A portable package file path, always relative and slash-separated.
 * @param {unknown} path */
export function isPackagePath(path) {
  if (path === 'scene.json') return true;
  if (typeof path !== 'string' || !path.startsWith('assets/') || path.length > 32767) return false;
  return path.slice(7).split('/').every(part => {
    if (!part || part.length > 255 || part.startsWith('.') || /[. ]$/.test(part) ||
        /[\\<>:"|?*\u0000-\u001f\u007f]|%[\da-f]{2}/i.test(part)) return false;
    const basename = part.split('.')[0].trimEnd();
    return !/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|COM[0-9¹²³]|LPT[0-9¹²³])$/i.test(basename);
  });
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fraction = value => Number.isFinite(value) && value >= 0 && value <= 1;

function validateScene(scene) {
  if (!record(scene) || scene.version !== 1) throw new Error('Expected a version 1 scene in scene.json.');
  if (scene.theme !== undefined && scene.theme !== 'etched-hinge') throw new Error('Unsupported scene theme.');
  if (scene.themeHeaderId !== undefined && typeof scene.themeHeaderId !== 'string') throw new Error('Invalid theme header.');
  if (typeof scene.name !== 'string' || typeof scene.background !== 'string' || !Array.isArray(scene.widgets) ||
      ![scene.width, scene.height].every(v => Number.isFinite(v) && v > 0) ||
      (scene.surface !== undefined && !['studio', 'solid'].includes(scene.surface))) throw new Error('Invalid scene fields or canvas dimensions.');
  const ids = new Set();
  for (const [index, widget] of scene.widgets.entries()) {
    const label = 'Widget ' + (index + 1);
    if (!record(widget) || !widgetTypes.has(widget.type)) throw new Error(label + ' has an unsupported widget type.');
    function invalid(key) { throw new Error(label + ' has an invalid ' + key + '.'); }
    for (const key of requiredStrings) if (typeof widget[key] !== 'string') invalid(key);
    for (const key of requiredNumbers) if (!Number.isFinite(widget[key])) invalid(key);
    if (!widget.id.trim() || ids.has(widget.id)) invalid('or repeated id');
    ids.add(widget.id);
    if (widget.w <= 0 || widget.h <= 0) invalid('size');
    if (!fraction(widget.opacity)) invalid('opacity');
    if (widget.otherToolLayoutHeight !== undefined && !(Number.isFinite(widget.otherToolLayoutHeight) && widget.otherToolLayoutHeight > 0)) invalid('otherToolLayoutHeight');
    for (const key of ['borderWidth', 'radius', 'fontSize']) if (widget[key] < 0) invalid(key);
    for (const key of ['visible', 'locked', 'rotating']) if (typeof widget[key] !== 'boolean') invalid(key);
    for (const key of optionalFlags) if (widget[key] !== undefined && typeof widget[key] !== 'boolean') invalid(key);
    for (const [key, values] of Object.entries(widgetEnums)) if (widget[key] !== undefined && !values.includes(widget[key])) invalid(key);
    if (widget.futureLayerOpacity !== undefined && !fraction(widget.futureLayerOpacity)) invalid('futureLayerOpacity');
    if (widget.xrayNormalTurns !== undefined && !(Number.isSafeInteger(widget.xrayNormalTurns) && widget.xrayNormalTurns >= 1)) invalid('xrayNormalTurns');
    if (widget.xrayZoom !== undefined && !(Number.isFinite(widget.xrayZoom) && widget.xrayZoom >= 1 && widget.xrayZoom <= 12)) invalid('xrayZoom');
    for (const key of ['xrayFocusX', 'xrayFocusY']) if (widget[key] !== undefined && !fraction(widget[key])) invalid(key);
    for (const key of ['liveSeconds', 'replaySeconds']) {
      if (widget[key] !== undefined && !(Number.isFinite(widget[key]) && widget[key] > 0)) invalid(key);
    }
    if (widget.crop !== undefined) {
      const c = widget.crop;
      if (!record(c) || ![c.x, c.y, c.width, c.height].every(fraction) || c.width <= 0 || c.height <= 0 ||
          c.x + c.width > 1 + 1e-9 || c.y + c.height > 1 + 1e-9) invalid('crop');
    }
  }
}

function emptyArtwork(scene) {
  return { ...scene, widgets: scene.widgets.map(widget => widget.type === 'image' ? { ...widget, src: '' } : widget) };
}

function envelopeBytes(scene) {
  return encoder.encode(JSON.stringify({ revision: Number.MAX_SAFE_INTEGER, scene })).byteLength;
}

function checkSize(size) {
  if (size > MAX_SCENE_BYTES) throw new Error('Artwork and layout exceed the 16 MiB stored scene limit.');
}

function dataUrlSize(mime, bytes) {
  return ('data:' + mime + ';base64,').length + 4 * Math.ceil(bytes.byteLength / 3);
}

function base64(bytes) {
  const parts = [];
  // Keep each intermediate string small and encode multiples of three bytes.
  for (let i = 0; i < bytes.length; i += 24576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  }
  return parts.join('');
}

function decodedData(source, label) {
  const comma = source.indexOf(',');
  if (!/^data:/i.test(source) || comma < 0) throw new Error(label + ' requires embedded PNG, JPEG, WebP, GIF or SVG artwork.');
  const [type, ...parameters] = source.slice(5, comma).toLowerCase().split(';');
  const mime = type.trim() === 'image/jpg' ? 'image/jpeg' : type.trim();
  const extension = [...imageTypes].find(([, value]) => value === mime)?.[0];
  if (!extension) throw new Error(label + ' has an unsupported image MIME type.');
  const body = source.slice(comma + 1);
  if (parameters.includes('base64')) {
    try {
      const binary = atob(body.includes('%') ? decodeURIComponent(body) : body);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
      return { bytes, mime, extension };
    } catch { throw new Error(label + ' has invalid base64 artwork.'); }
  }
  // Decode percent escapes as bytes. Unescaped Unicode in SVG source is UTF-8.
  const utf8 = encoder.encode(body), decoded = new Uint8Array(utf8.length);
  let size = 0;
  for (let i = 0; i < utf8.length; i++) {
    if (utf8[i] === 37 && i + 2 < utf8.length) {
      const digits = String.fromCharCode(utf8[i + 1], utf8[i + 2]);
      if (/^[\da-f]{2}$/i.test(digits)) { decoded[size++] = parseInt(digits, 16); i += 2; continue; }
    }
    decoded[size++] = utf8[i];
  }
  return { bytes: decoded.subarray(0, size), mime, extension };
}

function assetSlug(name) {
  const plain = name.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '');
  return plain.replace(/[^a-z0-9]+/g, '-').slice(0, 64).replace(/^-+|-+$/g, '') || 'artwork';
}

function imageLabel(widget) {
  return 'Image "' + (widget.name || widget.id) + '"';
}

function hasSvgRoot(text) {
  let rest = text.trimStart();
  while (rest.startsWith('<?') || rest.startsWith('<!--') || rest.startsWith('<!DOCTYPE')) {
    let end;
    if (rest.startsWith('<!DOCTYPE')) {
      const doctype = /^<!DOCTYPE\s+svg\b(?:[^>\[]|\[[^\]]*\])*>/.exec(rest);
      if (!doctype) return false;
      end = doctype[0].length;
    } else {
      const delimiter = rest.startsWith('<?') ? '?>' : '-->';
      const closing = rest.indexOf(delimiter);
      if (closing < 0) return false;
      end = closing + delimiter.length;
    }
    rest = rest.slice(end).trimStart();
  }
  return /^<(?:[\w.-]+:)?svg(?=[\s/>])/.test(rest);
}

function matchesImageType(bytes, mime) {
  const ascii = (offset, value) => Array.from(value).every((char, i) => bytes[offset + i] === char.charCodeAt(0));
  switch (mime) {
    case 'image/png': return [137,80,78,71,13,10,26,10].every((n,i) => bytes[i] === n);
    case 'image/jpeg': return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case 'image/gif': return ascii(0, 'GIF87a') || ascii(0, 'GIF89a');
    case 'image/webp': return ascii(0, 'RIFF') && ascii(8, 'WEBP');
    case 'image/svg+xml': {
      const encoding = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 60 && bytes[1] === 0)
        ? 'utf-16le' : (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 60)
        ? 'utf-16be' : 'utf-8';
      const decoder = new TextDecoder(encoding);
      const prefix = decoder.decode(bytes.subarray(0, 4096));
      return hasSvgRoot(prefix) || (bytes.length > 4096 && hasSvgRoot(decoder.decode(bytes)));
    }
    default: return false;
  }
}

/** @param {Scene} scene
 * @param {{loadStockImage?: () => Promise<Uint8Array>}} [options]
 * @returns {Promise<Map<string, Uint8Array>>} */
export async function exportSceneFiles(scene, {loadStockImage} = {}) {
  validateScene(scene);
  const portable = emptyArtwork(scene);
  let expanded = envelopeBytes(portable);
  let stored = expanded;
  checkSize(stored);
  const assets = new Map(), sources = new Map(), byDigest = new Map();
  for (const [i, widget] of scene.widgets.entries()) {
    if (widget.type !== 'image' || !widget.src) continue;
    let entry = sources.get(widget.src);
    if (!entry) {
      const label = imageLabel(widget);
      checkSize(stored + widget.src.length);
      const sourceBytes = encoder.encode(JSON.stringify(widget.src)).byteLength - 2;
      checkSize(stored + sourceBytes);
      let image;
      if (widget.src === '/mark.svg') {
        let bytes;
        try { bytes = await loadStockImage?.(); }
        catch (cause) { throw new Error(label + ' could not load stock artwork /mark.svg.', {cause}); }
        if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error(label + ' is missing its stock artwork, /mark.svg.');
        image = { bytes, mime: 'image/svg+xml', extension: 'svg' };
      } else image = decodedData(widget.src, label);
      if (!image.bytes.length) throw new Error(label + ' has empty artwork.');
      const length = dataUrlSize(image.mime, image.bytes);
      checkSize(expanded + length);
      if (!matchesImageType(image.bytes, image.mime)) throw new Error(label + ' does not contain recognizable ' + image.mime + ' artwork.');
      const hash = sha256(image.bytes);
      const digest = Array.from(hash, value => value.toString(16).padStart(2, '0')).join('');
      const key = image.mime + '/' + digest;
      let path = byDigest.get(key);
      if (!path) {
        const stem = 'assets/' + assetSlug(widget.name) + '-';
        path = stem + digest.slice(0, 16) + '.' + image.extension;
        if (assets.has(path)) path = stem + digest + '.' + image.extension;
        byDigest.set(key, path);
        assets.set(path, image.bytes);
      }
      entry = {path, length, sourceBytes};
      sources.set(widget.src, entry);
    }
    stored += entry.sourceBytes;
    checkSize(stored);
    expanded += entry.length;
    checkSize(expanded);
    portable.widgets[i].src = entry.path;
  }
  const json = encoder.encode(JSON.stringify(portable, null, 2) + '\n');
  if (json.byteLength + [...assets.values()].reduce((n,b) => n + b.byteLength, 0) > MAX_PACKAGE_BYTES) {
    throw new Error('Scene package exceeds 64 MiB.');
  }
  return new Map([['scene.json', json], ...assets]);
}

/** @param {(path: string) => Promise<Uint8Array | null>} readFile
 * @returns {Promise<Scene>} */
export async function importSceneFiles(readFile) {
  let raw;
  try { raw = await readFile('scene.json'); }
  catch (cause) { throw new Error('Could not read scene.json.', {cause}); }
  if (!(raw instanceof Uint8Array)) throw new Error('Missing scene.json.');
  if (raw.byteLength > MAX_PACKAGE_BYTES) throw new Error('Scene package exceeds 64 MiB.');
  let scene;
  try { scene = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(raw)); }
  catch { throw new Error('scene.json must contain valid UTF-8 JSON.'); }
  validateScene(scene);
  const refs = new Map(), spellings = new Set();
  for (const widget of scene.widgets) {
    const path = widget.src;
    if (widget.type !== 'image' || !path) continue;
    const label = imageLabel(widget);
    if (!isPackagePath(path) || !path.startsWith('assets/')) throw new Error(label + ' must reference a relative file inside assets/.');
    const extension = path.split('.').at(-1).toLowerCase();
    const mime = imageTypes.get(extension);
    if (!mime) throw new Error(label + ' has an unsupported artwork type at ' + path + '.');
    if (!refs.has(path)) {
      const folded = path.toLowerCase();
      if (spellings.has(folded)) throw new Error(label + ' has an ambiguous artwork path at ' + path + '.');
      spellings.add(folded);
      refs.set(path, {mime, widgets:[]});
    }
    refs.get(path).widgets.push(widget);
  }
  let expanded = envelopeBytes(emptyArtwork(scene)), packageSize = raw.byteLength;
  checkSize(expanded);
  for (const [path, {mime, widgets}] of refs) {
    const label = imageLabel(widgets[0]);
    let bytes;
    try { bytes = await readFile(path); }
    catch (cause) { throw new Error(label + ' could not read ' + path + '.', {cause}); }
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error(label + ' has missing or empty artwork at ' + path + '.');
    packageSize += bytes.byteLength;
    if (packageSize > MAX_PACKAGE_BYTES) throw new Error('Scene package exceeds 64 MiB.');
    // The on-disk scene repeats the embedded URL in every referring widget.
    // Check the multiplied length before allocating any encoded image strings.
    expanded += widgets.length * dataUrlSize(mime, bytes);
    checkSize(expanded);
    if (!matchesImageType(bytes, mime)) throw new Error(label + ' expects ' + mime + ' artwork at ' + path + '. Check its file type.');
    const url = 'data:' + mime + ';base64,' + base64(bytes);
    for (const widget of widgets) widget.src = url;
  }
  return scene;
}
