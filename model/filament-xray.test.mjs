import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { buildFilamentSurfaces, buildSurface } from './surface.mjs';
import { filamentTransition, normalRotations, printAssignments, printPalette, ROTATION_MS, toolAtTurn, visibleFilaments } from '../src/filamentCycle.mjs';

test('spool colors and tool labels follow only the matching print, with a per-tool slicer fallback', () => {
  const model = {sourceSha256:'dragon',filaments:[{tool:0,color:'#555555'},{tool:1,color:'#ffffff'}]};
  const assigned = {sourceTool:0,lane:'extruder3',label:'T3',color:'#3366ff'};
  const status = {connected:true,job:{state:'paused',sourceSha256:'dragon',filamentAssignments:[assigned]}};
  const {filaments,colors} = printPalette(model.filaments,printAssignments(model,status));
  assert.deepEqual(filaments,[{tool:0,sourceTools:[0],label:'T3',color:'#3366ff'},
    {tool:1,sourceTools:[1],label:'T1',color:'#ffffff'}]);
  assert.equal(colors.get(0),'#3366ff');
  for (const job of [{state:'standby'},{state:'error'},{sourceSha256:'other'},{sourceSha256:null}])
    assert.deepEqual(printAssignments(model,{...status,job:{...status.job,...job}}),[]);
  assert.deepEqual(printAssignments(model,{...status,connected:false}),[]);
  const shared = printPalette(model.filaments,[assigned,{...assigned,sourceTool:1}]).filaments;
  assert.deepEqual(shared,[{tool:0,sourceTools:[0,1],label:'T3',color:'#3366ff'}]);
  assert.equal(toolAtTurn(1,1,shared),null);
  const sameColor = printPalette(model.filaments,[assigned,{...assigned,sourceTool:1,lane:'extruder1',label:'T1'}]);
  assert.equal(sameColor.filaments.length,2);
  assert.equal(printPalette(model.filaments,[{...assigned,color:null}]).filaments[0].color,'#555555');
});

test('only tools on visible print objects enter the rotation, in tool order', () => {
  const filaments = [5, 4, 1, 0].map(tool => ({tool, color: '#ffffff'}));
  const model = {filaments, objects: [{tools:[4]}, {tools:[1, 4], duplicateOf:'dragon'}]};
  assert.deepEqual(visibleFilaments(model).map(f => f.tool), [1, 4]);
  const unique = visibleFilaments(model, true);
  assert.deepEqual(unique.map(f => f.tool), [4]);
  for (const turns of [0, 1, 1.5, 2]) assert.equal(toolAtTurn(turns, 1, unique), null);
});

test('one X-ray turn is divided equally and full color resumes at the boundary', () => {
  assert.equal(normalRotations(undefined), 3);
  assert.equal(normalRotations(0), 3);
  for (const cadence of [1, 3, 7]) {
    for (const tools of [[0, 1], [0, 2, 3, 7]]) {
      const filaments = tools.map(tool => ({tool}));
      for (const start of [0, cadence + 1]) {
        assert.equal(toolAtTurn(start, cadence, filaments), null);
        assert.equal(toolAtTurn(start + cadence - 0.0001, cadence, filaments), null);
        for (const [i, tool] of tools.entries()) {
          const begin = start + cadence + i / tools.length;
          assert.equal(toolAtTurn(begin, cadence, filaments), tool);
          assert.equal(toolAtTurn(begin + 1 / tools.length - 0.0001, cadence, filaments), tool);
        }
        assert.equal(toolAtTurn(start + cadence + 1, cadence, filaments), null);
      }
    }
  }
});

test('a filament enclosed by other deposits has its own interior surface', () => {
  const segments = [];
  for (let z = 1; z <= 10; z++) {
    for (let y = 0; y <= 10; y++) segments.push([0, y * 0.25, 3, y * 0.25, z * 0.2, 0.5, 0.2, 0]);
    if (z === 5) segments.push([1, 1.25, 2, 1.25, z * 0.2, 0.5, 0.2, 1]);
  }
  const bounds = [[-0.25, -0.25, 0], [3.25, 2.75, 2]];
  assert.deepEqual([...new Set(buildSurface(segments, ...bounds).faceTools)], [0]);
  const parts = buildFilamentSurfaces(segments, ...bounds, [0, 1, 2]);
  assert.deepEqual(parts.map(part => part.tool), [0, 1]);
  for (const {tool, mesh} of parts) assert.deepEqual([...new Set(mesh.faceTools)], [tool]);
});

test('normal, isolated filaments and the return to normal crossfade on the drawn rotation clock', () => {
  const filaments = [{tool: 0}, {tool: 3}];
  const frame = turns => filamentTransition(turns, 3, filaments);
  assert.deepEqual(frame(0), {from: null, to: null, mix: 1});
  assert.deepEqual(frame(2.999), {from: null, to: null, mix: 1});
  for (const [boundary, from, to] of [[3, null, 0], [3.5, 0, 3], [4, 3, null], [7, null, 0]]) {
    for (const [ms, mix] of [[0, 0], [250, 0.15625], [500, 0.5], [750, 0.84375]]) {
      assert.deepEqual(frame(boundary + ms / ROTATION_MS), {from, to, mix});
    }
    assert.deepEqual(frame(boundary + 1000 / ROTATION_MS), {from: to, to, mix: 1});
  }
  assert.deepEqual(filamentTransition(4, 3, [{tool: 1}]), {from: null, to: null, mix: 1});
});

test('short filament slots keep a fully isolated interval between fades', () => {
  const filaments = Array.from({length: 32}, (_, tool) => ({tool}));
  assert.deepEqual(filamentTransition(1 + 1/32 + 1/128, 1, filaments), {from: 0, to: 1, mix: 0.5});
  assert.deepEqual(filamentTransition(1 + 1/32 + 1/64, 1, filaments), {from: 1, to: 1, mix: 1});
});

test('shipped interior parts match the dragon source, colors, instances and plate coordinates', () => {
  const asset = name => readFileSync(new URL('../public/model/' + name, import.meta.url));
  function glb(name) {
    const buffer = gunzipSync(asset(name));
    return JSON.parse(buffer.toString('utf8', 20, 20 + buffer.readUInt32LE(12)));
  }
  const model = JSON.parse(asset('dragon.json'));
  const base = glb('dragon.glb.gz'), inside = glb('dragon-filaments.glb.gz');
  assert.equal(model.hasFilamentInterior, true);
  assert.equal(inside.scenes[0].extras.sourceSha256, model.sourceSha256);
  assert.deepEqual(inside.scenes[0].extras.boundsMm, base.scenes[0].extras.boundsMm);
  assert.equal(inside.scenes[0].extras.filamentInteriorVersion, 1);
  for (const object of model.objects) {
    const original = base.nodes.find(node => node.extras.objectName === object.name);
    const parts = inside.nodes.filter(node => node.extras.objectName === object.name);
    assert.deepEqual(parts.map(node => node.extras.tool), object.tools);
    for (const node of parts) {
      assert.deepEqual(node.translation, original.translation);
      assert.equal(node.extras.duplicateOf, object.duplicateOf);
      const filament = model.filaments.find(f => f.tool === node.extras.tool);
      for (const p of inside.meshes[node.mesh].primitives) {
        assert.equal(inside.materials[p.material].name, 'T' + filament.tool + ' ' + filament.color);
        assert.ok(inside.accessors[p.indices].count >= 3);
      }
    }
  }
  assert.deepEqual(visibleFilaments(model, true).map(f => f.tool), [0, 1]);
});
