import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { buildXray } from './xray.mjs';
import { liveXrayLayer } from '../src/xray.mjs';

const extent = { min: [0, 0, 0], max: [60, 60, 2] };
const segment = (a, b, z, role) => [a, a, b, b, z, .4, .2, 0, role];
const objects = [{ segments: [
  segment(0, 1, .2, 'Inner wall'), segment(1, 2, .2, 'Outer wall'), segment(5, 6, .2, 'Overhang wall'),
  segment(2, 3, .2, 'Sparse infill'), segment(2, 3, .4, 'Internal Bridge'), segment(3, 4, .4, 'Top surface'),
  segment(4, 5, .4, 'Custom'),
] }];
const reports = [{reportedLayer: 1, objectTopZMm: .2}, {reportedLayer: 2, objectTopZMm: null}, {reportedLayer: 3, objectTopZMm: .4}];
const data = buildXray(objects, extent, 'fixture', reports, 4, true);
const printer = (currentLayer, state = 'printing', sourceSha256 = 'fixture') => ({
  connected: true, job: {state, currentLayer, sourceSha256},
});

test('X-ray preserves disjoint extrusions and classifies walls, infill, surfaces and bridges', () => {
  assert.deepEqual(data.bounds, [0, 0, 60, 60]);
  assert.deepEqual(data.slices.map(s => s.z), [.2, .4]);
  assert.deepEqual(data.slices[0].paths, {wall: 'M0,0L1,1 2,2 M5,5L6,6', infill: 'M2,2L3,3'});
  assert.deepEqual(Object.keys(data.slices[1].paths), ['bridge', 'surface', 'other']);
});

test('X-ray selects the exact active report and clears the slice for an unverifiable or unmapped job', () => {
  assert.equal(liveXrayLayer(data, printer(1)).slice, data.slices[0]);
  assert.deepEqual(liveXrayLayer(data, printer(3, 'paused')), {message: 'Paused', layer: 3, slice: data.slices[1]});
  assert.match(liveXrayLayer(data, printer(2)).message, /No object extrusion/);
  assert.match(liveXrayLayer(data, printer(4)).message, /No mapped slice/);
  for (const p of [null, printer(null), printer(2), printer(4), printer(3, 'complete'), printer(3, 'standby'),
    printer(3, 'printing', null), printer(3, 'printing', 'different')]) assert.equal(liveXrayLayer(data, p).slice, null);
  const unordered = buildXray(objects, extent, 'fixture', reports, 4, false);
  assert.equal(liveXrayLayer(unordered, printer(1)).slice, null);
  assert.equal(unordered.slices.length, 2);
  const ambiguous = buildXray(objects, extent, 'fixture', [...reports, {reportedLayer: 4, objectTopZMm: .2}], 4, true);
  assert.equal(liveXrayLayer(ambiguous, printer(4)).slice, null);
});

test('bundled X-ray matches the dragon source, object bounds, all mapped heights and extrusion counts', () => {
  const read = name => readFileSync(new URL('../public/model/' + name, import.meta.url));
  const manifest = JSON.parse(read('dragon.json'));
  const asset = JSON.parse(gunzipSync(read('dragon-xray.json.gz')));
  assert.equal(asset.sourceSha256, manifest.sourceSha256);
  assert.deepEqual(asset.reports, manifest.reportedLayers);
  assert.deepEqual(asset.slices.map(s => s.z), manifest.layerHeightsMm);
  const bounds = manifest.objects.map(o => o.boundsMm);
  assert.deepEqual(asset.bounds, [Math.min(...bounds.map(b => b.min[0])), Math.min(...bounds.map(b => b.min[1])),
    Math.max(...bounds.map(b => b.max[0])), Math.max(...bounds.map(b => b.max[1]))]);
  // Each L starts a continuous extrusion run. Each coordinate following it is a deposited segment.
  let segments = 0;
  for (const {paths} of asset.slices) for (const path of Object.values(paths)) {
    for (const run of path.split('M').slice(1)) segments += run.split('L')[1].trim().split(' ').length;
  }
  assert.equal(segments, manifest.objects.reduce((n, o) => n + o.segments, 0));
});
