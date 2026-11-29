import { LessDepth, Material, Mesh, MeshStandardMaterial, Plane, Vector3 } from 'three';
import type { Group } from 'three';

export interface LayerProgress {
  completedZMm?: number | null;
  futureOpacity?: number;
  trackingSourceSha256?: string;
}

function materialTool(material: Material) {
  const match = /^T(\d+)\b/.exec(material.name);
  return match ? Number(match[1]) : -1;
}

function applyColor(material: Material, original: Material, color?: string) {
  if (!(material instanceof MeshStandardMaterial && original instanceof MeshStandardMaterial)) return;
  if (color) material.color.set(color);
  else material.color.copy(original.color);
}

// Geometry stays shared between viewports. Each viewport owns its mutable colors.
export function instantiateInterior(source: Group) {
  const group = source.clone(true);
  const materials = new Map<Material, Material>();
  function localMaterial(original: Material) {
    let local = materials.get(original);
    if (!local) { local = original.clone(); materials.set(original, local); }
    return local;
  }
  group.traverse(node => {
    if (node instanceof Mesh) node.material = Array.isArray(node.material) ? node.material.map(localMaterial) : localMaterial(node.material);
  });
  return {group,
    recolor(colors: ReadonlyMap<number, string>) {
      for (const [original, local] of materials) applyColor(local, original, colors.get(materialTool(original)));
    },
    dispose() { for (const local of materials.values()) local.dispose(); },
  };
}

// The converter centers the scene on the printable objects' bounds and maps
// printer Z to world Y. The optional tower uses exactly that same origin.
export function createLayerRenderer(plate: Group) {
  const bounds = plate.userData.boundsMm;
  const originZ = (bounds?.min?.[2] + bounds?.max?.[2]) / 2;
  const completedPlane = new Plane(new Vector3(0, -1, 0));
  const futurePlane = new Plane(new Vector3(0, 1, 0));
  const solidClip = [completedPlane], futureClip = [futurePlane];
  const byOriginal = new Map<Material, {solid: Material; future: Material; tool: number; tower: boolean}>();

  function materialPair(original: Material, tower: boolean) {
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
    pair = { solid, future, tool: materialTool(original), tower };
    byOriginal.set(original, pair);
    return pair;
  }

  function instantiate(source: Group, tower = false) {
    const group = source.clone(true);
    const meshes: Mesh[] = [];
    group.traverse(object => { if (object instanceof Mesh) meshes.push(object); });
    for (const mesh of meshes) {
      const original = mesh.material as Material | Material[];
      const pairs = (Array.isArray(original) ? original : [original]).map(material => materialPair(material, tower));
      mesh.material = Array.isArray(original) ? pairs.map(p => p.solid) : pairs[0].solid;
      const future = Array.isArray(original) ? pairs.map(p => p.future) : pairs[0].future;
      // The child shares its parent's exact geometry and world transform. Keeping
      // pass visibility on materials also preserves instance-level visibility.
      mesh.add(new Mesh(mesh.geometry, future));
    }
    return group;
  }

  function apply({completedZMm, futureOpacity = 0.25, trackingSourceSha256}: LayerProgress,
    selected: readonly number[] | null = null, colors?: ReadonlyMap<number, string>): string | null {
    const tracked = selected === null && completedZMm != null;
    if ((tracked || colors?.size) && trackingSourceSha256 !== undefined && trackingSourceSha256 !== plate.userData.sourceSha256) {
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
    for (const [original, {solid, future, tool, tower}] of byOriginal) {
      // During an X-ray turn the per-filament geometry supplies the entire
      // object. The ordinary tower asset can still show its matching material.
      const showShell = selected === null || (tower && selected.includes(tool));
      const color = colors?.get(tool);
      applyColor(solid, original, color);
      applyColor(future, original, color);
      solid.visible = showShell && (fullSolid || !allFuture);
      solid.clippingPlanes = clipped ? solidClip : null;
      future.visible = showShell && !fullSolid && alpha > 0;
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
