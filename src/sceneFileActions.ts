import { exportSceneFiles, importSceneFiles, MAX_PACKAGE_BYTES } from './scenePackage.mjs';
import { packSceneZip, unpackSceneZip } from './sceneZip.mjs';
import { fitLegacyToolRacks, type Scene } from './scene';
import { fitLegacyEtchedHeader } from './etchedLayout';

export async function readSceneFile(file: File): Promise<Scene> {
  if (file.size > MAX_PACKAGE_BYTES) {
    throw new Error(`The scene package exceeds ${Math.floor(MAX_PACKAGE_BYTES / 1048576)} MiB.`);
  }
  const files = unpackSceneZip(new Uint8Array(await file.arrayBuffer()));
  const scene = await importSceneFiles(async path => files.get(path) ?? null);
  return fitLegacyEtchedHeader(fitLegacyToolRacks(scene));
}

function downloadName(name: string) {
  const readable = name.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '-')
    .replace(/\s+/g, ' ').replace(/^[. ]+/, '').slice(0, 100).replace(/[. ]+$/, '') || 'Untitled scene';
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(readable);
  return (reserved ? 'Scene ' : '') + readable + '.scene.zip';
}

export async function downloadSceneFile(scene: Scene) {
  const files = await exportSceneFiles(scene, {
    async loadStockImage() {
      const response = await fetch('/mark.svg');
      if (!response.ok) throw new Error('Could not load the stock image for export.');
      return new Uint8Array(await response.arrayBuffer());
    },
  });
  const bytes = packSceneZip(files);
  const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], {type: 'application/zip'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = downloadName(scene.name);
  document.body.append(link);
  try { link.click(); }
  finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
