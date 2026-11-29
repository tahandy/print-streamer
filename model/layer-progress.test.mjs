import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { completedHeightByLayer, futureOpacity, layerProgress } from '../src/layerProgress.mjs';

const dragon = JSON.parse(readFileSync(new URL('../public/model/dragon.json', import.meta.url)));
const heights = completedHeightByLayer(dragon);
function progress(job, connected = true) {
  return layerProgress(heights, dragon.sourceSha256, {connected, job: {
    sourceSha256: dragon.sourceSha256, currentLayer: 2, state: 'printing', ...job,
  }});
}

test('the active layer stays ghosted, including the first and last physical dragon layers', () => {
  assert.equal(progress({currentLayer: 1}).completedZMm, -Infinity);
  assert.equal(progress({currentLayer: 2}).completedZMm, 0.24);
  assert.equal(progress({currentLayer: 75, state: 'paused'}).completedZMm, 14.84);
  assert.equal(progress({currentLayer: 152}).completedZMm, 30.24);
  assert.equal(dragon.reportedTotalLayers, 153);
  assert.equal(progress({currentLayer: 153}).completedZMm, null);
  assert.equal(progress({state: 'complete', currentLayer: 152}).message, 'Print complete');
  assert.equal(progress({state: 'complete', currentLayer: 152}).completedZMm, null);
});

test('missing reports, unverified jobs and lost telemetry restore the full model', () => {
  for (const currentLayer of [null, 0, -1, 2.5, 1000]) assert.equal(progress({currentLayer}).completedZMm, null);
  for (const sourceSha256 of [undefined, null, 'different']) assert.equal(progress({sourceSha256}).completedZMm, null);
  for (const state of ['standby', 'cancelled', 'error']) assert.equal(progress({state}).completedZMm, null);
  assert.equal(progress({}, false).completedZMm, null);
  assert.equal(layerProgress(heights, dragon.sourceSha256, null).completedZMm, null);
});

test('the layer map uses variable heights and carries completed geometry across empty reports', () => {
  const model = {orderedLayerReports: true, layerHeightsMm: [0.3, 0.44, 0.7],
    reportedLayers: [0.3, null, 0.44, 0.7].map((objectTopZMm, i) => ({reportedLayer: i + 1, objectTopZMm}))};
  assert.deepEqual([...completedHeightByLayer(model).values()], [-Infinity, 0.3, 0.3, 0.44]);
  assert.equal(completedHeightByLayer({...model, orderedLayerReports: false}), null);
  assert.equal(completedHeightByLayer({...model, orderedLayerReports: undefined}), null);
  assert.equal(completedHeightByLayer({...model, layerHeightsMm: [0.3, 0.38, 0.44, 0.7]}), null);
  assert.equal(completedHeightByLayer({...model, reportedLayers: model.reportedLayers.slice(1)}), null);
  assert.equal(completedHeightByLayer({layerHeightsMm: [0.3, 0.2],
    reportedLayers: [{reportedLayer: 1, objectTopZMm: 0.3}, {reportedLayer: 2, objectTopZMm: 0.2}]}), null);
});

test('old scenes use 25% and zero is a valid unprinted opacity', () => {
  assert.equal(futureOpacity(undefined), 0.25);
  assert.equal(futureOpacity(NaN), 0.25);
  assert.equal(futureOpacity(0), 0);
  assert.equal(futureOpacity(0.62), 0.62);
  assert.equal(futureOpacity(4), 1);
});
