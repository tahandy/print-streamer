import { lazy, memo, Suspense } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import type { Scene, Widget } from './scene';
import { bindFields, useDemo } from './demo';
import { CameraFeed } from './CameraFeed';
import { LayerLapseFeed } from './LayerLapseFeed';
import { ToolRack } from './ToolRack';
import { LayerXray } from './LayerXray';
import { PrinterWidget } from './PrinterWidgets';
import { printerFields, usePrinter } from './printer';
import { useModelTracking } from './modelTracking';
import { futureOpacity } from './layerProgress.mjs';
import { useFilamentXray } from './useFilamentXray';
import { normalRotations } from './filamentCycle.mjs';
import { EtchedHeader } from './EtchedHeader';
import { printerHeader } from './etchedLayout';
import './etched.css';

const Dragon = lazy(() => import('./Dragon').then(module => ({default: module.Dragon})));

function BoundValue({widget, text, progress, remaining}: {
  widget: Widget; text: string; progress: number | null; remaining?: string | null;
}) {
  if (widget.type === 'text') return <div className={`scene-text font-${widget.font ?? 'sans'}`} style={{textAlign:widget.align}}>{text}</div>;
  return <div className="scene-progress">
    <div className="scene-progress-label"><span>{text}</span><strong>
      {progress == null ? '—' : `${Math.round(progress)}%`}
      {remaining && <small className="scene-progress-remaining" title="Estimated time remaining">{remaining} left</small>}
    </strong></div>
    <div className="scene-progress-track"><div style={{width:`${progress ?? 0}%`, backgroundColor:widget.color}} /></div>
  </div>;
}

function DemoValue({widget}: {widget: Widget}) {
  const {progress, bind} = useDemo();
  return <BoundValue widget={widget} progress={progress} text={bind(widget.text)} remaining={bind('{{job.remaining}}')} />;
}

function PrinterValue({widget}: {widget: Widget}) {
  const {status, connected} = usePrinter();
  const fields = printerFields(status);
  return <BoundValue widget={widget} progress={connected ? status?.job.progress ?? null : null}
    text={bindFields(widget.text, fields)} remaining={fields['job.remaining']} />;
}

function ModelWidget({widget}: {widget: Widget}) {
  const {model, status, completedZMm, baseUrl, modelMessage} = useModelTracking(widget.ghostLayers !== false);
  const xray = useFilamentXray(widget, model, status);
  if (!baseUrl || modelMessage) return <div role="status" className="print-model-status">{modelMessage}</div>;
  const poster = `${baseUrl}/dragon${widget.hideDuplicates ? '-unique' : ''}${widget.showPurgeTower ? '-with-tower' : ''}.png`;
  return <Suspense fallback={completedZMm === null && !xray.colors.size
    ? <img className="scene-image" src={poster} alt="Loading print model" />
    : null}>
    <Dragon key={baseUrl} baseUrl={baseUrl} rotating={widget.rotating} hideDuplicates={widget.hideDuplicates} showPurgeTower={widget.showPurgeTower}
      completedZMm={completedZMm} futureOpacity={futureOpacity(widget.futureLayerOpacity)}
      trackingSourceSha256={model?.sourceSha256} filaments={xray.filaments} spoolColors={xray.colors} interior={xray.scene}
      normalTurns={normalRotations(widget.xrayNormalTurns)}/>
  </Suspense>;
}

const WidgetContents = memo(function WidgetContents({ widget, inspect }: { widget: Widget; inspect?: number }) {
  switch (widget.type) {
    case 'text':
    case 'progress': return widget.telemetrySource === 'moonraker' ? <PrinterValue widget={widget} /> : <DemoValue widget={widget}/>;
    case 'layers': return <PrinterWidget widget={widget} />;
    case 'toolchange': return widget.toolLayout === 'rack' ? <ToolRack widget={widget}/> : <PrinterWidget widget={widget}/>;
    case 'shape': return null;
    case 'image': return widget.src ? <img className="scene-image" src={widget.src} alt="" draggable={false} /> : null;
    case 'camera': return widget.cameraMode === 'layer-lapse'
      ? <LayerLapseFeed crop={widget.crop} replaySpan={widget.replaySpan} liveSeconds={widget.liveSeconds}
          replaySeconds={widget.replaySeconds} showCameraLabel={widget.showCameraLabel}/>
      : <CameraFeed crop={widget.crop} showCameraLabel={widget.showCameraLabel}/>;
    case 'model': return <ModelWidget widget={widget} />;
    case 'xray': return <LayerXray widget={widget} inspect={inspect}/>;
  }
});

interface SceneViewProps {
  scene: Scene;
  scale?: number;
  children?: ReactNode;
  xrayPreview?: { id: string; index: number } | null;
  onWidgetPointerDown?: (event: PointerEvent<HTMLDivElement>, widget: Widget) => void;
}

export function SceneView({scene, scale=1, children, onWidgetPointerDown, xrayPreview}: SceneViewProps) {
  const etched = scene.theme === 'etched-hinge';
  const header = etched ? printerHeader(scene) : undefined;
  return <div data-theme={scene.theme} className={`scene-view ${!etched && scene.surface === 'studio' && scene.background !== 'transparent' ? 'scene-studio' : ''}`}
    style={{width:scene.width, height:scene.height, backgroundColor:scene.background, transform:`scale(${scale})`}}>
    {scene.widgets.filter(widget => widget.visible).map(widget => {
      const framed = etched && !['text', 'image', 'shape'].includes(widget.type);
      const isHeader = widget === header;
      const style: CSSProperties = {
        left:widget.x, top:widget.y, width:widget.w, height:widget.h,
        transform:`rotate(${widget.rotation}deg)`, opacity:widget.opacity,
        backgroundColor:widget.background, borderColor:widget.borderColor, borderWidth:widget.borderWidth,
        borderRadius:widget.radius, color:widget.color, fontSize:widget.fontSize,
      };
      const contents = <WidgetContents widget={widget} inspect={xrayPreview?.id === widget.id ? xrayPreview.index : undefined} />;
      return <div key={widget.id} className={`scene-widget widget-${widget.type}`} style={style}
        data-etched-frame={framed || undefined}
        data-widget-id={widget.id} aria-label={widget.name} onPointerDown={onWidgetPointerDown && (event => onWidgetPointerDown(event, widget))}>
        {isHeader ? <EtchedHeader widget={widget}>{contents}</EtchedHeader> : contents}
      </div>;
    })}
    {children}
  </div>;
}
