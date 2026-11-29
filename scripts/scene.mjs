import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exportSceneFiles, importSceneFiles } from '../src/scenePackage.mjs';
import { packSceneZip, unpackSceneZip } from '../src/sceneZip.mjs';
import { folderReader, readArchive, writeArchive, writeFolder } from './scene-files.mjs';

const help = [
  'npm run scene -- export <folder|file.zip> [--published]',
  'npm run scene -- import <folder|file.zip>',
  '',
  'Export saves the current draft by default. Import saves a new draft revision.',
  'Use PORT to select a local Print Streamer server. The default port is 4173.',
].join('\n');

function options(argv) {
  const [action, ...args] = argv;
  if (!['import', 'export'].includes(action)) return null;
  const published = args.includes('--published');
  const names = args.filter(value => value !== '--published');
  if (names.length !== 1 || !names[0] || names[0].startsWith('-') || args.length !== 1 + Number(published) ||
      (published && action !== 'export')) return null;
  return { action, published, path: resolve(names[0]) };
}

async function envelope(origin, endpoint, init) {
  let response;
  try { response = await fetch(origin + '/api/' + endpoint, { ...init, redirect: 'error', signal: AbortSignal.timeout(30000) }); }
  catch { throw new Error('Could not reach ' + origin + '. Start Print Streamer with npm start and check PORT.'); }
  const result = await response.json().catch(() => null);
  if (response.status === 409) throw new Error('The draft changed during import. Review the current draft and rerun the import.');
  if (!response.ok) throw new Error(result?.error || 'Print Streamer returned HTTP ' + response.status);
  if (!result || !Number.isSafeInteger(result.revision) || result.revision < 0 || !Object.hasOwn(result, 'scene')) {
    throw new Error('Invalid scene response from ' + origin);
  }
  return result;
}

export async function runScene(argv, { port = process.env.PORT ?? '4173', log = console.log, error = console.error } = {}) {
  if (argv.includes('--help') || argv.includes('-h')) { log(help); return 0; }
  const config = options(argv);
  if (!config) { error(help); return 2; }
  if (!/^\d+$/.test(String(port)) || Number(port) < 1 || Number(port) > 65535) {
    error('PORT must be a local TCP port from 1 through 65535.');
    return 2;
  }
  const origin = 'http://127.0.0.1:' + Number(port);
  const archive = extname(config.path).toLowerCase() === '.zip';
  try {
    const source = config.published ? 'published' : 'draft';
    const current = await envelope(origin, source);
    if (config.action === 'export') {
      if (!current.scene) {
        const step = config.published ? 'Publish a scene' : 'Save a draft';
        throw new Error(step + ' in ' + origin + '/editor before exporting.');
      }
      const files = await exportSceneFiles(current.scene, {
        loadStockImage: () => readFile(new URL('../public/mark.svg', import.meta.url)),
      });
      if (archive) await writeArchive(config.path, packSceneZip(files));
      else await writeFolder(config.path, files);
      log('Exported ' + source + ' revision ' + current.revision + ' to ' + config.path);
    } else {
      let readPackageFile;
      if (archive) {
        const bytes = await readArchive(config.path);
        if (!bytes) throw new Error('Archive does not exist: ' + config.path);
        const files = unpackSceneZip(bytes);
        readPackageFile = name => files.get(name) ?? null;
      } else readPackageFile = await folderReader(config.path);
      const scene = await importSceneFiles(readPackageFile);
      const saved = await envelope(origin, 'draft', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: current.revision, scene }),
      });
      log('Imported ' + config.path + ' into draft revision ' + saved.revision);
    }
    return 0;
  } catch (cause) { error(cause.message); return 1; }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = await runScene(process.argv.slice(2));
}
