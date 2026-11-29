const grid = 0.25;
const stride = 65536;
const exteriorRoles = new Set(['Outer wall', 'Overhang wall', 'Top surface', 'Bottom surface', 'External perimeter']);
const identity = { c: 1, s: 0, tx: 0, ty: 0 };

export const sourceName = name => name.replace(/_id_\d+_copy_\d+$/i, '');

function alignments(reference, candidate) {
  // Try translations first, then rotations established by corresponding slicer
  // footprint edges. A matching footprint alone never qualifies as a duplicate.
  const offsets = [{ ...identity, tx: reference.min[0]-candidate.min[0], ty: reference.min[1]-candidate.min[1] }];
  const fixed = reference.polygon, moving = candidate.polygon;
  if (fixed.length < 3 || fixed.length !== moving.length) return offsets;
  const angle = ([x,y], [u,v]) => Math.atan2(v-y, u-x);
  for (let i = 0; i < moving.length; i++) {
    const yaw = angle(fixed[0], fixed[1]) - angle(moving[i], moving[(i+1)%moving.length]);
    const c = Math.cos(yaw), s = Math.sin(yaw);
    if (Math.abs(c-1) < 0.000001 && Math.abs(s) < 0.000001) continue;
    const tx = fixed[0][0] - c*moving[i][0] + s*moving[i][1];
    const ty = fixed[0][1] - s*moving[i][0] - c*moving[i][1];
    if (fixed.every(([x,y], j) => {
      const [u,v] = moving[(i+j)%moving.length];
      return Math.hypot(c*u-s*v+tx-x, s*u+c*v+ty-y) < 0.1;
    })) offsets.push({ c, s, tx, ty });
  }
  return offsets;
}

function colorFootprints(object, { c, s, tx, ty }) {
  const result = new Map();
  const hasExterior = object.segments.some(segment => exteriorRoles.has(segment[8]));
  for (const [x0,y0,x1,y1,z,,,tool,role] of object.segments) {
    if (hasExterior && !exteriorRoles.has(role)) continue;
    const key = tool + '/' + Math.round(z*1000);
    let slice = result.get(key);
    if (!slice) result.set(key, slice = new Set());
    const dx = x1-x0, dy = y1-y0;
    const count = Math.ceil(Math.hypot(dx,dy) / grid);
    for (let i = 0; i <= count; i++) {
      const x = x0 + dx*i/count, y = y0 + dy*i/count;
      slice.add(Math.round((x*c-y*s+tx)/grid) + stride*Math.round((x*s+y*c+ty)/grid));
    }
  }
  return result;
}

function covers(a, b) {
  for (const [key, points] of a) {
    const others = b.get(key);
    if (!others) return false;
    let exact = 0;
    for (const p of points) {
      if (others.has(p)) { exact++; continue; }
      // Allow one raster cell of slicer rounding, but keep every genuine
      // difference larger than that resolution, even if it affects one layer.
      if (![1,-1,stride,-stride,stride+1,stride-1,-stride+1,-stride-1].some(d => others.has(p+d))) return false;
    }
    if (exact < points.size * 0.9) return false;
  }
  return true;
}

export function identifyDuplicates(objects) {
  const representatives = [];
  const referenceClouds = new Map();
  for (const candidate of objects) {
    for (const reference of representatives) {
      if (sourceName(reference.name) !== sourceName(candidate.name)) continue;
      let fixed = referenceClouds.get(reference);
      if (!fixed) referenceClouds.set(reference, fixed = colorFootprints(reference, identity));
      const equal = alignments(reference, candidate).some(transform => {
        const moving = colorFootprints(candidate, transform);
        return covers(fixed, moving) && covers(moving, fixed);
      });
      if (equal) { candidate.duplicateOf = reference.name; break; }
    }
    if (!candidate.duplicateOf) representatives.push(candidate);
  }
}
