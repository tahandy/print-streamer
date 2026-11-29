import assert from 'node:assert/strict';
import test from 'node:test';
import { identifyDuplicates } from './instances.mjs';

const corners = [[0,0], [7,0], [7,3], [0,3]];
function object(name, { shape = corners, transform = ([x,y]) => [x,y], tool = 0 } = {}) {
  const polygon = shape.map(transform);
  const segments = polygon.map((p, i) => [...p, ...polygon[(i+1) % polygon.length], 0.2, 0.45, 0.2, tool, 'Outer wall']);
  return { name, polygon, segments, min: [Math.min(...polygon.map(p=>p[0])), Math.min(...polygon.map(p=>p[1])), 0], duplicateOf:null };
}

test('translated and rotated instances keep their original geometry and refer to one representative', () => {
  const original = object('plate.stl_id_0_copy_0');
  const translated = object('plate.stl_id_1_copy_0', {transform:([x,y])=>[x+34.903,y+5.553]});
  const rotated = object('plate.stl_id_0_copy_1', {transform:([x,y])=>[20-y,10+x]});
  const placed = structuredClone(rotated.segments);
  identifyDuplicates([original,translated,rotated]);
  assert.equal(original.duplicateOf, null);
  assert.equal(translated.duplicateOf, original.name);
  assert.equal(rotated.duplicateOf, original.name);
  assert.deepEqual(rotated.segments, placed);
});

test('distinct files, filament colors, and geometry remain visible under duplicate filtering', () => {
  const original = object('plate.stl_id_0_copy_0');
  const sameName = object('plate.stl_id_1_copy_0', {shape:[[0,0],[7,0],[7,3],[3,1],[0,3]]});
  const colorVariant = object('plate.stl_id_2_copy_0', {tool:1});
  const otherDesign = object('another.stl_id_3_copy_0');
  const objects = [original,sameName,colorVariant,otherDesign];
  identifyDuplicates(objects);
  assert.ok(objects.every(o => o.duplicateOf === null));
});
