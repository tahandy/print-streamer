import { deflateSync } from 'node:zlib';

const colorChannels = hex => [1,3,5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255);
const linear = v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;

function packMesh({ positions, normals, faces, faceTools }, palette) {
  const vertices = positions.length / 3;
  let extent = 0;
  for (const v of positions) extent = Math.max(extent, Math.abs(v));
  const precision = Math.min(512, Math.floor(32766 / extent));
  const packed = Buffer.alloc(vertices * 12);
  const low = [Infinity,Infinity,Infinity], high = [-Infinity,-Infinity,-Infinity];
  for (let i = 0; i < vertices; i++) {
    for (let axis = 0; axis < 3; axis++) {
      const value = Math.round(positions[i*3+axis] * precision);
      low[axis] = Math.min(low[axis], value); high[axis] = Math.max(high[axis], value);
      packed.writeInt16LE(value, i*12 + axis*2);
      packed.writeInt8(Math.round(normals[i*3+axis]*127), i*12 + 8 + axis);
    }
  }
  const indexBuffer = Buffer.alloc(faces.byteLength);
  const bufferViews = [{ buffer: 0, byteOffset: 0, byteLength: packed.length, byteStride: 12, target: 34962 }];
  const accessors = [
    { bufferView: 0, byteOffset: 0, componentType: 5122, count: vertices, type: 'VEC3', min: low, max: high },
    { bufferView: 0, byteOffset: 8, componentType: 5120, normalized: true, count: vertices, type: 'VEC3' }
  ];
  const primitives = [];
  let cursor = 0;
  for (const tool of palette.keys()) {
    const start = cursor;
    for (let i = 0; i < faceTools.length; i++) {
      if (faceTools[i] !== tool) continue;
      for (let k = 0; k < 3; k++) {
        indexBuffer.writeUInt32LE(faces[3*i+k], cursor);
        cursor += 4;
      }
    }
    if (cursor === start) continue;
    const bufferView = bufferViews.push({ buffer: 0, byteOffset: packed.length + start, byteLength: cursor-start, target: 34963 }) - 1;
    const indices = accessors.push({ bufferView, componentType: 5125, count: (cursor-start)/4, type: 'SCALAR' }) - 1;
    primitives.push({ attributes: { POSITION: 0, NORMAL: 1 }, indices, material: tool });
  }
  if (cursor !== indexBuffer.length) throw new Error('Not all faces have a source filament.');
  return { geometry: Buffer.concat([packed,indexBuffer]), precision, primitives, bufferViews, accessors };
}

const elevation = 0.54;
function projectedBounds({mesh:{positions}, offset}) {
  const ce = Math.cos(elevation), se = Math.sin(elevation);
  return Array.from({length:72}, (_, sample) => {
    const angle = sample * 2 * Math.PI / 72, c = Math.cos(angle), s = Math.sin(angle);
    let x0=Infinity, x1=-Infinity, y0=Infinity, y1=-Infinity;
    for (let i=0; i<positions.length; i+=3) {
      const px = positions[i]+offset[0], pz = positions[i+2]+offset[2];
      const x = px*c + pz*s, z = -px*s + pz*c;
      const y = (positions[i+1]+offset[1])*ce - z*se;
      x0=Math.min(x0,x); x1=Math.max(x1,x); y0=Math.min(y0,y); y1=Math.max(y1,y);
    }
    return [x0,x1,y0,y1].map(value => Math.round(value*100)/100);
  });
}

export function encodeGlb(objects, palette, extras) {
  const buffers = [], accessors = [], bufferViews = [], meshes = [], nodes = [], bounds = [];
  const materials = [], materialByTool = new Map();
  let byteOffset = 0;
  for (const object of objects) {
    const packed = packMesh(object.mesh, palette);
    const firstView = bufferViews.length, firstAccessor = accessors.length;
    for (const view of packed.bufferViews) bufferViews.push({ ...view, byteOffset: view.byteOffset + byteOffset });
    for (const accessor of packed.accessors) accessors.push({ ...accessor, bufferView: accessor.bufferView + firstView });
    const primitives = packed.primitives.map(({indices,material:tool}) => {
      if (!materialByTool.has(tool)) {
        const hex = palette[tool];
        materialByTool.set(tool, materials.length);
        materials.push({ name: 'T' + tool + ' ' + hex, pbrMetallicRoughness: {
          baseColorFactor: [...colorChannels(hex).map(linear),1], metallicFactor: 0, roughnessFactor: 0.74
        } });
      }
      return { indices: indices + firstAccessor, material: materialByTool.get(tool),
        attributes: {POSITION:firstAccessor, NORMAL:firstAccessor+1} };
    });
    const mesh = meshes.push({ name: object.name, primitives }) - 1;
    nodes.push({ name: object.name, mesh, scale:Array(3).fill(1/packed.precision), translation:object.offset,
      extras:{objectName:object.name, duplicateOf:object.duplicateOf, tool:object.tool} });
    buffers.push(packed.geometry);
    byteOffset += packed.geometry.length;
    bounds.push(projectedBounds(object));
  }
  const orbitFor = subset => subset[0].map((_, i) => [
    Math.min(...subset.map(b => b[i][0])), Math.max(...subset.map(b => b[i][1])),
    Math.min(...subset.map(b => b[i][2])), Math.max(...subset.map(b => b[i][3])),
  ]);
  const orbit = orbitFor(bounds), uniqueOrbit = orbitFor(bounds.filter((_,i) => !objects[i].duplicateOf));
  const geometry = Buffer.concat(buffers);
  const document = { asset: {version:'2.0', generator:'Print Streamer'}, extensionsUsed:['KHR_mesh_quantization'],
    extensionsRequired:['KHR_mesh_quantization'], scene:0, scenes:[{nodes:nodes.map((_,i)=>i),extras:{...extras,orbit,uniqueOrbit,elevation}}],
    nodes, meshes, materials, accessors, bufferViews, buffers:[{byteLength:geometry.length}] };
  const json = Buffer.from(JSON.stringify(document));
  const padded = Math.ceil(json.length / 4) * 4;
  const result = Buffer.alloc(28 + padded + geometry.length, 0x20);
  result.write('glTF'); result.writeUInt32LE(2,4); result.writeUInt32LE(result.length,8);
  result.writeUInt32LE(padded,12); result.write('JSON',16); json.copy(result,20);
  result.writeUInt32LE(geometry.length,20+padded); result.write('BIN\0',24+padded); geometry.copy(result,28+padded);
  return result;
}

