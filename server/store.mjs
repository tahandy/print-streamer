import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const empty = { revision: 0, scene: null };

export async function atomicWrite(destination, value) {
  const temp = destination + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, value, { flag: 'wx', flush: true });
    await rename(temp, destination);
  } finally { await rm(temp, { force: true }); }
}

function checkRevision(revision) {
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new RequestError(400, 'An integer revision is required.');
  }
}

export function createSceneStore(directory) {
  const cache = new Map();
  let pending = Promise.resolve();

  function serialize(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  async function read(name) {
    if (cache.has(name)) return cache.get(name);
    try {
      const envelope = JSON.parse(await readFile(join(directory, name + '.json'), 'utf8'));
      if (!Number.isSafeInteger(envelope.revision) || envelope.revision < 1 ||
          !envelope.scene || typeof envelope.scene !== 'object' || Array.isArray(envelope.scene)) {
        throw new Error('Invalid scene file.');
      }
      cache.set(name, envelope);
      return envelope;
    } catch (error) {
      if (error.code === 'ENOENT') return empty;
      throw error;
    }
  }

  async function write(name, envelope) {
    await mkdir(directory, { recursive: true });
    const destination = join(directory, name + '.json');
    await atomicWrite(destination, JSON.stringify(envelope));
    cache.set(name, envelope);
    return envelope;
  }

  async function matchDraft(revision) {
    checkRevision(revision);
    const current = await read('draft');
    if (current.revision !== revision) {
      throw new RequestError(409, 'The draft changed. Reload the current draft before saving or publishing.');
    }
    return current;
  }

  return {
    get: name => serialize(() => read(name)),
    save: ({ revision, scene }) => serialize(async () => {
      const current = await matchDraft(revision);
      if (!scene || typeof scene !== 'object' || Array.isArray(scene)) {
        throw new RequestError(400, 'A scene object is required.');
      }
      return write('draft', { revision: current.revision + 1, scene });
    }),
    publish: ({ revision }) => serialize(async () => {
      const current = await matchDraft(revision);
      if (!current.scene) throw new RequestError(409, 'Save the draft before publishing.');
      const published = await read('published');
      if (published.revision === current.revision) return published;
      return write('published', current);
    }),
  };
}
