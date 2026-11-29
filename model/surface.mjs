// Sample the slicer's deposited beads, then extract just the air-facing surface.
// Coordinates inside this module use the printer's X/Y bed and vertical Z.
function sampleBeads(segments, min, max) {
  const step = [0.25, 0.25, 0.2];
  const origin = min.map((v, i) => v - step[i] * 3.5);
  const [nx, ny, nz] = max.map((v, i) => Math.ceil((v - origin[i]) / step[i]) + 4);
  const plane = nx * ny, size = plane * nz;
  if (size > 80_000_000) throw new Error('Object exceeds the preview converter memory budget.');
  const voxel = new Uint8Array(size);
  for (const [x0, y0, x1, y1, top, width, height, tool] of segments) {
    const vx = x1 - x0, vy = y1 - y0, length2 = vx * vx + vy * vy;
    const radius = width / 2 + 0.035;
    const startX = Math.ceil((Math.min(x0, x1) - radius - origin[0]) / step[0]);
    const endX = Math.floor((Math.max(x0, x1) + radius - origin[0]) / step[0]);
    const startY = Math.ceil((Math.min(y0, y1) - radius - origin[1]) / step[1]);
    const endY = Math.floor((Math.max(y0, y1) + radius - origin[1]) / step[1]);
    const startZ = Math.ceil((top - height - origin[2] - 0.0001) / step[2]);
    const endZ = Math.floor((top - origin[2] + 0.0001) / step[2]);
    for (let y = startY; y <= endY; y++) {
      const dy = origin[1] + y * step[1] - y0;
      for (let x = startX; x <= endX; x++) {
        const dx = origin[0] + x * step[0] - x0;
        const t = Math.max(0, Math.min(1, (dx * vx + dy * vy) / length2));
        const ex = dx - t * vx, ey = dy - t * vy;
        if (ex * ex + ey * ey <= radius * radius) {
          for (let z = startZ; z <= endZ; z++) voxel[z * plane + y * nx + x] = tool + 1;
        }
      }
    }
  }

  return { voxel, nx, ny, nz, plane, size, step, origin, center: min.map((v, i) => (v + max[i]) / 2) };
}

export function buildSurface(segments, min, max) {
  const grid = sampleBeads(segments, min, max);
  const { voxel, nx, plane, size } = grid;
  // Drop enclosed infill. Air that reaches the outside (including articulation
  // gaps and holes) remains visible. Padded grid borders contain no extrusion.
  const air = new Uint8Array(size);
  const queue = new Uint32Array(size);
  let next = 0, count = 1;
  air[0] = 1;
  const visit = (index) => {
    if (index >= 0 && index < size && !air[index] && !voxel[index]) {
      air[index] = 1;
      queue[count++] = index;
    }
  };
  while (next < count) {
    const n = queue[next++];
    // Linear offsets wrap only between padded exterior cells at the grid edges.
    visit(n + 1); visit(n - 1); visit(n + nx); visit(n - nx); visit(n + plane); visit(n - plane);
  }

  return extractSurface(grid, air);
}

export function buildFilamentSurfaces(segments, min, max, tools) {
  const grid = sampleBeads(segments, min, max);
  return tools.map(tool => {
    // All other materials and enclosed air are outside this filament. Sampling
    // the complete deposition order first preserves ownership at overlapping beads.
    const outside = grid.voxel.map(material => Number(material !== tool + 1));
    return { tool, mesh: extractSurface(grid, outside) };
  }).filter(({ mesh }) => mesh.faces.length);
}

function extractSurface({ voxel, nx, ny, nz, plane, size, origin, step, center }, air) {
  // Surface nets place one vertex at the average edge crossing of each mixed
  // cell; four neighboring vertices surround each exterior-to-material edge.
  const vertex = new Int32Array(size);
  const pos = [], faces = [], faceTools = [];
  const corner = [0, 1, nx, nx + 1, plane, plane + 1, plane + nx, plane + nx + 1];
  const edges = [[0,1],[2,3],[4,5],[6,7],[0,2],[1,3],[4,6],[5,7],[0,4],[1,5],[2,6],[3,7]];
  const offsets = [1, nx, plane];
  const local = (v, axis) => origin[axis] + v * step[axis] - center[axis];
  // The intersection pattern is identical for every cell with the same mask.
  const cellCenters = Array.from({ length: 256 }, (_, mask) => {
    let x = 0, y = 0, z = 0, n = 0;
    for (const [a, b] of edges) {
      if (((mask >> a ^ mask >> b) & 1) === 0) continue;
      x += ((a & 1) + (b & 1)) / 2;
      y += (((a >> 1) & 1) + ((b >> 1) & 1)) / 2;
      z += ((a >> 2) + (b >> 2)) / 2;
      n++;
    }
    return [x / n, y / n, z / n];
  });
  for (let z = 0; z < nz - 1; z++) {
    for (let y = 0; y < ny - 1; y++) {
      for (let x = 0; x < nx - 1; x++) {
        const i = z * plane + y * nx + x;
        let mask = 0;
        for (let k = 0; k < 8; k++) mask |= air[i + corner[k]] << k;
        if (mask === 0 || mask === 255) continue;
        const [cx, cy, cz] = cellCenters[mask];
        const a = pos.length / 3;
        // Cycle axes for glTF Y-up and orient the dragon along screen X.
        pos.push(local(y + cy, 1), local(z + cz, 2), local(x + cx, 0));
        vertex[i] = a;
        for (let axis = 0; axis < 3; axis++) {
          const j = i + offsets[axis];
          if (air[i] === air[j]) continue;
          const u = offsets[(axis + 1) % 3], v = offsets[(axis + 2) % 3];
          const b = vertex[i - u], c = vertex[i - u - v], d = vertex[i - v];
          if (air[i]) faces.push(a,d,c, a,c,b);
          else faces.push(a,b,c, a,c,d);
          const tool = voxel[air[i] ? j : i] - 1;
          faceTools.push(tool, tool);
        }
      }
    }
  }
  // Average neighboring vertex positions to soften sub-filament sampling steps.
  const positions = new Float32Array(pos);
  const neighborSum = new Float32Array(pos.length);
  const degree = new Uint16Array(pos.length / 3);
  for (let i = 0; i < faces.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = faces[i+k], b = faces[i+(k+1)%3];
      degree[a]++;
      for (let axis = 0; axis < 3; axis++) neighborSum[a*3+axis] += pos[b*3+axis];
    }
  }
  for (let i = 0; i < positions.length; i++) {
    if (degree[Math.floor(i/3)]) positions[i] = 0.4 * pos[i] + 0.6 * neighborSum[i] / degree[Math.floor(i/3)];
  }

  const normals = new Float32Array(pos.length);
  for (let i = 0; i < faces.length; i += 3) {
    const a = faces[i]*3, b = faces[i+1]*3, c = faces[i+2]*3;
    const ux = positions[b]-positions[a], uy = positions[b+1]-positions[a+1], uz = positions[b+2]-positions[a+2];
    const vx = positions[c]-positions[a], vy = positions[c+1]-positions[a+1], vz = positions[c+2]-positions[a+2];
    for (const k of [a,b,c]) {
      normals[k] += uy*vz-uz*vy; normals[k+1] += uz*vx-ux*vz; normals[k+2] += ux*vy-uy*vx;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i+1], normals[i+2]) || 1;
    normals[i] /= length; normals[i+1] /= length; normals[i+2] /= length;
  }
  return { positions, normals, faces: new Uint32Array(faces), faceTools: new Uint8Array(faceTools) };
}