// An exact, transparent still of the generated model for startup and software-only browsers.
export function renderPoster(objects, palette) {
  const vertexCount = objects.reduce((n,o) => n + o.mesh.positions.length / 3, 0);
  const faceCount = objects.reduce((n,o) => n + o.mesh.faceTools.length, 0);
  const positions = new Float32Array(vertexCount*3), normals = new Float32Array(vertexCount*3);
  const faces = new Uint32Array(faceCount*3), faceTools = new Uint8Array(faceCount);
  let vertexOffset = 0, faceOffset = 0;
  for (const {mesh, offset} of objects) {
    for (let i=0; i<mesh.positions.length; i++) positions[vertexOffset*3+i] = mesh.positions[i] + offset[i%3];
    normals.set(mesh.normals, vertexOffset*3);
    for (let i=0; i<mesh.faces.length; i++) faces[faceOffset*3+i] = mesh.faces[i] + vertexOffset;
    faceTools.set(mesh.faceTools, faceOffset);
    vertexOffset += mesh.positions.length / 3;
    faceOffset += mesh.faceTools.length;
  }
  const width = 1024, height = 680;
  const yaw = 0.61, elevation = 0.54;
  const c = Math.cos(yaw), s = Math.sin(yaw), ce = Math.cos(elevation), se = Math.sin(elevation);
  const projected = new Float32Array(positions.length), shades = new Float32Array(positions.length / 3);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i+1], z = positions[i+2];
    const qx = x*c + z*s, qz = -x*s + z*c;
    projected[i] = qx; projected[i+1] = qz*se - y*ce; projected[i+2] = qz*ce + y*se;
    minX = Math.min(minX,qx); maxX = Math.max(maxX,qx);
    minY = Math.min(minY,projected[i+1]); maxY = Math.max(maxY,projected[i+1]);
    const u = normals[i], v = normals[i+1], w = normals[i+2];
    shades[i/3] = 0.5 + 0.42*Math.max(0, -0.56*u + 0.65*v + 0.52*w) + 0.12*Math.max(0, 0.65*u + 0.45*v - 0.61*w);
  }
  const scale = 0.93 * Math.min(width/(maxX-minX), height/(maxY-minY));
  for (let i=0; i<projected.length; i+=3) {
    projected[i] = (projected[i]-(minX+maxX)/2)*scale + width/2;
    projected[i+1] = (projected[i+1]-(minY+maxY)/2)*scale + height/2;
  }
  const pixels = Buffer.alloc(height*(width*4+1));
  const depth = new Float32Array(width*height).fill(-Infinity);
  const colors = palette.map(hex => colorChannels(hex).map(v => v*255));
  for (let i=0; i<faces.length; i+=3) {
    const a=faces[i]*3,b=faces[i+1]*3,d=faces[i+2]*3;
    const ax=projected[a], ay=projected[a+1], bx=projected[b], by=projected[b+1], dx=projected[d], dy=projected[d+1];
    const det = (by-dy)*(ax-dx) + (dx-bx)*(ay-dy);
    if (det >= -0.0001) continue;
    const color = colors[faceTools[i/3]];
    for (let y=Math.ceil(Math.min(ay,by,dy)); y<=Math.max(ay,by,dy); y++) {
      for (let x=Math.ceil(Math.min(ax,bx,dx)); x<=Math.max(ax,bx,dx); x++) {
        const u=((by-dy)*(x-dx)+(dx-bx)*(y-dy))/det;
        const v=((dy-ay)*(x-dx)+(ax-dx)*(y-dy))/det;
        const w=1-u-v;
        if (u<0 || v<0 || w<0) continue;
        const z=u*projected[a+2]+v*projected[b+2]+w*projected[d+2], j=y*width+x;
        if (z<=depth[j]) continue;
        depth[j]=z;
        const light=u*shades[a/3]+v*shades[b/3]+w*shades[d/3];
        const index=y*(width*4+1)+x*4+1;
        for (let k=0;k<3;k++) pixels[index+k]=Math.min(255,Math.round(color[k]*light));
        pixels[index+3]=255;
      }
    }
  }
  const crcTable = Array.from({length:256},(_,i)=> {
    let crc = i;
    for (let k=0;k<8;k++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    return crc >>> 0;
  });
  const chunk = (name, data) => {
    const buffer=Buffer.alloc(data.length+12);
    buffer.writeUInt32BE(data.length); buffer.write(name,4); data.copy(buffer,8);
    let crc=0xffffffff;
    for (const byte of buffer.subarray(4,8+data.length)) crc=crcTable[(crc^byte)&255]^(crc>>>8);
    buffer.writeUInt32BE((crc^0xffffffff)>>>0,8+data.length);
    return buffer;
  };
  const header=Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height,4); header[8]=8; header[9]=6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(pixels,{level:9})),chunk('IEND',Buffer.alloc(0))]);
}
