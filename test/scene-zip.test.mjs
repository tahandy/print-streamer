import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync } from 'fflate';
import { packSceneZip, unpackSceneZip } from '../src/sceneZip.mjs';

const text = value => new TextEncoder().encode(value);
const scene = text('{"version":1, "name":"Archive test"}\n');

test('ZIP round-trip preserves JSON and binary artwork, including standard ZIP directory entries', () => {
  const img = Uint8Array.of(73, 77, 65, 71, 69, 0, 255);
  const files = new Map([['scene.json', scene], ['assets/logo.png', img]]);
  assert.deepEqual(unpackSceneZip(packSceneZip(files)), files);
  for (const slash of ['/', '\\']) {
    const zip = zipSync({'scene.json': scene, 'notes.txt': text('Working notes'), ['assets' + slash]: new Uint8Array(), ['assets'+slash+'logo.png']: img});
    assert.deepEqual(unpackSceneZip(zip), files);
  }
});

test('missing manifest, ambiguous names, paths outside assets and corrupt archives fail to import', () => {
  assert.throws(() => unpackSceneZip(zipSync({'assets/logo.svg':text('data')})), /scene\.json/);
  assert.throws(() => unpackSceneZip(zipSync({'scene.json':scene,'assets/a.png':scene,'assets/A.png':scene})), /Duplicate/);
  assert.throws(() => unpackSceneZip(zipSync({'scene.json':scene,'assets/../other.png':scene})), /path/);
  const damaged = zipSync({'scene.json': [scene,{level:0}]});
  damaged[30 + 'scene.json'.length] ^= 1;
  assert.throws(() => unpackSceneZip(damaged), /Damaged/);
  assert.throws(() => unpackSceneZip(damaged.subarray(0,8)), /ZIP/);
});
