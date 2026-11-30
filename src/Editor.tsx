import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from 'react';
import {
  ArrowDown, ArrowUp, Box, Check, CircleCheck, Copy,
  ChevronDown, Download, ExternalLink, Eye, EyeOff, FolderOpen, Grid2X2, Image as ImageIcon, Layers3, LockKeyhole,
  Minus, Monitor, MousePointer2, Plug, Radio, Redo2, SlidersHorizontal, Repeat2, Layers2,
  Square, Trash2, Type, Undo2, UnlockKeyhole, Upload, Video, X, Film, Columns4, ScanLine,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { makeWidget, toolLayoutSize } from './scene';
import type { Scene, Widget, WidgetType } from './scene';
import { SceneView } from './SceneView';
import { etchedLayout, layoutCamera, printerHeader } from './etchedLayout';
import { XrayInspector } from './LayerXray';
import { CameraCropControl } from './CameraCropControl';
import { ConnectionSettings } from './ConnectionSettings';
import { LayerLapseStatus } from './LayerLapseFeed';
import { maxTimerSeconds, replayTiming } from './layerLapse.mjs';
import { PrinterConnection } from './PrinterWidgets';
import { useModelTracking } from './modelTracking';
import { useFilamentXray } from './useFilamentXray';
import { normalRotations } from './filamentCycle.mjs';
import { futureOpacity } from './layerProgress.mjs';
import './editor.css';

type Props = {
  initialScene: Scene;
  saveDraft: (scene: Scene) => Promise<void>;
  publish: (scene: Scene) => Promise<void>;
};

type LibraryKind = WidgetType | 'layer-lapse' | 'tool-rack';
const kinds: Record<LibraryKind, { title: string; icon: LucideIcon }> = {
  text: { title: 'Text', icon: Type },
  image: { title: 'Image', icon: ImageIcon },
  shape: { title: 'Shape', icon: Square },
  progress: { title: 'Progress', icon: Minus },
  camera: { title: 'Camera', icon: Video },
  model: { title: '3D model', icon: Box },
  layers: { title: 'Layer status', icon: Layers2 },
  xray: { title: 'Layer X-ray', icon: ScanLine },
  toolchange: { title: 'Tool change', icon: Repeat2 },
  'layer-lapse': { title: 'Layer-lapse', icon: Film },
  'tool-rack': { title: 'Tool rack', icon: Columns4 },
};
const widgetTypes: LibraryKind[] = ['text', 'image', 'shape', 'progress', 'camera', 'model', 'layers', 'tool-rack', 'layer-lapse', 'xray'];
function widgetKind(widget: Widget): LibraryKind {
  if (widget.type === 'camera' && widget.cameraMode === 'layer-lapse') return 'layer-lapse';
  if (widget.type === 'toolchange' && widget.toolLayout === 'rack') return 'tool-rack';
  return widget.type;
}
const bindings = [
  ['Job name', '{{job.name}}'], ['Job title', '{{job.title}}'], ['Print progress', '{{job.progress}}'],
  ['Elapsed time', '{{job.elapsed}}'], ['Time remaining', '{{job.remaining}}'], ['Nozzle temperature', '{{printer.nozzle}}'],
  ['Bed temperature', '{{printer.bed}}'],
] as const;
const printerBindings = [
  ['Job state', '{{job.state}}'], ['Current layer', '{{job.current_layer}}'], ['Total layers', '{{job.total_layers}}'],
  ['Active tool', '{{printer.active_tool}}'], ['Target tool', '{{printer.target_tool}}'],
  ['Tool-change phase', '{{printer.tool_change_phase}}'], ['Tool changes', '{{printer.tool_changes}}'],
  ['Total tool changes', '{{printer.total_tool_changes}}'],
] as const;
const limit = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));
const angle = (degrees: number) => ((degrees + 180) % 360 + 360) % 360 - 180;
const corners = ['nw', 'ne', 'se', 'sw'] as const;
const imageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'];
const maxSceneBytes = 16 * 1024 * 1024;
type Corner = (typeof corners)[number];
type Gesture = {
  id: number; widget: Widget; before: Scene; x: number; y: number; scale: number;
  corner?: Corner;
};
type Notice = { message: string; live?: boolean };

function exceedsSceneLimit(scene: Scene) {
  const body = JSON.stringify({ revision: Number.MAX_SAFE_INTEGER, scene });
  return new Blob([body]).size > maxSceneBytes;
}

function IconButton({ icon: Icon, title, onClick, disabled, active }: {
  icon: LucideIcon; title: string; onClick: () => void; disabled?: boolean; active?: boolean;
}) {
  return <button type="button" className={`ed-icon-button${active ? ' on' : ''}`} title={title}
    aria-label={title} disabled={disabled} onClick={onClick}><Icon size={16} strokeWidth={1.8}/></button>;
}

function SceneFilesMenu({ busy, onImport, onExport }: {
  busy: 'import' | 'export' | null;
  onImport: () => void;
  onExport: () => void;
}) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);
  function choose(action: () => void) {
    setOpen(false);
    trigger.current?.focus();
    action();
  }
  return <div ref={container} className="ed-file-menu" onKeyDown={event => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }
  }}>
    <button type="button" className="ed-files-trigger" aria-label="Scene files" aria-expanded={open}
      aria-controls={open ? 'scene-files-actions' : undefined} ref={trigger} disabled={busy !== null}
      title="Scene files" onClick={() => setOpen(!open)}>
      <FolderOpen size={15}/><span>{busy === 'import' ? 'Importing…' : busy === 'export' ? 'Exporting…' : 'Files'}</span><ChevronDown size={12}/>
    </button>
    {open && <div className="ed-file-actions" id="scene-files-actions" role="group" aria-label="Scene file actions">
      <button type="button" onClick={() => choose(onImport)}><Upload size={15}/>Import scene…</button>
      <button type="button" onClick={() => choose(onExport)}><Download size={15}/>Export scene…</button>
    </div>}
  </div>;
}

