import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { exportSceneFiles, importSceneFiles, isPackagePath, MAX_SCENE_BYTES } from '../src/scenePackage.mjs';

const utf8 = value => new TextEncoder().encode(value);
const json = value => utf8(JSON.stringify(value));
const unpackJson = bytes => JSON.parse(new TextDecoder().decode(bytes));
const url = (mime, bytes) => 'data:' + mime + ';base64,' + Buffer.from(bytes).toString('base64');

function widget(id, changes = {}) {
  return {
    id, name: id, type: 'image', x: 24, y: -5, w: 300, h: 170, rotation: 4, visible: true, locked: false,
    opacity: 1, background: 'transparent', borderColor: '#000000', borderWidth: 0, radius: 0,
    color: '#ffffff', fontSize: 16, text: '', src: '', rotating: false, ...changes,
  };
}
function scene(...widgets) {
  return {version: 1, name: 'LAN studio', width: 1920, height: 1080, background: '#223344', widgets};
}
function reader(layout, assets = new Map()) {
  return async path => path === 'scene.json' ? json(layout) : assets.get(path) ?? null;
}

test('stock and embedded artwork deduplicate, import independently and re-export identically', async () => {
  const stock = await readFile(new URL('../public/mark.svg', import.meta.url));
  const jpeg = Uint8Array.of(255,216,255,224,18,45,61,77,255,217);
  const source = scene(
    widget('mark', {name:'Studio mark', src:'/mark.svg'}),
    widget('stock-copy', {src:'/mark.svg'}),
    widget('embedded-copy', {src:url('image/svg+xml', stock)}),
    widget('photo', {name:'Caméra', src:url('image/JPG', jpeg)}),
    widget('second-photo', {src:url('image/jpeg', jpeg)}),
    widget('spare'),
    widget('model', {type:'model', ghostLayers:true, futureLayerOpacity:0, hideDuplicates:false, showPurgeTower:true,
      rotating:true, filamentXray:true, xrayNormalTurns:4}),
    widget('message', {type:'text', text:'{{job.title}}\n→', font:'mono', align:'center', src:'previous unused field'}),
    widget('cam', {type:'camera', crop:{x:0.2,y:0.1,width:0.8,height:0.4}, cameraMode:'layer-lapse', replaySpan:'recent',
      showCameraLabel:false, liveSeconds:8, replaySeconds:3}),
    widget('status', {type:'toolchange', toolLayout:'rack', otherToolLayoutHeight:202, telemetrySource:'moonraker'}),
    widget('slice', {type:'xray', xrayZoom:4.25, xrayFocusX:0.32, xrayFocusY:0.71}),
  );
  source.theme = 'etched-hinge';
  source.themeHeaderId = 'message';
  const snapshot = structuredClone(source);
  let stockLoads = 0;
  const files = await exportSceneFiles(source, {loadStockImage: async () => { stockLoads++; return stock; }});
  assert.equal(stockLoads, 1);
  assert.deepEqual(source, snapshot);
  assert.equal(files.size, 3);
  const manifest = unpackJson(files.get('scene.json'));
  assert.match(new TextDecoder().decode(files.get('scene.json')), /^\{\n  "version": 1,[\s\S]*\n\}\n$/);
  const [markPath,,, photoPath] = manifest.widgets.map(w => w.src);
  assert.match(markPath, /^assets\/studio-mark-[a-f0-9]{16}\.svg$/);
  assert.match(photoPath, /^assets\/camera-[a-f0-9]{16}\.jpg$/);
  assert.deepEqual(manifest.widgets.slice(0,6).map(w => w.src), [markPath, markPath, markPath, photoPath, photoPath, '']);
  assert.deepEqual([...files.get(markPath)], [...stock]);
  assert.deepEqual(files.get(photoPath), jpeg);
  const reads = [];
  const restored = await importSceneFiles(async path => { reads.push(path); return files.get(path) ?? null; });
  assert.deepEqual(reads, ['scene.json', markPath, photoPath]);
  const expected = structuredClone(snapshot);
  for (const w of expected.widgets.slice(0,3)) w.src = url('image/svg+xml', stock);
  for (const w of expected.widgets.slice(3,5)) w.src = url('image/jpeg', jpeg);
  assert.deepEqual(restored, expected);
  const again = await exportSceneFiles(restored);
  for (const [path, bytes] of files) assert.deepEqual([...again.get(path)], [...bytes]);
  assert.equal(again.size, files.size);
});

