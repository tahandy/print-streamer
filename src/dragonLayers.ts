import { LessDepth, Material, Mesh, Plane, Vector3 } from 'three';
import type { Group } from 'three';

export interface LayerProgress {
  completedZMm?: number | null;
  futureOpacity?: number;
  trackingSourceSha256?: string;
}

// The converter centers the scene on the printable objects' bounds and maps
// printer Z to world Y. The optional tower uses exactly that same origin.
export function createLayerRenderer(plate: Group) {
  const bounds = plate.userData.boundsMm;
  const originZ = (bounds?.min?.[2] + bounds?.max?.[2]) / 2;
  const completedPlane = new Plane(new Vector3(0, -1, 0));
  const futurePlane = new Plane(new Vector3(0, 1, 0));
  const solidClip = [completedPlane], futureClip = [futurePlane];
  const byOriginal = new Map<Material, {solid: Material; future: Material}>();

  function materialPair(original: Material) {
    let pair = byOriginal.get(original);
    if (pair) return pair;
    const solid = original.clone();
    solid.opacity = 1;
    solid.transparent = false;
    solid.depthWrite = true;
    const future = original.clone();
    future.transparent = true;
    future.depthWrite = false;
    future.depthTest = true;
    // A surface lying exactly on the boundary belongs to the opaque pass.
    future.depthFunc = LessDepth;
    future.visible = false;
    pair = { solid, future };
    byOriginal.set(original, pair);
    return pair;
  }

  function instantiate(source: Group) {
    const group = source.clone(true);
    const meshes: Mesh[] = [];
    group.traverse(object => { if (object instanceof Mesh) meshes.push(object); });
    for (const mesh of meshes) {
      const original = mesh.material as Material | Material[];
      const pairs = (Array.isArray(original) ? original : [original]).map(materialPair);
      mesh.material = Array.isArray(original) ? pairs.map(p => p.solid) : pairs[0].solid;
      const future = Array.isArray(original) ? pairs.map(p => p.future) : pairs[0].future;
      // The child shares its parent's exact geometry and world transform. Keeping
      // pass visibility on materials also preserves instance-level visibility.
      mesh.add(new Mesh(mesh.geometry, future));
    }
    return group;
  }

  function apply({completedZMm, futureOpacity = 0.25, trackingSourceSha256}: LayerProgress): string | null {
    const tracked = completedZMm != null;
    if (tracked && trackingSourceSha256 !== undefined && trackingSourceSha256 !== plate.userData.sourceSha256) {
      return 'Layer preview unavailable · model file differs';
    }
    if (tracked && (!Number.isFinite(originZ) || !(Number.isFinite(completedZMm) || completedZMm === -Infinity))) {
      return 'Layer preview unavailable · unknown height';
    }
    const alpha = Number.isFinite(futureOpacity) ? Math.min(1, Math.max(0, futureOpacity)) : 0.25;
    const fullSolid = !tracked || alpha === 1;
    const allFuture = tracked && completedZMm === -Infinity;
    const clipped = !fullSolid && !allFuture;
    if (clipped) {
      completedPlane.constant = completedZMm! - originZ;
      futurePlane.constant = -completedPlane.constant;
    }
    for (const {solid, future} of byOriginal.values()) {
      solid.visible = fullSolid || !allFuture;
      solid.clippingPlanes = clipped ? solidClip : null;
      future.visible = !fullSolid && alpha > 0;
      future.opacity = alpha;
      future.clippingPlanes = clipped ? futureClip : null;
    }
    return null;
  }

  function dispose() {
    for (const {solid, future} of byOriginal.values()) { solid.dispose(); future.dispose(); }
    byOriginal.clear();
  }
  return { instantiate, apply, dispose };
}