function NumberField({ label, ariaLabel, value, set, min, max, disabled, suffix }: {
  label: string; value: number; set: (n: number) => void;
  min?: number; max?: number; disabled?: boolean; suffix?: string; ariaLabel?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return <label className="ed-input-shell"><span>{label}</span>
    <input className="ed-num" type="number" aria-label={ariaLabel ?? label} value={draft ?? Math.round(value)}
      min={min} max={max} disabled={disabled}
      onChange={event => setDraft(event.currentTarget.value)}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
      onBlur={event => {
        const number = event.currentTarget.valueAsNumber;
        if (Number.isFinite(number) && number !== value) {
          set(limit(Math.round(number), min ?? -Infinity, max ?? Infinity));
        }
        setDraft(null);
      }}/>
    {suffix && <span>{suffix}</span>}
  </label>;
}

function ColorField({ label, value, set, allowClear }: {
  label: string; value: string; set: (v: string) => void; allowClear?: boolean;
}) {
  const color = /^#[a-f\d]{6}$/i.test(value) ? value : '#000000';
  return <div className="ed-row"><span>{label}</span><div className="ed-color-choices">
    <label className="ed-color"><input type="color" value={color} aria-label={label}
      onChange={event => set(event.target.value)}/><span>{value === 'transparent' ? 'None' : value.toUpperCase()}</span></label>
    {allowClear && value !== 'transparent' && <button type="button" className="ed-clear-color"
      aria-label={`Clear ${label.toLowerCase()}`} title="Set to transparent" onClick={() => set('transparent')}><X size={12}/></button>}
  </div></div>;
}

function transformedDrag(widget: Widget, dx: number, dy: number, corner: Corner) {
  // Keep the opposite corner fixed, even when the widget is rotated.
  const radians = widget.rotation * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  const signX = corner.endsWith('e') ? 1 : -1;
  const signY = corner.startsWith('s') ? 1 : -1;
  const w = Math.max(16, Math.round(widget.w + signX * (dx * cos + dy * sin)));
  const h = Math.max(16, Math.round(widget.h + signY * (dy * cos - dx * sin)));
  const localX = signX * (w - widget.w) / 2, localY = signY * (h - widget.h) / 2;
  const x = Math.round(widget.x + (widget.w - w) / 2 + localX * cos - localY * sin);
  const y = Math.round(widget.y + (widget.h - h) / 2 + localX * sin + localY * cos);
  return { x, y, w, h };
}

function ModelProperties({ widget, patch }: { widget: Widget; patch: (changes: Partial<Widget>) => void }) {
  const ghostLayers = widget.ghostLayers !== false;
  const opacity = Math.round(futureOpacity(widget.futureLayerOpacity) * 100);
  const {model, status, message, modelMessage} = useModelTracking(ghostLayers);
  const xray = useFilamentXray(widget, model, status);
  return <section className="ed-properties"><h3 className="ed-section-title">3D model</h3>
    {modelMessage && <div className="ed-layer-status">{modelMessage}</div>}
    {model && <>
      <div className="ed-model-source"><Box size={14}/>{model.name}</div>
      <div className="ed-row"><span>Filaments</span><div className="ed-swatches">
        {xray.filaments.map(filament => <span key={filament.tool}
          title={`G-code ${filament.sourceTools.map(t => 'T' + t).join(', ')} → ${filament.label} · ${filament.color}`}>
          <i style={{ backgroundColor: filament.color }}/>{filament.label}</span>)}
      </div></div>
      {model.excludedPrimeTowerSegments > 0 && <label className="ed-row">Show purge tower
        <input className="ed-check" type="checkbox" checked={widget.showPurgeTower === true}
          onChange={event => patch({ showPurgeTower: event.target.checked })}/></label>}
      {model.objectCount != null && <div className="ed-row"><span>Objects shown</span>
        <span>{widget.hideDuplicates ? model.uniqueObjectCount ?? model.objectCount : model.objectCount} of {model.objectCount}</span></div>}
    </>}
    <label className="ed-row">Hide duplicate objects<input className="ed-check" type="checkbox" checked={widget.hideDuplicates === true}
      onChange={event => patch({ hideDuplicates: event.target.checked })}/></label>
    <label className="ed-row">Auto-rotate<input className="ed-check" type="checkbox" checked={widget.rotating}
      onChange={event => patch({ rotating: event.target.checked })}/></label>
    <div className="ed-layer-tracking">
      <label className="ed-row">3D X-ray<input className="ed-check" type="checkbox" disabled={!!xray.reason}
        checked={widget.filamentXray === true && !xray.reason}
        onChange={event => patch({filamentXray: event.target.checked})}/></label>
      {widget.filamentXray && !xray.reason && <NumberField label="Normal rotations between X-rays" min={1}
        max={Number.MAX_SAFE_INTEGER} value={normalRotations(widget.xrayNormalTurns)} set={xrayNormalTurns => patch({xrayNormalTurns})}/>}
      {!modelMessage && xray.message && <div className="ed-layer-status">{xray.message}</div>}
    </div>
    <div className="ed-layer-tracking">
      <label className="ed-row">Ghost unprinted layers<input className="ed-check" type="checkbox" checked={ghostLayers}
        onChange={event => patch({ ghostLayers: event.target.checked })}/></label>
      {ghostLayers && <>
        <label className="ed-row" htmlFor="future-layer-opacity">Unprinted opacity<output>{opacity}%</output></label>
        <input id="future-layer-opacity" className="ed-range" type="range" min="0" max="100" value={opacity}
          aria-label="Unprinted opacity" aria-valuetext={`${opacity}%`}
          onChange={event => patch({futureLayerOpacity: Number(event.target.value) / 100})}/>
        {!modelMessage && <div className="ed-layer-status">{message}</div>}
      </>}
    </div>
  </section>;
}

export function Editor({ initialScene, saveDraft, publish }: Props) {
  const [scene, setScene] = useState(initialScene);
  const sceneRef = useRef(scene);
  const [selectedId, setSelectedId] = useState<string | null>(
    () => initialScene.widgets.find(widget => widget.type === 'model')?.id ?? initialScene.widgets.at(-1)?.id ?? null,
  );
  const [mobileTab, setMobileTab] = useState<'layers' | 'inspector'>('layers');
  const [snap, setSnap] = useState(false);
  const [zoom, setZoom] = useState('fit');
  const [saveState, setSaveState] = useState<'saved' | 'pending' | 'saving' | 'error'>('saved');
  const [publishing, setPublishing] = useState(false);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [xrayPreview, setXrayPreview] = useState<{ id: string; index: number } | null>(null);
  const [fileAction, setFileAction] = useState<'import' | 'export' | null>(null);
  const fileBusy = useRef(false);
  const importWrite = useRef(false);
  const sceneGeneration = useRef(0);
  const app = useRef<HTMLDivElement>(null);
  const sceneFile = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const history = useRef<{ past: Scene[]; future: Scene[] }>({ past: [], future: [] });
  const gesture = useRef<Gesture | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saveSequence = useRef(0);
  const imageFile = useRef<HTMLInputElement>(null);
  const imageReads = useRef(new Set<FileReader>());
  const fileTarget = useRef<string | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState({ w: 1, h: 1 });
  const selected = scene.widgets.find(widget => widget.id === selectedId);
  const selectedIndex = scene.widgets.findIndex(widget => widget.id === selectedId);
  const scale = zoom === 'fit' ? Math.min(space.w / scene.width, space.h / scene.height) : Number(zoom);

  useEffect(() => {
    if (!stage.current) return;
    const observer = new ResizeObserver(([entry]) => {
      setSpace({ w: Math.max(1, entry.contentRect.width), h: Math.max(1, entry.contentRect.height) });
    });
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, []);

  const enqueue = useCallback((action: () => Promise<void>) => {
    const next = queue.current.then(action, action);
    queue.current = next.catch(() => undefined);
    return next;
  }, []);

  const flushDraft = useCallback((current: Scene) => {
    clearTimeout(timer.current);
    timer.current = undefined;
    const sequence = ++saveSequence.current;
    setSaveState('saving');
    return enqueue(() => saveDraft(current)).then(() => {
      if (sequence === saveSequence.current) setSaveState('saved');
    }).catch((error: unknown) => {
      if (sequence === saveSequence.current) {
        setSaveState('error');
        setNotice({ message: error instanceof Error ? error.message : 'Could not save this draft.' });
      }
      throw error;
    });
  }, [enqueue, saveDraft]);

  const schedule = useCallback((current: Scene) => {
    ++saveSequence.current;
    clearTimeout(timer.current);
    setSaveState('pending');
    timer.current = setTimeout(() => { void flushDraft(current).catch(() => undefined); }, 350);
  }, [flushDraft]);

  const display = useCallback((current: Scene) => {
    sceneGeneration.current++;
    sceneRef.current = current;
    setScene(current);
  }, []);

  const record = useCallback((previous: Scene) => {
    history.current.past = [...history.current.past.slice(-79), previous];
    history.current.future = [];
  }, []);

  const commit = useCallback((current: Scene) => {
    if (importWrite.current || current === sceneRef.current) return;
    record(sceneRef.current);
    display(current);
    schedule(current);
  }, [record, display, schedule]);

  const editWidget = useCallback((id: string, values: Partial<Widget>) => {
    const current = sceneRef.current;
    const index = current.widgets.findIndex(widget => widget.id === id);
    if (index < 0) return;
    const widgets = current.widgets.slice();
    widgets[index] = { ...widgets[index], ...values };
    commit({ ...current, widgets });
  }, [commit]);

  function patch(values: Partial<Widget>) {
    if (selected) editWidget(selected.id, values);
  }

  function applyEtchedLayout() {
    const current = sceneRef.current;
    const camera = layoutCamera(current);
    const image = camera && stage.current?.querySelector<HTMLImageElement>(
      `[data-widget-id="${CSS.escape(camera.id)}"] .camera-stream`);
    commit(etchedLayout(current, image ? {width: image.naturalWidth, height: image.naturalHeight} : undefined));
  }

  const undo = useCallback((forward = false) => {
    if (importWrite.current) return;
    const { past, future } = history.current;
    const previous = (forward ? future : past).pop();
    if (!previous) return;
    (forward ? past : future).push(sceneRef.current);
    display(previous);
    schedule(previous);
  }, [display, schedule]);

  function select(id: string) {
    setSelectedId(id);
    setMobileTab('inspector');
  }

  function addWidget(type: LibraryKind) {
    const current = sceneRef.current;
    let widget: Widget;
    if (type === 'layer-lapse') widget = {...makeWidget('camera'), name: 'Layer-lapse', cameraMode: 'layer-lapse', replaySpan: 'whole'};
    else if (type === 'tool-rack') {
      const tool = makeWidget('toolchange');
      widget = {...tool, ...toolLayoutSize(tool, 'rack'), name: 'Tool rack'};
    }
    else widget = makeWidget(type);
    commit({ ...current, widgets: [...current.widgets, widget] });
    select(widget.id);
    if (type === 'image') {
      fileTarget.current = widget.id;
      imageFile.current?.click();
    }
  }

  function moveLayer(direction: number) {
    const widgets = scene.widgets.slice();
    const next = selectedIndex + direction;
    if (selectedIndex < 0 || next < 0 || next >= widgets.length || selected?.locked) return;
    [widgets[selectedIndex], widgets[next]] = [widgets[next], widgets[selectedIndex]];
    commit({ ...scene, widgets });
  }

  const duplicate = useCallback(() => {
    const current = sceneRef.current;
    const index = current.widgets.findIndex(widget => widget.id === selectedId);
    if (index < 0) return;
    const original = current.widgets[index];
    const copy = { ...original, id: makeWidget(original.type).id, name: original.name + ' copy',
      x: original.x + 24, y: original.y + 24, locked: false };
    const widgets = current.widgets.slice();
    widgets.splice(index + 1, 0, copy);
    if (copy.type === 'image' && exceedsSceneLimit({ ...current, widgets })) {
      setNotice({ message: 'Duplicating this image would exceed the 16 MiB scene limit.' });
      return;
    }
    commit({ ...current, widgets });
    setSelectedId(copy.id);
  }, [commit, selectedId]);

  const remove = useCallback(() => {
    const current = sceneRef.current;
    const index = current.widgets.findIndex(widget => widget.id === selectedId);
    if (index < 0 || current.widgets[index].locked) return;
    const widgets = current.widgets.filter(widget => widget.id !== selectedId);
    commit({ ...current, widgets });
    setSelectedId(widgets[Math.min(index, widgets.length - 1)]?.id ?? null);
  }, [commit, selectedId]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const element = event.target as HTMLElement | null;
      if (importWrite.current || document.querySelector('dialog[open]') || element?.closest('input,textarea,select,[contenteditable=true]') || gesture.current) return;
      const key = event.key.toLowerCase();
      if (event.ctrlKey || event.metaKey) {
        if (key === 'z' || key === 'y') { event.preventDefault(); undo(key === 'y' || event.shiftKey); }
        if (key === 'd') { event.preventDefault(); duplicate(); }
        return;
      }
      if (key === 'delete' || key === 'backspace') { event.preventDefault(); remove(); }
      if (key === 'escape') setSelectedId(null);
      const widget = sceneRef.current.widgets.find(item => item.id === selectedId);
      if (!widget || widget.locked) return;
      const delta = event.shiftKey ? 10 : 1;
      const directions: Record<string, [number, number]> = {
        arrowleft: [-delta, 0], arrowright: [delta, 0], arrowup: [0, -delta], arrowdown: [0, delta],
      };
      if (directions[key]) {
        event.preventDefault();
        const [dx, dy] = directions[key];
        editWidget(widget.id, { x: widget.x + dx, y: widget.y + dy });
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [undo, duplicate, remove, editWidget, selectedId]);

  useEffect(() => {
    if (saveState === 'saved') return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [saveState]);
  useEffect(() => () => clearTimeout(timer.current), []);

  function startGesture(event: ReactPointerEvent<Element>, widget: Widget, corner?: Corner) {
    if (event.button !== 0 || gesture.current || importWrite.current) return;
    event.stopPropagation();
    event.preventDefault();
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    widget = sceneRef.current.widgets.find(item => item.id === widget.id) ?? widget;
    select(widget.id);
    if (widget.locked) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { id: event.pointerId, widget, before: sceneRef.current,
      x: event.clientX, y: event.clientY, scale, corner };
  }

  function moveGesture(event: ReactPointerEvent) {
    const drag = gesture.current;
    if (!drag || drag.id !== event.pointerId) return;
    const dx = (event.clientX - drag.x) / drag.scale, dy = (event.clientY - drag.y) / drag.scale;
    if (Math.abs(dx) + Math.abs(dy) < 2 && sceneRef.current === drag.before) return;
    const round = (value: number) => snap ? Math.round(value / 10) * 10 : Math.round(value);
    const values = drag.corner ? transformedDrag(drag.widget, dx, dy, drag.corner)
      : { x: round(drag.widget.x + dx), y: round(drag.widget.y + dy) };
    const widgets = drag.before.widgets.map(widget => widget.id === drag.widget.id ? { ...widget, ...values } : widget);
    display({ ...drag.before, widgets });
  }

  function finishGesture(event: ReactPointerEvent, cancel = false) {
    const drag = gesture.current;
    if (!drag || drag.id !== event.pointerId) return;
    gesture.current = null;
    if (cancel) display(drag.before);
    else if (sceneRef.current !== drag.before) { record(drag.before); schedule(sceneRef.current); }
  }

  async function openPreview() {
    if (importWrite.current) return;
    const target = window.open('', '_blank');
    if (!target) { setNotice({ message: 'Allow a new tab to open the preview.' }); return; }
    target.opener = null;
    try {
      await flushDraft(sceneRef.current);
      target.location.replace('/preview');
    } catch { target.close(); setNotice({ message: 'Could not save the draft for preview.' }); }
  }

  async function publishScene() {
    if (publishing || importWrite.current) return;
    const current = sceneRef.current;
    clearTimeout(timer.current);
    timer.current = undefined;
    const sequence = ++saveSequence.current;
    setPublishing(true);
    setSaveState('saving');
    try {
      await enqueue(() => publish(current));
      if (sequence === saveSequence.current) setSaveState('saved');
      setNotice({ message: 'Scene published.', live: true });
    } catch (error) {
      if (sequence === saveSequence.current) setSaveState('error');
      setNotice({ message: error instanceof Error ? error.message : 'Publish failed. Your changes are still in the editor.' });
    } finally { setPublishing(false); }
  }

  async function exportFile() {
    if (fileBusy.current) return;
    fileBusy.current = true;
    setFileAction('export');
    const snapshot = sceneRef.current;
    try {
      const { downloadSceneFile } = await import('./sceneFileActions');
      await downloadSceneFile(snapshot);
    } catch (error) {
      setNotice({message: error instanceof Error ? error.message : 'Could not export this scene.'});
    } finally {
      fileBusy.current = false;
      setFileAction(null);
    }
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || fileBusy.current) return;
    const generation = sceneGeneration.current;
    fileBusy.current = true;
    setFileAction('import');
    try {
      const { readSceneFile } = await import('./sceneFileActions');
      const imported = await readSceneFile(file);
      // Numeric fields commit on blur. Include a field typed during validation
      // in the same change check as dragging, undo, or any other edit.
      if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
      if (sceneGeneration.current !== generation || gesture.current || imageReads.current.size || document.querySelector('dialog[open]')) {
        throw new Error('The scene was being edited during import. Finish the edit and import the file again.');
      }
      const previous = sceneRef.current;
      const pendingSave = timer.current !== undefined;
      clearTimeout(timer.current);
      timer.current = undefined;
      // Hold input only for the revision-checked write. An older debounced
      // autosave must be ahead of this write, never queued after it.
      importWrite.current = true;
      if (app.current) app.current.inert = true;
      ++saveSequence.current;
      setSaveState('saving');
      await enqueue(async () => {
        if (pendingSave) await saveDraft(previous);
        await saveDraft(imported);
      });
      record(previous);
      display(imported);
      setSelectedId(id => imported.widgets.some(widget => widget.id === id) ? id : null);
      setSaveState('saved');
      setNotice({message: `Imported “${imported.name}” into the draft.`});
    } catch (error) {
      if (importWrite.current) setSaveState('error');
      setNotice({message: error instanceof Error ? error.message : 'Could not import this scene.'});
    } finally {
      if (app.current) app.current.inert = false;
      importWrite.current = false;
      fileBusy.current = false;
      setFileAction(null);
    }
  }

  function loadImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const id = fileTarget.current;
    event.target.value = '';
    if (!file || !id) return;
    if (!imageTypes.includes(file.type)) {
      setNotice({ message: 'Choose a PNG, JPEG, WebP, GIF, or SVG image.' }); return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setNotice({ message: 'Choose an image smaller than 8 MiB.' }); return;
    }
    const reader = new FileReader();
    imageReads.current.add(reader);
    reader.onloadend = () => imageReads.current.delete(reader);
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      const current = sceneRef.current;
      const source = reader.result;
      const widgets = current.widgets.map(widget => widget.id === id ? { ...widget, src: source } : widget);
      if (exceedsSceneLimit({ ...current, widgets })) {
        setNotice({ message: 'This image would exceed the 16 MiB scene limit. Choose a smaller file.' }); return;
      }
      editWidget(id, { src: source });
    };
    reader.onerror = () => setNotice({ message: 'Could not read this image.' });
    reader.readAsDataURL(file);
  }

  const SelectedIcon = selected ? kinds[widgetKind(selected)].icon : Square;
  const historyButtons = <><IconButton icon={Undo2} title="Undo (Ctrl+Z)"
    onClick={() => undo()} disabled={!history.current.past.length}/>
    <IconButton icon={Redo2} title="Redo (Ctrl+Shift+Z)" onClick={() => undo(true)} disabled={!history.current.future.length}/></>;
  const saveLabel = { saved: 'Draft saved', pending: 'Unsaved changes', saving: 'Saving…', error: 'Save failed' }[saveState];

  return <div className="ed-app" ref={app}>
    <header className="ed-header">
      <div className="ed-brand"><span className="ed-brand-mark"><Layers3 size={22} strokeWidth={2.3}/></span>Print Streamer</div>
      <div className="ed-header-spacer"/>
      <div className="ed-save" role="status" data-error={saveState === 'error'}>
        {saveState === 'saved' && <CircleCheck size={15}/>} {saveLabel}
        {saveState === 'error' && <button type="button" className="ed-link-button" onClick={() => void flushDraft(scene).catch(() => undefined)}>Retry</button>}
      </div>
      <div className="ed-header-actions">
        <div className="ed-history">{historyButtons}</div><span className="ed-divider"/>
        <button type="button" className="ed-action ed-connect-trigger" aria-label="Connections" title="Connections"
          aria-haspopup="dialog" onClick={() => setConnectionsOpen(true)}><Plug size={15}/><span>Connections</span></button>
        <button type="button" className="ed-action" onClick={openPreview}><Eye size={15}/>Preview</button>
        <button type="button" className="ed-action primary" disabled={publishing} onClick={publishScene}><Radio size={16}/>{publishing ? 'Publishing…' : 'Publish'}</button>
      </div>
    </header>
    <main className="ed-workspace">
      <aside className="ed-panel ed-layers" data-mobile={mobileTab === 'layers'} aria-label="Scene layers">
        <div className="ed-panel-header"><Layers3 size={16}/><h2>Layers</h2><span className="ed-count">{scene.widgets.length}</span></div>
        <div className="ed-layer-list">{[...scene.widgets].reverse().map(widget => {
          const Icon = kinds[widgetKind(widget)].icon;
          return <div key={widget.id} className={`ed-layer ${widget.id === selectedId ? 'selected' : ''} ${widget.visible ? '' : 'muted'}`}>
            <button type="button" className="ed-layer-select" aria-pressed={widget.id === selectedId}
              onClick={() => select(widget.id)} title={widget.name}><Icon size={16}/><span className="ed-layer-name">{widget.name}</span></button>
            <button type="button" className={`ed-mini ${widget.locked ? '' : 'quiet'}`} title={widget.locked ? 'Unlock layer' : 'Lock layer'}
              aria-label={`${widget.locked ? 'Unlock' : 'Lock'} ${widget.name}`} onClick={() => editWidget(widget.id, { locked: !widget.locked })}>
              {widget.locked ? <LockKeyhole size={12}/> : <UnlockKeyhole size={12}/>}</button>
            <button type="button" className={`ed-mini ${widget.visible ? 'quiet' : ''}`} title={widget.visible ? 'Hide layer' : 'Show layer'}
              aria-label={`${widget.visible ? 'Hide' : 'Show'} ${widget.name}`} onClick={() => editWidget(widget.id, { visible: !widget.visible })}>
              {widget.visible ? <Eye size={13}/> : <EyeOff size={13}/>}</button>
          </div>;
        })}{!scene.widgets.length && <p className="ed-empty-list">Add a widget to start your scene.</p>}</div>
        <div className="ed-layer-tools">
          <IconButton icon={ArrowUp} title="Move layer forward" onClick={() => moveLayer(1)} disabled={!selected || selected.locked || selectedIndex === scene.widgets.length - 1}/>
          <IconButton icon={ArrowDown} title="Move layer backward" onClick={() => moveLayer(-1)} disabled={!selected || selected.locked || selectedIndex === 0}/>
          <span className="ed-spacer"/><IconButton icon={Copy} title="Duplicate layer (Ctrl+D)" onClick={duplicate} disabled={!selected}/>
          <IconButton icon={Trash2} title="Delete layer" onClick={remove} disabled={!selected || selected.locked}/>
        </div>
        <section className="ed-library"><h3 className="ed-section-title">Add widget</h3>
          <div className="ed-library-grid">{widgetTypes.map(type => {
            const { title, icon: Icon } = kinds[type];
            return <button type="button" className="ed-widget-add" key={type} onClick={() => addWidget(type)} title={`Add ${title.toLowerCase()} widget`}>
              <Icon size={16} strokeWidth={1.7}/>{title}</button>;
          })}</div>
        </section>
      </aside>
      <section className="ed-center" aria-label="Scene canvas">
        <div className="ed-scene-heading"><div className="ed-scene-identity"><div className="ed-scene-heading-label">Scene editor</div>
          <input className="ed-scene-title" aria-label="Scene name" value={scene.name} maxLength={100}
            onChange={event => commit({ ...scene, name: event.target.value })} onBlur={() => {
              if (!sceneRef.current.name.trim()) commit({ ...sceneRef.current, name: 'Untitled scene' });
            }}/></div>
          <SceneFilesMenu busy={fileAction} onImport={() => sceneFile.current?.click()} onExport={exportFile}/>
          <button type="button" className="ed-canvas-size" title="Scene settings" aria-label="Scene settings"
            onClick={() => { setSelectedId(null); setMobileTab('inspector'); }}>
            <Monitor size={13}/>{scene.width} × {scene.height}</button>
        </div>
        <div className="ed-stage-area"><div className="ed-stage-scroll" ref={stage}><div className="ed-stage-centering">
          <div className="ed-stage-bounds" style={{ width: scene.width * scale, height: scene.height * scale }}
            onPointerDown={() => setSelectedId(null)} onPointerMove={moveGesture} onPointerUp={event => finishGesture(event)}
            onPointerCancel={event => finishGesture(event, true)}>
            <SceneView scene={scene} scale={scale} onWidgetPointerDown={startGesture}
              xrayPreview={xrayPreview?.id === selectedId ? xrayPreview : null}>
              {selected?.visible && <div className={`ed-selection${selected.locked ? ' locked' : ''}`}
                style={{ left: selected.x, top: selected.y, width: selected.w, height: selected.h,
                  outlineWidth: 1 / scale, transform: `rotate(${selected.rotation}deg)` }}>
                {!selected.locked && corners.map(corner => <button key={corner} type="button" aria-label={`Resize ${selected.name} ${corner}`}
                  className={`ed-handle ${corner}`} style={{ width: 7 / scale, height: 7 / scale, borderWidth: 1 / scale }}
                  onPointerDown={event => startGesture(event, selected, corner)}/>)}
              </div>}
            </SceneView>
          </div>
        </div></div></div>
        <div className="ed-stage-footer"><div className="ed-stage-tools">
          <MousePointer2 size={15} aria-hidden="true"/><span className="ed-divider"/>
          <button type="button" aria-pressed={snap} className={`ed-tool-with-label${snap ? ' on' : ''}`}
            onClick={() => setSnap(!snap)} title="Snap movement to 10-pixel increments"><Grid2X2 size={14}/>Snap</button>
          <div className="ed-history-mobile">{historyButtons}</div>
        </div><div className="ed-zoom"><span className="ed-zoom-readout">{Math.round(scale * 100)}%</span>
          <select aria-label="Canvas zoom" value={zoom} onChange={event => setZoom(event.target.value)}>
            <option value="fit">Fit</option><option value=".25">25%</option><option value=".5">50%</option>
            <option value=".75">75%</option><option value="1">100%</option>
          </select></div></div>
      </section>
      <div className="ed-mobile-tabs" aria-label="Editor panels">
        <button type="button" className={mobileTab === 'layers' ? 'active' : ''} onClick={() => setMobileTab('layers')}>Layers</button>
        <button type="button" className={mobileTab === 'inspector' ? 'active' : ''} onClick={() => setMobileTab('inspector')}>Inspector</button>
      </div>
      <aside className="ed-panel ed-inspector" data-mobile={mobileTab === 'inspector'} aria-label="Inspector">
        <div className="ed-inspector-head"><SlidersHorizontal size={16}/><h2>Inspector</h2></div>
        {selected && <fieldset className="ed-inspector-content" key={selected.id} disabled={selected.locked}>
          <section className="ed-properties ed-selected-name"><div className="ed-selected-icon"><SelectedIcon size={18}/></div>
            <div style={{ minWidth: 0 }}><input className="ed-name-input" aria-label="Layer name" value={selected.name}
              onChange={event => patch({ name: event.target.value })} onBlur={() => {
                if (!selected.name.trim()) patch({ name: kinds[selected.type].title });
              }}/><div className="ed-type-hint">{kinds[widgetKind(selected)].title} widget</div></div>
          </section>
          {selected.type === 'model' && <ModelProperties widget={selected} patch={patch} />}
          {selected.type === 'xray' && <XrayInspector widget={selected} patch={patch}
            inspect={xrayPreview?.id === selected.id ? xrayPreview.index : undefined}
            setInspect={index => setXrayPreview(index === undefined ? null : { id: selected.id, index })}/>}
          {selected.type === 'camera' && <>
            <section className="ed-properties">
              <label className="ed-row ed-property-choice">Camera mode<select value={selected.cameraMode ?? 'live'}
                onChange={event => patch({cameraMode: event.target.value === 'layer-lapse' ? 'layer-lapse' : 'live'})}>
                <option value="live">Live camera</option><option value="layer-lapse">Layer-lapse</option>
              </select></label>
              <label className="ed-row">Show live camera label<input type="checkbox" className="ed-check"
                checked={selected.showCameraLabel !== false} onChange={event => patch({showCameraLabel: event.target.checked})}/></label>
              {selected.cameraMode === 'layer-lapse' && <>
                <label className="ed-row ed-property-choice">Replay span<select
                  value={selected.replaySpan ?? 'whole'} onChange={event => patch({replaySpan: event.target.value === 'recent' ? 'recent' : 'whole'})}>
                  <option value="whole">Whole-print recap</option><option value="recent">Latest 20 layers</option>
                </select></label>
                <div className="ed-replay-timing">
                  <NumberField label="Live between replays" min={1} max={maxTimerSeconds} suffix="s"
                    value={replayTiming(selected).liveSeconds} set={liveSeconds => patch({liveSeconds})}/>
                  <NumberField label="Replay duration" min={1} max={maxTimerSeconds} suffix="s"
                    value={replayTiming(selected).replaySeconds} set={replaySeconds => patch({replaySeconds})}/>
                </div>
                <LayerLapseStatus/>
              </>}
            </section>
            <CameraCropControl crop={selected.crop} disabled={selected.locked} onChange={crop => patch({crop})} />
          </>}
          {(selected.type === 'text' || selected.type === 'progress') && <section className="ed-properties">
            <label className="ed-row ed-property-choice">Data source<select value={selected.telemetrySource ?? 'demo'}
              onChange={event => {
                const telemetrySource = event.target.value as Widget['telemetrySource'];
                const text = selected.type === 'progress' && selected.text === 'DEMO PRINT PROGRESS' && telemetrySource === 'moonraker'
                  ? 'PRINT PROGRESS' : selected.text;
                patch({telemetrySource, text});
              }}>
              <option value="demo">Demo</option><option value="moonraker">Moonraker</option>
            </select></label>
          </section>}
          <section className="ed-properties"><h3 className="ed-section-title">Transform</h3>
            <div className="ed-field-grid">
              {([['X', 'x'], ['Y', 'y'], ['W', 'w'], ['H', 'h']] as const).map(([label, key]) =>
                <NumberField key={key} label={label} value={selected[key]} min={key === 'w' || key === 'h' ? 16 : undefined}
                  disabled={selected.locked} set={value => patch({ [key]: value })}/>)}
            </div><div className="ed-row"><span>Rotation</span><NumberField label="°" ariaLabel="Rotation in degrees" value={selected.rotation}
              disabled={selected.locked} set={value => patch({ rotation: angle(value) })}/></div>
          </section>
          <section className="ed-properties"><h3 className="ed-section-title">Appearance</h3>
            <div className="ed-row"><span>Opacity</span><div className="ed-opacity"><input className="ed-range"
              type="range" style={{ maxWidth: 68 }} min={0} max={100} aria-label="Opacity" value={Math.round(selected.opacity * 100)}
              onChange={event => patch({ opacity: Number(event.target.value) / 100 })}/><output>{Math.round(selected.opacity * 100)}%</output></div></div>
            <ColorField label="Fill" allowClear value={selected.background} set={background => patch({ background })}/>
            <ColorField label="Border" value={selected.borderColor} set={borderColor => patch({ borderColor })}/>
            <div className="ed-field-grid"><NumberField label="Width" ariaLabel="Border width" value={selected.borderWidth} min={0} max={100} set={borderWidth => patch({ borderWidth })}/>
              <NumberField label="Radius" ariaLabel="Corner radius" value={selected.radius} min={0} max={2000} set={radius => patch({ radius })}/></div>
          </section>
          {selected.type === 'text' && <section className="ed-properties"><h3 className="ed-section-title">Text</h3>
            <textarea className="ed-textarea" aria-label="Text content" value={selected.text}
              onChange={event => patch({ text: event.target.value })}/>
            <select className="ed-select" aria-label="Insert data field" value="" onChange={event => {
              if (event.target.value) patch({ text: selected.text + event.target.value });
            }}><option value="">Insert data field…</option>{[...bindings, ...(selected.telemetrySource === 'moonraker' ? printerBindings : [])].map(([name, token]) => <option key={token} value={token}>{name}</option>)}</select>
            <label className="ed-row ed-property-choice">Typeface<select value={selected.font ?? 'sans'}
              onChange={event => patch({ font: event.target.value as Widget['font'] })}>
              <option value="sans">Inter</option><option value="display">Barlow Condensed</option><option value="mono">IBM Plex Mono</option>
            </select></label>
            <label className="ed-row ed-property-choice">Align<select value={selected.align ?? 'left'}
              onChange={event => patch({ align: event.target.value as Widget['align'] })}>
              <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
            </select></label>
            <div className="ed-row" style={{ marginTop: 10 }}><span>Font size</span><NumberField label="px" ariaLabel="Font size in pixels" min={6} max={600}
              value={selected.fontSize} set={fontSize => patch({ fontSize })}/></div>
            <ColorField label="Text color" value={selected.color} set={color => patch({ color })}/>
          </section>}
          {selected.type === 'image' && <section className="ed-properties"><h3 className="ed-section-title">Image</h3>
            <button type="button" className="ed-upload" onClick={() => {
              fileTarget.current = selected.id; imageFile.current?.click();
            }}><Upload size={14}/>{selected.src ? 'Replace image' : 'Choose image'}</button></section>}
          {selected.type === 'progress' && <section className="ed-properties"><h3 className="ed-section-title">Progress bar</h3>
            <label className="ed-label-block">Label<input className="ed-string" value={selected.text} onChange={event => patch({text:event.target.value})} /></label>
            <ColorField label="Bar color" value={selected.color} set={color => patch({ color })}/>
          </section>}
          {(selected.type === 'layers' || selected.type === 'toolchange') && <section className="ed-properties">
            <h3 className="ed-section-title">Moonraker</h3>
            {selected.type === 'toolchange' && <label className="ed-row ed-property-choice">Layout<select
              value={selected.toolLayout ?? 'compact'} onChange={event => patch(toolLayoutSize(selected, event.target.value === 'rack' ? 'rack' : 'compact'))}>
              <option value="rack">Tool rack</option><option value="compact">Compact</option>
            </select></label>}
            <ColorField label="Text color" value={selected.color} set={color => patch({color})} />
            <div className="ed-row"><span>Font size</span><NumberField label="px" ariaLabel="Font size in pixels" min={6} max={600}
              value={selected.fontSize} set={fontSize => patch({fontSize})} /></div>
          </section>}
        </fieldset>}
        {!selected && <div className="ed-empty-inspector">Select a widget on the canvas or in Layers to edit its properties.</div>}
        {!selected && <section className="ed-properties"><h3 className="ed-section-title">Scene</h3>
          <label className="ed-row ed-property-choice">Theme<select aria-label="Theme" value={scene.theme ?? ''}
            onChange={event => commit({...scene, theme: event.target.value === 'etched-hinge' ? 'etched-hinge' : undefined})}>
            <option value="">Default</option><option value="etched-hinge">Etched Hinge</option>
          </select></label>
          {scene.theme === 'etched-hinge' && <>
            <label className="ed-row ed-property-choice">Printer header<select aria-label="Printer header" value={printerHeader(scene)?.id ?? ''}
              onChange={event => commit({...scene, themeHeaderId: event.target.value})}>
              <option value="">None</option>
              {scene.widgets.filter(w => w.type === 'text').map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select></label>
            <div className="ed-row"><button type="button" className="ed-link-button" onClick={applyEtchedLayout}>
              Apply camera-left layout</button></div>
          </>}
          <div className="ed-field-grid">
            <NumberField label="W" ariaLabel="Canvas width" value={scene.width} min={64} max={8192} set={width => commit({ ...scene, width })}/>
            <NumberField label="H" ariaLabel="Canvas height" value={scene.height} min={64} max={8192} set={height => commit({ ...scene, height })}/>
          </div>
          <ColorField label="Background" allowClear value={scene.background} set={background => commit({ ...scene, background })}/>
          {scene.theme !== 'etched-hinge' && <label className="ed-row">Studio texture<input className="ed-check" type="checkbox" checked={scene.surface === 'studio'}
            onChange={event => commit({ ...scene, surface: event.target.checked ? 'studio' : 'solid' })}/></label>}</section>}
      </aside>
    </main>
    <footer className="ed-status"><PrinterConnection hasDemo={scene.widgets.some(widget => widget.visible && widget.telemetrySource !== 'moonraker' &&
      (widget.type === 'progress' || (widget.type === 'text' && widget.text.includes('{{'))))} /><span className="ed-spacer"/>
      <a href="/live" target="_blank" rel="noreferrer">Open live view <ExternalLink size={11} style={{ verticalAlign: '-1px' }}/></a></footer>
    {connectionsOpen && <ConnectionSettings close={() => setConnectionsOpen(false)} saved={() => {
      setConnectionsOpen(false);
      setNotice({ message: 'Connection settings saved.' });
    }}/>}
    {notice && <aside className="ed-notice" role="status">{notice.live && <Check size={15}/>}<span>{notice.message}</span>
      {notice.live && <a href="/live" target="_blank" rel="noreferrer">Open live view</a>}
      <IconButton title="Dismiss notification" icon={X} onClick={() => setNotice(null)}/></aside>}
    <input type="file" ref={imageFile} accept={imageTypes.join(',')} hidden onChange={loadImage}/>
    <input type="file" ref={sceneFile} aria-label="Scene package file" accept=".zip,application/zip" hidden onChange={importFile}/>
  </div>;
}
