import { useEffect, useMemo, useRef, useState } from 'react';
import type { Group } from 'three';
import type { LayerProgress } from './dragonLayers';

import { acquireModel } from './modelAsset';
import { filamentTransition, ROTATION_MS } from './filamentCycle.mjs';
import type { PrintFilament } from './modelTracking';

const TURN = 2 * Math.PI;

interface DragonOptions extends LayerProgress {
  baseUrl: string;
  rotating?: boolean;
  hideDuplicates?: boolean;
  showPurgeTower?: boolean;
  filaments: PrintFilament[];
  spoolColors: ReadonlyMap<number, string>;
  interior?: Group;
  normalTurns: number;
}
export function Dragon({ baseUrl, rotating = true, hideDuplicates = false, showPurgeTower = false,
  completedZMm = null, futureOpacity = 0.25, trackingSourceSha256, filaments, spoolColors, interior, normalTurns }: DragonOptions) {
  const host = useRef<HTMLDivElement>(null);
  const spin = useRef(rotating);
  const view = useMemo(() => ({hideDuplicates, showPurgeTower, completedZMm, futureOpacity, trackingSourceSha256,
    filaments, spoolColors, cycleKey:filaments.map(f => f.sourceTools.join(',')).join('|'), interior, normalTurns}),
    [hideDuplicates, showPurgeTower, completedZMm, futureOpacity, trackingSourceSha256, filaments, spoolColors, interior, normalTurns]);
  const requested = useRef(view);
  const redraw = useRef<((resetClock: boolean) => void) | null>(null);
  type Presentation = {view: typeof view | null; message: string; tool: number | null; captionOpacity: number};
  const [presentation, setPresentation] = useState<Presentation>({view:null, message:'', tool:null, captionOpacity:1});
  const tracking = completedZMm != null;
  const lastView = presentation.view;
  // Keep the last 3D frame during slider/layer updates until the next frame is
  // drawn. Switching model identity or presentation mode requires a fresh view.
  const ready = lastView !== null && lastView.showPurgeTower === showPurgeTower
    && lastView.trackingSourceSha256 === trackingSourceSha256 && (lastView.completedZMm != null) === tracking;
  useEffect(() => {
    const resetClock = spin.current !== rotating;
    spin.current = rotating;
    requested.current = view;
    redraw.current?.(resetClock);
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
    let presented: Presentation = {view:null, message:'', tool:null, captionOpacity:1};
    setPresentation(presented);
    function present(next: typeof view | null, message = '', tool: number | null = null, captionOpacity = 1) {
      if (next === presented.view && message === presented.message && tool === presented.tool && captionOpacity === presented.captionOpacity) return;
      presented = {view:next, message, tool, captionOpacity};
      if (active) setPresentation(presented);
    }

    async function start(container: HTMLDivElement) {
      const [THREE, { createLayerRenderer, instantiateInterior }, { createModelCrossfade }] = await Promise.all([
        import('three'), import('./dragonLayers'), import('./modelCrossfade'),
      ]);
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
      const asset = acquireModel(baseUrl + '/dragon.glb.gz');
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
      let interiorSource: Group | undefined, interiorGroup: Group | undefined;
      let interiorInstance: ReturnType<typeof instantiateInterior> | undefined;
      let appliedColors: ReadonlyMap<number, string> | undefined;
      let crossfade: ReturnType<typeof createModelCrossfade> | undefined;
      let turns = 0, cadence = 0, cycleKey = '';
      let lastTool: number | null = null;
      let lastSizeCheck = -Infinity, bufferWidth = 0, bufferHeight = 0;
      let applied: typeof view | null = null;
      function queue() {
        if (active && !frame && !graphicsLost && !document.hidden && onScreen) frame = requestAnimationFrame(draw);
      }
      function renderPass(settings: typeof view, tool: number | null) {
        if (applied !== settings || tool !== lastTool) {
          const selected = settings.filaments.find(f => f.tool === tool)?.sourceTools ?? null;
          const issue = layers.apply(settings, selected, settings.spoolColors);
          if (issue) { present(null, issue); return false; }
          if (interiorGroup) {
            interiorGroup.visible = tool !== null;
            if (tool !== null) {
              for (const node of interiorGroup.children) {
                node.visible = !!selected?.includes(node.userData.tool) && !(settings.hideDuplicates && node.userData.duplicateOf);
              }
            }
          }
          applied = settings;
          lastTool = tool;
        }
        renderer.render(scene, camera);
        return true;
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
        for (const child of duplicates) child.visible = !settings.hideDuplicates;
        const orbit = settings.hideDuplicates ? uniqueOrbit : fullOrbit;
        if (settings.showPurgeTower && source.userData.hasPurgeTower && !tower) {
          if (!releaseTower && !retryTower) {
            const asset = acquireModel(baseUrl + '/tower.glb.gz');
            releaseTower = asset.release;
            asset.scene.then(scene => {
              if (!active) return;
              if (scene.userData.sourceSha256 !== source.userData.sourceSha256) throw new Error('Tower belongs to a different G-code file.');
              tower = layers.instantiate(scene, true);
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
        const deltaTurns = lastDraw && spin.current ? Math.min(now - lastDraw, 125) / ROTATION_MS : 0;
        if (interiorSource !== settings.interior) {
          if (interiorGroup) dragon.remove(interiorGroup);
          interiorInstance?.dispose();
          crossfade?.dispose();
          crossfade = undefined;
          interiorSource = settings.interior;
          // Isolated deposits span the full job, independent of live layer progress.
          interiorInstance = interiorSource ? instantiateInterior(interiorSource) : undefined;
          interiorGroup = interiorInstance?.group;
          appliedColors = undefined;
          if (interiorGroup) dragon.add(interiorGroup);
          turns = 0;
          applied = null;
        }
        if (appliedColors !== settings.spoolColors) {
          interiorInstance?.recolor(settings.spoolColors);
          appliedColors = settings.spoolColors;
        }
        if (cycleKey !== settings.cycleKey || cadence !== settings.normalTurns) {
          turns = 0;
          cadence = settings.normalTurns;
          cycleKey = settings.cycleKey;
        }
        turns = interiorGroup && spin.current ? turns + deltaTurns : 0;
        angle = (angle + deltaTurns * TURN) % TURN;
        lastDraw = now;
        dragon.rotation.y = angle;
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
        const {from, to, mix} = filamentTransition(turns, cadence, settings.filaments);
        if (mix > 0 && mix < 1) {
          if (!renderPass(settings, from)) return;
          crossfade ??= createModelCrossfade(renderer);
          crossfade.capture();
          if (!renderPass(settings, to)) return;
          crossfade.blend(mix);
        } else if (!renderPass(settings, mix === 0 ? from : to)) return;

        // Fade the chip through zero before replacing a tool number in place.
        const caption = mix < 0.5 ? from : to;
        present(settings, '', caption, Math.abs(2 * mix - 1));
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
      redraw.current = resetClock => { if (resetClock) lastDraw = 0; queue(); };
      cleanup = () => {
        redraw.current = null;
        cancelAnimationFrame(frame);
        clearTimeout(retryTower);
        resize.disconnect(); intersection.disconnect();
        canvas.removeEventListener('webglcontextlost', contextLost);
        canvas.removeEventListener('webglcontextrestored', contextRestored);
        document.removeEventListener('visibilitychange', visibility);
        crossfade?.dispose();
        interiorInstance?.dispose();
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
  }, [baseUrl]);

  const description = tracking
    ? ready ? 'Layer preview showing completed and upcoming print geometry' : presentation.message || 'Loading layer preview'
    : hideDuplicates ? 'Distinct printed objects in their filament colors' : 'All printed objects in their plate arrangement and filament colors';
  const highlighted = ready && rotating && interior ? filaments.find(f => f.tool === presentation.tool) : undefined;
  return <div role="img" aria-label={highlighted ? `3D X-ray highlighting ${highlighted.label}` : description}
    style={{ width: '100%', height: '100%', position: 'relative', pointerEvents: 'none' }}>
    {!tracking && (!spoolColors.size || presentation.message) && <img src={baseUrl + '/dragon' + (hideDuplicates ? '-unique' : '') + (showPurgeTower ? '-with-tower' : '') + '.png'} alt="" draggable={false}
      style={{ display: ready ? 'none' : 'block', width: '100%', height: '100%', objectFit: 'contain' }} />}
    {!ready && (tracking || (spoolColors.size > 0 && !presentation.message)) && <span style={{position:'absolute', inset:0, display:'grid', placeItems:'center', textAlign:'center'}}>
      {presentation.message || (tracking ? 'Loading layer preview…' : 'Loading print colors…')}
    </span>}
    <div ref={host} style={{ position: 'absolute', inset: 0, visibility: ready ? 'visible' : 'hidden' }} />
    {!tracking && !ready && spoolColors.size > 0 && presentation.message && <span className="model-filament-caption">Slicer colors · 3D unavailable</span>}
    {highlighted && <span className="model-filament-caption" style={{opacity: presentation.captionOpacity}}>
      <i style={{backgroundColor: highlighted.color}}/>{highlighted.label}</span>}
  </div>;
}
