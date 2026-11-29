import { completedHeightByLayer } from '../src/layerProgress.mjs';

// Object segments have already been separated from travel, priming and tower moves.
function featureGroup(role) {
  if (/bridge/i.test(role)) return 'bridge';
  if (/wall|perimeter/i.test(role)) return 'wall';
  if (/surface|skin/i.test(role)) return 'surface';
  if (/infill|fill/i.test(role)) return 'infill';
  return 'other';
}

export function buildXray(objects, extent, sourceSha256, reports, total, ordered) {
  const byHeight = new Map();
  for (const object of objects) {
    for (const [x0, y0, x1, y1, z, , , , role] of object.segments) {
      const height = Math.round(z * 1000);
      if (!byHeight.has(height)) byHeight.set(height, new Map());
      const paths = byHeight.get(height);
      const group = featureGroup(role);
      if (!paths.has(group)) paths.set(group, { commands: [], last: '' });
      const path = paths.get(group);
      // Hundredths of a millimetre are well below the printed bead width.
      const start = (Math.round(x0 * 100) / 100) + ',' + (Math.round(y0 * 100) / 100);
      const end = (Math.round(x1 * 100) / 100) + ',' + (Math.round(y1 * 100) / 100);
      if (path.last !== start) path.commands.push('M' + start + 'L');
      path.commands.push(end + ' ');
      path.last = end;
    }
  }
  const slices = [...byHeight].sort(([a], [b]) => a - b).map(([height, paths]) => ({
    z: height / 1000,
    paths: Object.fromEntries([...paths].map(([key, path]) => [key, path.commands.join('').trim()])),
  }));
  const mapped = completedHeightByLayer({ orderedLayerReports: ordered, reportedLayers: reports, layerHeightsMm: slices.map(s => s.z) });
  return { version: 1, sourceSha256, bounds: [extent.min[0], extent.min[1], extent.max[0], extent.max[1]],
    reports: mapped ? reports : [], total, slices };
}
