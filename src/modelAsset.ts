import type { Group, Mesh } from 'three';

export const MODEL_URL = '/model/dragon.glb.gz';

async function loadModel(url: string) {
  const [{ GLTFLoader }, response] = await Promise.all([
    import('three/addons/loaders/GLTFLoader.js'),
    fetch(url),
  ]);
  if (!response.ok) throw new Error('Dragon model unavailable');
  const data = await response.arrayBuffer();
  // Some static servers apply Content-Encoding themselves.
  const compressed = new Uint8Array(data)[0] === 0x1f;
  const glb = compressed
    ? await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : data;
  return (await new GLTFLoader().parseAsync(glb, '/model/')).scene;
}

// Editors may display the same widget in several places. Share immutable
// geometry, while each viewport owns its camera, scene, and WebGL context.
const cache = new Map<string, { scene: Promise<Group>; users: number }>();
export function acquireModel(url: string) {
  const entry = cache.get(url) ?? { scene: loadModel(url), users: 0 };
  cache.set(url, entry);
  entry.users++;
  return {
    scene: entry.scene,
    release() {
      if (--entry.users > 0) return;
      entry.scene.then(scene => {
        if (entry.users > 0 || cache.get(url) !== entry) return;
        cache.delete(url);
        scene.traverse(object => {
          const mesh = object as Mesh;
          if (!mesh.isMesh) return;
          mesh.geometry.dispose();
          const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const material of materials) material.dispose();
        });
      }).catch(() => { if (cache.get(url) === entry && entry.users === 0) cache.delete(url); });
    },
  };
}
