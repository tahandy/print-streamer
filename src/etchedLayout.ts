import { makeWidget, type Scene, type Widget } from './scene';
import type { ImageSize } from './cameraCrop';

export function printerHeader(scene: Scene) {
  if (scene.themeHeaderId !== undefined) {
    return scene.widgets.find(w => w.type === 'text' && w.id === scene.themeHeaderId);
  }
  return scene.widgets.find(w => w.type === 'text' && (w.id === 'printer' || w.name.toLowerCase() === 'printer name'));
}

export function layoutCamera(scene: Scene) {
  const cameras = scene.widgets.filter(w => w.visible && w.type === 'camera');
  return cameras.find(w => w.cameraMode === 'layer-lapse') ?? cameras[0];
}

function layoutUnit(scene: Scene) {
  return Math.min(scene.width / 1920, scene.height / 1080);
}

/** Older camera-left presets extended the header over the camera by 68% of
 * its height. Trim that preset rectangle while retaining its right edge. */
export function fitLegacyEtchedHeader(scene: Scene): Scene {
  if (scene.theme !== 'etched-hinge') return scene;
  const header = printerHeader(scene), camera = layoutCamera(scene);
  if (!header || !camera || header.locked || header.rotation || camera.rotation || header.y !== camera.y) return scene;
  const x = Math.round(camera.x + camera.w + 12 * layoutUnit(scene));
  const inset = x - header.x;
  // Each widget's coordinates and dimensions were rounded independently.
  if (inset <= 0 || inset >= header.w || Math.abs(inset - header.h * .68) > 2) return scene;
  return {...scene, widgets: scene.widgets.map(w => w === header ? {...w, x, w: w.w - inset} : w)};
}

/** Arrange one of each broadcast widget. Preserve camera crops, data bindings,
 * model settings, locks and extra layers from the operator's draft. */
export function etchedLayout(scene: Scene, source?: ImageSize): Scene {
  const visible = scene.widgets.filter(w => w.visible);
  const previousHeader = printerHeader(scene);
  const header = previousHeader?.visible ? previousHeader
    : { ...makeWidget('text'), name: 'Printer name', text: 'CREATOR 5 PRO' };
  const camera = layoutCamera(scene) ?? { ...makeWidget('camera'), name: 'Layer-lapse', cameraMode: 'layer-lapse' as const };
  const xray = visible.find(w => w.type === 'xray') ?? makeWidget('xray');
  const model = visible.find(w => w.type === 'model') ?? makeWidget('model');
  const rack = visible.find(w => w.type === 'toolchange' && w.toolLayout === 'rack')
    ?? { ...makeWidget('toolchange'), name: 'Tool rack', toolLayout: 'rack' as const };
  const progress = visible.find(w => w.type === 'progress') ?? makeWidget('progress');

  const unit = layoutUnit(scene);
  const pad = 16 * unit, gap = 12 * unit, stripH = 86 * unit;
  const columnsW = scene.width - 2 * pad - gap;
  const maxCameraH = scene.height - 2 * pad - stripH - gap;
  const aspect = source && source.width > 0 && source.height > 0
    ? source.width * (camera.crop?.width ?? 1) / (source.height * (camera.crop?.height ?? 1))
    : camera.w / camera.h;
  const leftW = Math.min(columnsW * .72, Math.max(columnsW * .62, maxCameraH * aspect));
  const cameraH = Math.min(maxCameraH, Math.max(maxCameraH * .92, leftW / aspect));
  const top = (scene.height - cameraH - stripH - gap) / 2;
  const bottom = scene.height - top;
  const right = pad + leftW + gap, rightW = scene.width - pad - right;
  const headerH = Math.min(126 * unit, rightW * .21);
  const xrayY = top + headerH + gap;
  const xrayH = (bottom - xrayY - gap) * .46;
  const modelY = xrayY + xrayH + gap;
  const rackW = leftW * .345;

  function place(widget: Widget, x: number, y: number, w: number, h: number, style: Partial<Widget> = {}): Widget {
    if (widget.locked) return widget;
    return { ...widget, radius: 0, borderWidth: 0, ...style, rotation: 0, x: Math.round(x), y: Math.round(y),
      w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
  }
  const arranged = [
    place(camera, pad, top, leftW, cameraH),
    place(xray, right, xrayY, rightW, xrayH, {fontSize: 22 * unit, background: '#090c0a'}),
    place(model, right, modelY, rightW, bottom - modelY),
    place(rack, pad, top + cameraH + gap, rackW, stripH, {fontSize: 32 * unit, background: '#090c0a',
      otherToolLayoutHeight: rack.otherToolLayoutHeight ?? 202 * unit}),
    place(progress, pad + rackW, top + cameraH + gap, leftW - rackW, stripH, {
      fontSize: 26 * unit, color: '#81fb21', background: '#090c0a', telemetrySource: 'moonraker',
      text: ['Print progress', 'DEMO PRINT PROGRESS'].includes(progress.text)
        ? '{{job.current_layer}} / {{job.total_layers}}' : progress.text,
    }),
    place(header, right, top, rightW, headerH, {
      fontSize: 36 * unit, color: '#f1f3ef', font: 'sans', align: 'right',
    }),
  ];
  const byId = new Map(arranged.map(w => [w.id, w]));
  const widgets = scene.widgets.flatMap(w => w.id === header.id && !w.locked ? [] : [byId.get(w.id) ?? w]);
  const present = new Set(widgets.map(w => w.id));
  for (const w of arranged) if (!present.has(w.id)) widgets.push(w);
  return {...scene, theme: 'etched-hinge', themeHeaderId: header.id, background: '#070908', surface: 'solid', widgets};
}
