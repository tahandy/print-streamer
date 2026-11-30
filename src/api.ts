import { fitLegacyToolRacks, type Scene } from './scene';
import { fitLegacyEtchedHeader } from './etchedLayout';

export interface SceneRecord {
  revision: number;
  scene: Scene | null;
}

async function unpack(response: Response): Promise<SceneRecord> {
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || `Scene request failed (HTTP ${response.status}).`);
  }
  const result: SceneRecord = await response.json();
  if (!Number.isSafeInteger(result.revision) || (result.scene !== null &&
      (result.scene?.version !== 1 || !Array.isArray(result.scene.widgets) ||
      !(result.scene.width > 0 && result.scene.height > 0)))) {
    throw new Error('This scene format cannot be opened by this version of Print Streamer.');
  }
  return result.scene ? {...result, scene:fitLegacyEtchedHeader(fitLegacyToolRacks(result.scene))} : result;
}

export async function getScene(which: 'draft' | 'published', etag?: string, signal?: AbortSignal) {
  const response = await fetch(`/api/${which}`, {
    headers: etag ? { 'If-None-Match': etag } : {}, cache: 'no-store', signal,
  });
  if (response.status === 304) return null;
  return { record: await unpack(response), etag: response.headers.get('ETag') ?? undefined };
}

export function createWriter(initial: SceneRecord) {
  let revision = initial.revision;
  let lastSaved = initial.scene;
  let pending = Promise.resolve();
  function serialize(operation: () => Promise<void>) {
    const next = pending.then(operation);
    pending = next.catch(() => {});
    return next;
  }
  async function save(scene: Scene) {
    if (scene === lastSaved) return;
    const response = await fetch('/api/draft', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({revision, scene}),
    });
    if (response.status === 409) {
      const current = await getScene('draft');
      if (current && JSON.stringify(current.record.scene) === JSON.stringify(scene)) {
        revision = current.record.revision;
        lastSaved = scene;
        return;
      }
    }
    revision = (await unpack(response)).revision;
    lastSaved = scene;
  }
  return {
    saveDraft: (scene: Scene) => serialize(() => save(scene)),
    publish: (scene: Scene) => serialize(async () => {
      await save(scene);
      await unpack(await fetch('/api/published', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({revision}),
      }));
    }),
  };
}
