import { useEffect, useMemo, useRef, useState } from 'react';
import type { Group, Mesh } from 'three';
import type { LayerProgress } from './dragonLayers';

const TURN = 2 * Math.PI;
const MODEL_URL = '/model/dragon.glb.gz';
const TOWER_URL = '/model/tower.glb.gz';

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
function acquireModel(url: string) {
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

interface DragonOptions extends LayerProgress { rotating?: boolean; hideDuplicates?: boolean; showPurgeTower?: boolean }
export function Dragon({ rotating = true, hideDuplicates = false, showPurgeTower = false,
  completedZMm = null, futureOpacity = 0.25, trackingSourceSha256 }: DragonOptions) {
  const host = useRef<HTMLDivElement>(null);
  const spin = useRef(rotating);
  const view = useMemo(() => ({hideDuplicates, showPurgeTower, completedZMm, futureOpacity, trackingSourceSha256}),
    [hideDuplicates, showPurgeTower, completedZMm, futureOpacity, trackingSourceSha256]);
  const requested = useRef(view);
  const redraw = useRef<(() => void) | null>(null);
  const [presentation, setPresentation] = useState<{view: typeof view | null; message: string}>({view:null, message:''});
  const tracking = completedZMm != null;
  const lastView = presentation.view;
  // Keep the last 3D frame during slider/layer updates until the next frame is
  // drawn. Switching model identity or presentation mode requires a fresh view.
  const ready = lastView !== null && lastView.showPurgeTower === showPurgeTower
    && lastView.trackingSourceSha256 === trackingSourceSha256 && (lastView.completedZMm != null) === tracking;
  useEffect(() => {
    spin.current = rotating;
    requested.current = view;
    redraw.current?.();
  }, [rotating, view]);

  useEffect(() => {
    const viewport = host.current;
    if (!viewport) return;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'width:100%;height:100%;display:block;';
    let active = true;
    let release: (() => void) | undefined;
    let releaseTower: (() => void) | undefined;
    let cleanup: (() => void) | undefined;
    let presentedView: typeof view | null = null, message = '';
    setPresentation({view:null, message:''});
    function present(next: typeof view | null, text = '') {
      if (next === presentedView && text === message) return;
      presentedView = next; message = text;
      if (active) setPresentation({view:next, message:text});
    }

    async function start(container: HTMLDivElement) {
      const [THREE, { createLayerRenderer }] = await Promise.all([import('three'), import('./dragonLayers')]);
      if (!active) return;
      const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
      renderer.localClippingEnabled = true;
      renderer.setClearColor(0, 0);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      container.appendChild(canvas);
      const stopRenderer = () => {
        renderer.dispose();
        renderer.forceContextLoss();
        canvas.remove();
      };
      cleanup = stopRenderer;
      const asset = acquireModel(MODEL_URL);
      release = asset.release;
      const source = await asset.scene;
      if (!active) return;
      const scene = new THREE.Scene();
      const layers = createLayerRenderer(source);
      cleanup = () => { layers.dispose(); stopRenderer(); };
      const dragon = layers.instantiate(source);
      scene.add(dragon);
      scene.add(new THREE.HemisphereLight(0xffffff, 0x8593a0, 1.35));
      const key = new THREE.DirectionalLight(0xffffff, 2.25);
      key.position.set(-60, 85, 65);
      const fill = new THREE.DirectionalLight(0xe1edff, 1.0);
      fill.position.set(50, 50, -75);
      scene.add(key, fill);
      const camera = new THREE.OrthographicCamera(-60, 60, 60, -60, 0.1, 500);
      const elevation = source.userData.elevation as number;
      camera.position.set(0, Math.sin(elevation) * 200, Math.cos(elevation) * 200);
      camera.lookAt(0, 0, 0);
      type Orbit = [number, number, number, number][];
      const fullOrbit = source.userData.orbit as Orbit;
      const uniqueOrbit = source.userData.uniqueOrbit as Orbit;
      const duplicates = dragon.children.filter(child => child.userData.duplicateOf);
      let tower: Group | undefined;
      let retryTower = 0;
      let angle = 0.61, width = 0, height = 0, frame = 0, lastDraw = 0, onScreen = true;
      let graphicsLost = false;
      let lastSizeCheck = -Infinity, bufferWidth = 0, bufferHeight = 0;
      let applied: typeof view | null = null;
      function queue() {
        if (active && !frame && !graphicsLost && !document.hidden && onScreen) frame = requestAnimationFrame(draw);
      }
      function draw(now: number) {
        frame = 0;
        if (!active || !onScreen || document.hidden || !width || !height) return;
        if (renderer.getContext().isContextLost()) {
          graphicsLost = true;
          present(null, 'Layer preview unavailable · graphics context lost');
          return;
        }
        if (lastDraw && now - lastDraw < 1000/24 - 1) { queue(); return; }
        const settings = requested.current;
        if (applied !== settings) {
          const issue = layers.apply(settings);
          if (issue) { present(null, issue); return; }
          applied = settings;
        }
        // The editor scales a logical broadcast canvas down to fit its panel.
        // Allocate pixels for the actual preview size, including after zooming.
        if (now - lastSizeCheck >= 1000) {
          const rect = container.getBoundingClientRect();
          const scale = Math.min(1, (rect.width + rect.height) / (width + height));
          const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
          if (w !== bufferWidth || h !== bufferHeight) {
            renderer.setSize(w, h, false);
            bufferWidth = w; bufferHeight = h;
          }
          lastSizeCheck = now;
        }
        if (lastDraw && spin.current) angle = (angle + Math.min(now - lastDraw, 125) * TURN / 32000) % TURN;
        lastDraw = now;
        dragon.rotation.y = angle;
        for (const child of duplicates) child.visible = !settings.hideDuplicates;
        const orbit = settings.hideDuplicates ? uniqueOrbit : fullOrbit;
        if (settings.showPurgeTower && source.userData.hasPurgeTower && !tower) {
          if (!releaseTower && !retryTower) {
            const asset = acquireModel(TOWER_URL);
            releaseTower = asset.release;
            asset.scene.then(scene => {
              if (!active) return;
              if (scene.userData.sourceSha256 !== source.userData.sourceSha256) throw new Error('Tower belongs to a different G-code file.');
              tower = layers.instantiate(scene);
              dragon.add(tower);
              applied = null;
              lastDraw = 0;
              queue();
            }).catch(error => {
              if (!active) return;
              releaseTower?.(); releaseTower = undefined;
              present(null, 'Layer preview unavailable · purge tower offline');
              console.warn('Purge tower unavailable.', error);
              retryTower = window.setTimeout(() => { retryTower = 0; queue(); }, 7000);
            });
          }
          return;
        }
        if (tower) tower.visible = settings.showPurgeTower;
        const step = angle / TURN * orbit.length, index = Math.floor(step);
        const a = orbit[index], b = orbit[(index + 1) % orbit.length];
        const view = a.map((v,k) => v + (b[k]-v) * (step-index));
        if (tower?.visible) {
          const bounds = tower.userData.orbit as Orbit;
          const p = bounds[index], q = bounds[(index + 1) % bounds.length];
          for (let k=0; k<4; k++) {
            const edge = p[k] + (q[k]-p[k]) * (step-index);
            view[k] = k % 2 ? Math.max(view[k], edge) : Math.min(view[k], edge);
          }
        }
        const [left,right,bottom,top] = view;
        const aspect = width / height;
        const halfHeight = Math.max((right-left)/aspect, top-bottom) / (2*0.92);
        const cx = (left+right)/2, cy = (bottom+top)/2;
        camera.left = cx - halfHeight*aspect; camera.right = cx + halfHeight*aspect;
        camera.bottom = cy - halfHeight; camera.top = cy + halfHeight;
        camera.updateProjectionMatrix();
        renderer.render(scene, camera);
        present(settings);
        if (spin.current) queue();
      }
      const resize = new ResizeObserver(([entry]) => {
        width = entry.contentRect.width; height = entry.contentRect.height;
        lastDraw = 0; lastSizeCheck = -Infinity;
        queue();
      });
      const intersection = new IntersectionObserver(([entry]) => { onScreen = entry.isIntersecting; lastDraw = 0; queue(); });
      const visibility = () => { lastDraw = 0; queue(); };
      const contextLost = (event: Event) => {
        event.preventDefault();
        cancelAnimationFrame(frame); frame = 0; graphicsLost = true;
        present(null, 'Layer preview unavailable · graphics context lost');
      };
      const contextRestored = () => { graphicsLost = false; lastDraw = 0; queue(); };
      resize.observe(container);
      intersection.observe(container);
      document.addEventListener('visibilitychange', visibility);
      canvas.addEventListener('webglcontextlost', contextLost);
      canvas.addEventListener('webglcontextrestored', contextRestored);
      redraw.current = () => { lastDraw = 0; queue(); };
      cleanup = () => {
        redraw.current = null;
        cancelAnimationFrame(frame);
        clearTimeout(retryTower);
        resize.disconnect(); intersection.disconnect();
        canvas.removeEventListener('webglcontextlost', contextLost);
        canvas.removeEventListener('webglcontextrestored', contextRestored);
        document.removeEventListener('visibilitychange', visibility);
        layers.dispose();
        stopRenderer();
      };
    }
    start(viewport).catch(error => {
      if (!active) return;
      cleanup?.(); release?.(); releaseTower?.();
      cleanup = undefined; release = undefined; releaseTower = undefined;
      present(null, 'Layer preview unavailable · 3D renderer offline');
      console.warn('3D model unavailable.', error);
    });
    return () => { active = false; cleanup?.(); release?.(); releaseTower?.(); };
  }, []);

  const description = tracking
    ? ready ? 'Layer preview showing completed and upcoming print geometry' : presentation.message || 'Loading layer preview'
    : hideDuplicates ? 'Distinct printed objects in their filament colors' : 'All printed objects in their plate arrangement and filament colors';
  return <div role="img" aria-label={description}
    style={{ width: '100%', height: '100%', position: 'relative', pointerEvents: 'none' }}>
    {!tracking && <img src={'/model/dragon' + (hideDuplicates ? '-unique' : '') + (showPurgeTower ? '-with-tower' : '') + '.png'} alt="" draggable={false}
      style={{ display: ready ? 'none' : 'block', width: '100%', height: '100%', objectFit: 'contain' }} />}
    {tracking && !ready && <span style={{position:'absolute', inset:0, display:'grid', placeItems:'center', textAlign:'center'}}>
      {presentation.message || 'Loading layer preview…'}
    </span>}
    <div ref={host} style={{ position: 'absolute', inset: 0, visibility: ready ? 'visible' : 'hidden' }} />
  </div>;
}
