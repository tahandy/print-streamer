import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const converter = fileURLToPath(new URL('../model/convert.mjs', import.meta.url));
const hashPattern = /^[0-9a-f]{64}$/;
const assets = new Set(['dragon.glb.gz', 'dragon-filaments.glb.gz', 'tower.glb.gz', 'dragon.json',
  'dragon-xray.json.gz', 'dragon.png', 'dragon-unique.png', 'dragon-with-tower.png', 'dragon-unique-with-tower.png']);

function convert(input, output, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(process.execPath, [converter, input, output], {
      windowsHide:true, stdio:['ignore', 'ignore', 'pipe'],
    });
    let detail = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { detail = (detail + chunk).slice(-8192); });
    const stop = () => child.kill();
    signal.addEventListener('abort', stop, {once:true});
    child.on('error', reject);
    child.once('close', code => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) reject(signal.reason);
      else if (code === 0) resolve();
      else {
        const reason = detail.match(/^Error: (.+)$/m)?.[1]?.trim();
        const known = /^(Invalid slicer filament palette|The converter currently supports|Nonplanar object extrusion|No object extrusions|Invalid tool or extrusion dimensions|Object exceeds the preview converter memory budget)/.test(reason ?? '');
        reject(new ModelConversionError(known ? reason : 'Could not convert this G-code into a print model.'));
      }
    });
  });
}

export class ModelConversionError extends Error {}

export function createPrintModels(dataDir, distDir) {
  const directory = join(dataDir, 'models', 'v1');
  const builtIn = readFile(join(distDir, 'model', 'dragon.json'), 'utf8')
    .then(text => JSON.parse(text).sourceSha256).catch(() => null);

  async function prune(current) {
    const entries = await readdir(directory, {withFileTypes:true});
    const others = await Promise.all(entries.filter(e => e.isDirectory() && hashPattern.test(e.name) && e.name !== current)
      .map(async e => ({path:join(directory, e.name), time:(await stat(join(directory, e.name))).mtimeMs})));
    // Keep the current print and three recently used models for reprints.
    for (const item of others.sort((a,b) => b.time-a.time).slice(3)) await rm(item.path, {recursive:true, force:true});
  }

  async function prepare(filename, download, signal, verified) {
    await mkdir(directory, {recursive:true});
    const work = await mkdtemp(join(directory, 'work-'));
    try {
      const input = join(work, 'source.gcode');
      const hash = await download(input);
      signal.throwIfAborted();
      verified(hash);
      if (hash === await builtIn) return '/model';
      const target = join(directory, hash);
      const baseUrl = '/api/models/v1/' + hash;
      try {
        const now = new Date();
        await utimes(target, now, now);
        return baseUrl;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const output = join(work, 'assets');
      await convert(input, output, signal);
      const manifestPath = join(output, 'dragon.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      if (manifest.sourceSha256 !== hash) throw new Error('Converted model identity mismatch.');
      manifest.sourceFile = basename(filename);
      await writeFile(manifestPath, JSON.stringify(manifest));
      signal.throwIfAborted();
      // Only fully built directories become visible to viewers.
      try { await rename(output, target); }
      catch (error) { if (!['EEXIST','ENOTEMPTY'].includes(error.code)) throw error; }
      await prune(hash).catch(error => console.warn('Print model cache:', error.message));
      return baseUrl;
    } finally { await rm(work, {recursive:true, force:true, maxRetries:3}); }
  }

  function assetPath(path) {
    const match = /^\/api\/models\/v1\/([a-f0-9]{64})\/([^/]+)$/.exec(path);
    return match && assets.has(match[2]) ? '/' + match[1] + '/' + match[2] : null;
  }
  return {prepare, directory, assetPath};
}
