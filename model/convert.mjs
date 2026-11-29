// Convert an object-labelled OrcaSlicer G-code file into a printable-surface preview.
// Usage: node model/convert.mjs input.gcode [output-directory] [exact-object-name]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { buildFilamentSurfaces, buildSurface } from './surface.mjs';
import { encodeGlb, renderPoster } from './export.mjs';
import { identifyDuplicates, sourceName } from './instances.mjs';
import { buildXray } from './xray.mjs';

const [input, output = 'public/model', chosenObject] = process.argv.slice(2);
if (!input) throw new Error('Supply an OrcaSlicer .gcode file as the first argument.');
const bytes = readFileSync(input);
const sourceSha256 = createHash('sha256').update(bytes).digest('hex');
const file = bytes.toString('utf8');
const declared = new Map();
const newObject = (name, polygon = []) => ({
  name, polygon, duplicateOf: null, segments: [], min: [Infinity,Infinity,Infinity], max: [-Infinity,-Infinity,-Infinity],
});
const tower = newObject('Purge tower');
for (const [, name, rest] of file.matchAll(/^EXCLUDE_OBJECT_DEFINE\s+NAME=(\S+)(.*)$/gm)) {
  const polygon = JSON.parse(rest.match(/\bPOLYGON=(\[.*\])/)?.[1] || '[]');
  if (polygon.length && polygon[0].every((v,i) => v === polygon.at(-1)[i])) polygon.pop();
  declared.set(name, newObject(name, polygon));
}
if (chosenObject && !declared.has(chosenObject)) throw new Error('Select an object declared by EXCLUDE_OBJECT_DEFINE.');
// Without object labels, keep the printable paths together as one plate. If
// feature comments exist they also distinguish the model from the start purge.
const unlabeled = declared.size === 0;
const plate = newObject('Print plate');
if (unlabeled) declared.set(plate.name, plate);
const hasFeatures = /^;\s*(?:TYPE|FEATURE):/m.test(file);
const palette = file.match(/^;\s*filament_colou?r\s*=\s*(.+)$/im)?.[1].trim().split(';').map(color => color.trim()) ?? [];
if (!palette.every(color => /^#[0-9a-f]{6}$/i.test(color))) throw new Error('Invalid slicer filament palette.');

const toolCounts = Array(palette.length).fill(0);
const layers = new Set();
const reportedTops = new Map();
let orderedReports = true;
let reportedLayer = null, reportedTotalLayers = null, inTowerBlock = false;
const counts = { primeTower: 0, otherObjects: 0, outsideObjects: 0 };
const excludedTowerRoles = new Map();
const skippedObjects = new Map();
const retainedByRole = new Map();
const commands = /([XYZE])([-+]?(?:\d*\.\d+|\d+))/g;
let active = null, role = '', tool = 0, relativeXY = false, relativeE = false;
let x = 0, y = 0, z = 0, e = 0, width = 0.42, height = 0.2;
for (const raw of file.split(/\r?\n/)) {
  const feature = raw.match(/^;\s*(?:TYPE|FEATURE):\s*(.+)$/);
  if (feature) { role = feature[1].trim(); continue; }
  const towerBlock = raw.match(/^;\s*WIPE_TOWER_(?:BRIM_)?(START|END)\s*$/);
  if (towerBlock) { inTowerBlock = towerBlock[1] === 'START'; continue; }
  if (raw.startsWith(';WIDTH:')) { width = Number(raw.slice(7)); continue; }
  if (raw.startsWith(';HEIGHT:')) { height = Number(raw.slice(8)); continue; }
  if (!raw || raw[0] === ';') continue;
  const code = raw.split(';', 1)[0].trim();
  const command = code.split(/\s+/, 1)[0];
  if (command === 'SET_PRINT_STATS_INFO') {
    const current = code.match(/\bCURRENT_LAYER=(\d+)\b/);
    const total = code.match(/\bTOTAL_LAYER=(\d+)\b/);
    if (total) reportedTotalLayers = Number(total[1]);
    if (current) {
      if (reportedLayer !== null && Number(current[1]) < reportedLayer) orderedReports = false;
      reportedLayer = Number(current[1]);
      if (!reportedTops.has(reportedLayer)) reportedTops.set(reportedLayer, new Set());
    }
    continue;
  }
  if (command === 'EXCLUDE_OBJECT_START') { active = code.match(/\bNAME=(\S+)/)?.[1]; continue; }
  if (command === 'EXCLUDE_OBJECT_END') { active = null; continue; }
  if (/^T\d+$/.test(command)) { tool = Number(command.slice(1)); continue; }
  if (command === 'G90' || command === 'G91') { relativeXY = command === 'G91'; continue; }
  if (command === 'M82' || command === 'M83') { relativeE = command === 'M83'; continue; }
  if (command === 'G20' || /^G0?[23]$/.test(command)) throw new Error('The converter currently supports millimetre linear movements.');
  const reset = command === 'G92';
  if (!reset && !/^G0?[01]$/.test(command)) continue;
  const startX = x, startY = y, startZ = z, startE = e;
  for (const [, axis, rawValue] of code.matchAll(commands)) {
    const value = Number(rawValue);
    if (axis === 'X') x = value + (relativeXY && !reset ? x : 0);
    if (axis === 'Y') y = value + (relativeXY && !reset ? y : 0);
    if (axis === 'Z') z = value + (relativeXY && !reset ? z : 0);
    if (axis === 'E') e = value + (relativeE && !reset ? e : 0);
  }
  if (reset || e <= startE || (x === startX && y === startY)) continue;
  const towerRole = /^(?:prime|wipe|purge)[ _-]*tower$/i.test(role);
  const isTower = towerRole || inTowerBlock;
  if (isTower) {
    counts.primeTower++;
    const excluded = towerRole ? role : 'WIPE_TOWER block';
    excludedTowerRoles.set(excluded, (excludedTowerRoles.get(excluded) ?? 0) + 1);
  }
  if (!isTower && (unlabeled ? (hasFeatures && !role) || /^(?:custom|skirt|brim|prime line)/i.test(role) : !active)) {
    counts.outsideObjects++; continue;
  }
  const object = isTower ? tower : unlabeled ? plate : declared.get(active);
  if (!object) throw new Error('Undeclared printing object: ' + active);
  if (!isTower && chosenObject && active !== chosenObject) {
    counts.otherObjects++;
    skippedObjects.set(active, (skippedObjects.get(active) ?? 0) + 1);
    continue;
  }
  if (Math.abs(startZ - z) > 0.003) throw new Error('Nonplanar object extrusion is unsupported.');
  if (tool > 254 || !(width > 0 && height > 0)) throw new Error('Invalid tool or extrusion dimensions.');
  // A slicer may omit the palette. A neutral preview can still be recolored
  // by the active print's Fluidd assignments as soon as they are available.
  while (tool >= palette.length) { palette.push('#B4B4B4'); toolCounts.push(0); }
  object.segments.push([startX, startY, x, y, z, width, height, tool, role]);
  const { min, max } = object;
  min[0] = Math.min(min[0], startX - width / 2, x - width / 2);
  min[1] = Math.min(min[1], startY - width / 2, y - width / 2);
  min[2] = Math.min(min[2], z - height);
  max[0] = Math.max(max[0], startX + width / 2, x + width / 2);
  max[1] = Math.max(max[1], startY + width / 2, y + width / 2);
  max[2] = Math.max(max[2], z);
  if (!isTower) {
    toolCounts[tool]++;
    retainedByRole.set(role, (retainedByRole.get(role) ?? 0) + 1);
    const topMicrons = Math.round(z * 1000);
    layers.add(topMicrons);
    if (reportedLayer !== null) reportedTops.get(reportedLayer).add(topMicrons);
    else orderedReports = false;
  }
}
const objects = [...declared.values()].filter(obj => obj.segments.length);
if (!objects.length) throw new Error('No object extrusions found.');
identifyDuplicates(objects);
const representatives = objects.filter(object => !object.duplicateOf);
function bounds(items) {
  const axes = [0,1,2];
  return { min: axes.map(i => Math.min(...items.map(obj => obj.min[i]))), max: axes.map(i => Math.max(...items.map(obj => obj.max[i]))) };
}
const extent = bounds(objects), uniqueExtent = bounds(representatives);
const dimensions = ({min, max}) => max.map((v, i) => Math.round((v-min[i])*100)/100);
function objectOffset(obj) {
  const center = obj.min.map((v,i) => (v+obj.max[i]-extent.min[i]-extent.max[i])/2);
  return [center[1],center[2],center[0]];
}
function placedMesh(obj) {
  return { name: obj.name, duplicateOf: obj.duplicateOf, offset: objectOffset(obj), mesh: buildSurface(obj.segments, obj.min, obj.max) };
}
const coordinates = objects.map(placedMesh);
const towerGeometry = tower.segments.length ? placedMesh(tower) : null;
const distinctCoordinates = coordinates.filter(obj => !obj.duplicateOf);
const layerHeightsMm = [...layers].sort((a,b)=>a-b).map(z=>z/1000);
const reportedLayers = [...reportedTops].map(([reportedLayer, tops]) => ({
  reportedLayer,
  // Multiple object tops under one report make a single clipping height ambiguous.
  objectTopZMm: tops.size === 1 ? [...tops][0]/1000 : null,
}));
const objectInfo = objects.map(obj => ({name: obj.name, duplicateOf: obj.duplicateOf, segments: obj.segments.length, boundsMm: {min:obj.min,max:obj.max}}));
const metadata = { objects: objectInfo, objectCount: objects.length, uniqueObjectCount: representatives.length, sourceSha256,
  segments: toolCounts.reduce((a,b)=>a+b,0),
  discardedSegments: counts, discardedByRole: Object.fromEntries(excludedTowerRoles),
  discardedObjects: Object.fromEntries(skippedObjects), retainedByRole: Object.fromEntries(retainedByRole),
  extrusionLayers: layers.size, toolCounts, palette, boundsMm: extent, hasPurgeTower: Boolean(towerGeometry) };
mkdirSync(output, { recursive: true });
const glb = gzipSync(encodeGlb(coordinates, palette, metadata), { level: 9 });
writeFileSync(join(output, 'dragon.glb.gz'), glb);
if (towerGeometry) {
  const towerGlb = encodeGlb([towerGeometry], palette, { sourceSha256, segments: tower.segments.length });
  writeFileSync(join(output,'tower.glb.gz'), gzipSync(towerGlb, {level:9}));
}
for (const [filename, objectsForPoster] of [['dragon',coordinates],['dragon-unique',distinctCoordinates]]) {
  const poster = renderPoster(objectsForPoster, palette);
  writeFileSync(join(output,filename+'.png'),poster);
  writeFileSync(join(output,filename+'-with-tower.png'),towerGeometry ? renderPoster([...objectsForPoster,towerGeometry],palette) : poster);
}
const displayName = sourceName(objects[0].name).replace(/\.stl$/i, '').replaceAll('_', ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase());
const filamentObjects = objects.map((obj,i) => ({ ...objectInfo[i], tools: [...new Set(obj.segments.map(s => s[7]))].sort((a,b) => a-b) }));
const hasFilamentInterior = toolCounts.filter(Boolean).length >= 2;
if (hasFilamentInterior) {
  const parts = objects.flatMap((obj,i) => buildFilamentSurfaces(obj.segments, obj.min, obj.max, filamentObjects[i].tools)
    .map(({ tool, mesh }) => ({ name: obj.name, duplicateOf: obj.duplicateOf, offset: objectOffset(obj), tool, mesh })));
  const interior = encodeGlb(parts, palette, { sourceSha256, boundsMm: extent, filamentInteriorVersion: 1 });
  writeFileSync(join(output, 'dragon-filaments.glb.gz'), gzipSync(interior, { level: 9 }));
}
const manifest = {
  name: representatives.length === 1 ? displayName : 'Print plate',
  objectName: objects[0].name,
  objectCount: objects.length, uniqueObjectCount: representatives.length, objects: filamentObjects, hasFilamentInterior,
  sourceFile: basename(input), sourceSha256, sourceSizeBytes: bytes.length,
  orderedLayerReports: orderedReports && [...reportedTops.values()].every(tops => tops.size <= 1),
  layerHeightsMm, reportedTotalLayers, reportedLayers,
  layers: layers.size,
  dimensionsMm: dimensions(extent), uniqueDimensionsMm: dimensions(uniqueExtent),
  hasPurgeTower: Boolean(towerGeometry),
  dimensionsWithTowerMm: dimensions(towerGeometry ? bounds([...objects,tower]) : extent),
  uniqueDimensionsWithTowerMm: dimensions(towerGeometry ? bounds([...representatives,tower]) : uniqueExtent),
  purgeTower: towerGeometry ? {segments:tower.segments.length, boundsMm:{min:tower.min,max:tower.max}} : null,
  filaments: palette.flatMap((color, tool) => toolCounts[tool] ? [{ tool, color, segments: toolCounts[tool] }] : []),
  excludedPrimeTowerSegments: counts.primeTower,
};
writeFileSync(join(output, 'dragon.json'), JSON.stringify(manifest, null, 2) + '\n');
const xray = buildXray(objects, extent, sourceSha256, reportedLayers, reportedTotalLayers, manifest.orderedLayerReports);
writeFileSync(join(output, 'dragon-xray.json.gz'), gzipSync(JSON.stringify(xray), { level: 9 }));
console.log(JSON.stringify({ ...metadata, triangles: coordinates.reduce((n,obj)=>n+obj.mesh.faces.length/3,0),
  uniqueTriangles: distinctCoordinates.reduce((n,obj)=>n+obj.mesh.faces.length/3,0), compressedBytes: glb.length }, null, 2));