test('manually edited files, nested asset names, percent-encoded SVG and older layouts work', async () => {
  const svg = '<?xml version="1.0"?>\n<!-- artwork -->\n<!DOCTYPE svg>\n<svg xmlns="http://www.w3.org/2000/svg"><text>龍</text></svg>';
  const second = svg.replace('龍', 'Fire');
  const source = scene(
    widget('a', {name:'Logo', src:'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)}),
    widget('b', {name:'Logo', src:'data:image/svg+xml,' + second}),
  );
  const files = await exportSceneFiles(source);
  const manifest = unpackJson(files.get('scene.json'));
  assert.notEqual(manifest.widgets[0].src, manifest.widgets[1].src);
  assert.deepEqual(files.get(manifest.widgets[0].src), utf8(svg));
  manifest.name = 'Edited in a text editor';
  manifest.widgets[0].src = 'assets/My artwork/Modified.SVG';
  manifest.widgets[0].x = 92;
  files.set(manifest.widgets[0].src, utf8(second));
  const restored = await importSceneFiles(reader(manifest, files));
  assert.equal(restored.widgets[0].src, url('image/svg+xml', utf8(second)));
  assert.equal(restored.name, manifest.name);
  assert.equal(restored.widgets[0].x, 92);
  assert.equal(Object.hasOwn(restored, 'surface'), false);
  assert.equal(Object.hasOwn(restored.widgets[0], 'font'), false);
});

test('PNG, GIF and WebP return the original binary without UTF-8 conversion', async () => {
  const images = new Map([
    ['png', Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64'))],
    ['gif', Uint8Array.from(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'))],
    ['webp', Uint8Array.from(Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v89WAAAAA==', 'base64'))],
  ]);
  const layout = scene(...Array.from(images, ([format, bytes]) => widget(format, {src:url('image/' + format, bytes)})));
  const files = await exportSceneFiles(layout);
  const manifest = unpackJson(files.get('scene.json'));
  for (const w of manifest.widgets) assert.deepEqual(files.get(w.src), images.get(w.id));
  assert.deepEqual(await importSceneFiles(async path => files.get(path)), layout);
});

test('paths stay under assets and use portable Windows filenames', async () => {
  for (const good of ['scene.json', 'assets/a.png', 'assets/Sub folder/東京.svg', 'assets/100% nice.png']) assert.ok(isPackagePath(good), good);
  const bad = [null, '/assets/p.png', 'assets/../escape.png', 'assets/..\\outside.png', 'assets/a//b.gif',
    'assets/TeST./a.png', 'assets/Nul.gif', 'assets/PRN/document', 'assets/COM¹.png', 'assets/q:alt.png',
    'assets/COM1 .jpg', 'assets/.', 'assets/', 'assets/logo. ', 'assets/%2e%2e/x.png', 'C:/test/assets/a.svg',
    'assets/bad?.png', 'assets/' + 'a'.repeat(256), '../scene.json', 'SCENE.JSON'];
  for (const path of bad) assert.equal(isPackagePath(path), false, String(path));
  const aliases = scene(widget('first', {src:'assets/Note.svg'}), widget('alias', {src:'assets/note.SVG'}));
  await assert.rejects(importSceneFiles(reader(aliases)), /alias.*ambiguous/);
});

test('missing, unsupported, unreadable and mislabelled artwork errors identify the widget and filename', async () => {
  const w = widget('logo', {name:'Printer logo', src:'assets/artwork.png'});
  const layout = scene(w);
  await assert.rejects(importSceneFiles(reader(layout)), /Printer logo.*missing.*assets\/artwork\.png/);
  await assert.rejects(importSceneFiles(async path => {
    if (path === 'scene.json') return json(layout);
    throw new Error('EACCES');
  }), /Printer logo.*could not read.*assets\/artwork\.png/);
  await assert.rejects(importSceneFiles(reader(layout, new Map([[w.src, utf8('renamed text file')]]))), /Printer logo.*image\/png.*assets\/artwork\.png/);
  w.src = 'assets/other.txt';
  await assert.rejects(importSceneFiles(reader(layout)), /Printer logo.*unsupported.*other\.txt/);
  for (const value of ['/mark.svg', 'https://camera/image.gif', 'assets/../outside.png', 'scene.json', 'data:image/gif;base64,AA==']) {
    w.src = value;
    let reads = 0;
    await assert.rejects(importSceneFiles(async path => { reads++; assert.equal(path, 'scene.json'); return json(layout); }), /Printer logo.*assets\//);
    assert.equal(reads, 1);
  }
  await assert.rejects(exportSceneFiles(scene(widget('mark', {src:'/mark.svg'}))), /mark.*missing.*mark\.svg/);
  for (const src of ['https://example.invalid/a.svg', 'data:text/html,<html/>', 'data:image/jpeg;base64,!!!', 'data:image/gif;base64,']) {
    await assert.rejects(exportSceneFiles(scene(widget('Brand icon', {src}))), /Brand icon/);
  }
});

test('shape validation rejects ambiguous IDs, unsupported widget types and invalid optional fields before reading artwork', async () => {
  const img = widget('first', {src:'assets/logo.webp'});
  for (const patch of [
    {id:'first'}, {type:'iframe'}, {rotation:'0'}, {borderWidth:-1}, {w:0}, {visible:null}, {hideDuplicates:1},
      {align:'justify'}, {futureLayerOpacity:1.1}, {replaySeconds:0}, {crop:{x:0.7,y:0,width:0.7,height:1}},
      {xrayZoom:0}, {xrayFocusX:-0.1}, {xrayFocusY:1.5},
      {filamentXray:'yes'}, {xrayNormalTurns:0}, {xrayNormalTurns:1.5},
      {otherToolLayoutHeight:0}, {otherToolLayoutHeight:'202'},
  ]) {
    const invalid = scene(img, widget('other', patch));
    await assert.rejects(importSceneFiles(async path => { assert.equal(path, 'scene.json'); return json(invalid); }), /Widget 2/);
  }
  await assert.rejects(exportSceneFiles(scene(widget('widget', {x:Infinity}))), /invalid x/);
  await assert.rejects(importSceneFiles(reader({...scene(), version: 2})), /version 1/);
  await assert.rejects(importSceneFiles(async () => Uint8Array.of(0xc0,0x90)), /UTF-8 JSON/);
  await assert.rejects(importSceneFiles(async () => null), /Missing scene\.json/);
});

test('the 16 MiB stored limit counts every use of a shared image before expanding it', async () => {
  const large = new Uint8Array(3 * 1024 * 1024);
  large.set([137,80,78,71,13,10,26,10]);
  const layout = scene(...Array.from({length:4}, (_,i) => widget(String(i), {src:'assets/shared.png'})));
  let reads = 0;
  await assert.rejects(importSceneFiles(async path => {
    if (path === 'scene.json') return json(layout);
    reads++;
    return large;
  }), /16 MiB/);
  assert.equal(reads, 1);
  const expanded = url('image/png', large);
  for (const w of layout.widgets) w.src = expanded;
  await assert.rejects(exportSceneFiles(layout), /16 MiB/);
});

test('the scene envelope includes Unicode text and the revision wrapper', async () => {
  const layout = scene(widget('caption', {type:'text'}));
  const overhead = json({revision:Number.MAX_SAFE_INTEGER,scene:layout}).length;
  layout.widgets[0].text = 'é'.repeat(Math.ceil((MAX_SCENE_BYTES - overhead + 1) / 2));
  await assert.rejects(exportSceneFiles(layout), /16 MiB/);
});
