import type { CameraCrop } from './cameraCrop';

export type WidgetType = 'text' | 'image' | 'shape' | 'progress' | 'camera' | 'model' | 'layers' | 'toolchange' | 'xray';

export interface Widget {
  id: string;
  type: WidgetType;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  locked: boolean;
  visible: boolean;
  opacity: number;
  background: string;
  borderColor: string;
  borderWidth: number;
  radius: number;
  color: string;
  fontSize: number;
  text: string;
  src: string;
  rotating: boolean;
  crop?: CameraCrop;
  cameraMode?: 'live' | 'layer-lapse';
  replaySpan?: 'whole' | 'recent';
  liveSeconds?: number;
  replaySeconds?: number;
  showCameraLabel?: boolean;
  toolLayout?: 'compact' | 'rack';
  otherToolLayoutHeight?: number;
  hideDuplicates?: boolean;
  showPurgeTower?: boolean;
  ghostLayers?: boolean;
  filamentXray?: boolean;
  xrayNormalTurns?: number;
  futureLayerOpacity?: number;
  xrayZoom?: number;
  xrayFocusX?: number;
  xrayFocusY?: number;
  telemetrySource?: 'demo' | 'moonraker';
  font?: 'display' | 'sans' | 'mono';
  align?: 'left' | 'center' | 'right';
}

export interface Scene {
  version: 1;
  name: string;
  width: number;
  height: number;
  background: string;
  widgets: Widget[];
  surface?: 'studio' | 'solid';
  theme?: 'etched-hinge';
  themeHeaderId?: string;
}

export function toolLayoutSize(widget: Widget, toolLayout: 'rack' | 'compact') {
  // Remember each layout's authored height when switching between a tile row
  // and the taller text widget. Never enlarge a smaller legacy rack on load.
  const rowHeight = Math.min(widget.h, Math.max(16, Math.ceil(widget.w / 7)));
  return {toolLayout, h:widget.otherToolLayoutHeight ?? (toolLayout === 'rack' ? rowHeight : widget.h),
    otherToolLayoutHeight:widget.h};
}

export function fitLegacyToolRacks(scene: Scene): Scene {
  const needsFit = (w: Widget) => w.type === 'toolchange' && w.toolLayout === 'rack' && w.otherToolLayoutHeight === undefined;
  if (!scene.widgets.some(needsFit)) return scene;
  return {...scene, widgets: scene.widgets.map(widget => {
    if (!needsFit(widget)) return widget;
    const fitted = {...widget, ...toolLayoutSize(widget, 'rack')};
    // Keep the existing center, which is also the rotation pivot.
    return {...fitted, y:widget.y + (widget.h - fitted.h) / 2};
  })};
}

const defaults: Record<WidgetType, Partial<Widget>> = {
  text: { name: 'Text', w: 540, h: 90, fontSize: 54, text: 'New text' },
  image: { name: 'Image', w: 180, h: 180, src: '/mark.svg' },
  shape: { name: 'Shape', w: 360, h: 160, background: '#b85830' },
  progress: { name: 'Print progress', w: 600, h: 86, fontSize: 28, color: '#ff985c', text: 'Print progress' },
  camera: { name: 'Printer camera', w: 560, h: 315, radius: 12 },
  model: { name: '3D model', w: 920, h: 740 },
  xray: { name: 'Layer X-ray', w: 520, h: 460, fontSize: 22, background: '#161e21', radius: 12, borderWidth: 2, borderColor: '#39464a' },
  layers: { name: 'Layer status', w: 510, h: 202, fontSize: 47, background: '#1d211f', radius: 10, borderWidth: 2, borderColor: '#4e514d' },
  toolchange: { name: 'Tool change', w: 560, h: 202, fontSize: 47, background: '#1d211f', radius: 10, borderWidth: 2, borderColor: '#4e514d' },
};

export function makeWidget(type: WidgetType): Widget {
  return {
    id: crypto.randomUUID?.() ?? `widget-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    type, name: type, x: 120, y: 120, w: 400, h: 200, rotation: 0, locked: false,
    visible: true, opacity: 1, background: 'transparent', borderColor: '#fa9158',
    borderWidth: 0, radius: 0, color: '#f5f2ed', fontSize: 36, font: 'sans',
    text: '', src: '', rotating: true, ...defaults[type],
  };
}

function starterWidget(id: string, type: WidgetType, props: Partial<Widget>): Widget {
  return { ...makeWidget(type), id, ...props };
}

export const starterScene: Scene = {
  version: 1,
  name: 'Magma dragon',
  width: 1920,
  height: 1080,
  background: '#222422',
  surface: 'studio',
  widgets: [
    starterWidget('dragon', 'model', { x: 614, y: 46, w: 1250, h: 864 }),
    starterWidget('printer', 'text', {
      name: 'Printer name', x: 80, y: 75, w: 600, h: 54, font: 'mono',
      text: 'CREATOR 5 PRO', fontSize: 31, color: '#ff9d65',
    }),
    starterWidget('title', 'text', {
      name: 'Job title', x: 76, y: 151, w: 610, h: 330, font: 'display',
      text: '{{job.title}}', fontSize: 169,
    }),
    starterWidget('camera', 'camera', {
      x: 82, y: 515, w: 510, h: 320, radius: 10, borderWidth: 2, borderColor: '#68665a',
    }),
    starterWidget('progress', 'progress', {
      x: 82, y: 920, w: 1756, h: 88, fontSize: 30, text: 'DEMO PRINT PROGRESS',
    }),
  ],
};
