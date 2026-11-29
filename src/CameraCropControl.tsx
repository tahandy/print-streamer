import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { Crop, RotateCcw, VideoOff, X } from 'lucide-react';
import { useCameraBox, useCameraStream } from './CameraFeed';
import {
  containedSize, cropFromPoints, editCropValue, fullFrame, moveCrop, normalizeCrop, resizeCrop,
} from './cameraCrop';
import type { CameraCrop, CropCorner, CropPoint } from './cameraCrop';
import './camera-crop.css';

type Props = {
  crop?: CameraCrop;
  onChange: (crop: CameraCrop | undefined) => void;
  disabled?: boolean;
};
const corners: CropCorner[] = ['nw', 'ne', 'sw', 'se'];
const fieldNames = { x: 'Left', y: 'Top', width: 'Width', height: 'Height' } as const;
const fields = Object.keys(fieldNames) as (keyof CameraCrop)[];
const percent = (fraction: number) => Number((fraction * 100).toFixed(2));

function sameCrop(a?: CameraCrop, b?: CameraCrop) {
  return a && b ? fields.every(field => Math.abs(a[field] - b[field]) < 0.000001) : a === b;
}

function PercentInput({ field, value, onChange }: {
  field: keyof CameraCrop; value: number; onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return <label className="crop-number"><span>{fieldNames[field]}</span><span className="crop-number-box">
    <input aria-label={`Crop ${fieldNames[field].toLowerCase()} percentage`}
      type="number" min={field === 'width' || field === 'height' ? 0.01 : 0} max="100" step="0.01"
      value={draft ?? percent(value)} onChange={event => setDraft(event.target.value)}
      onBlur={event => {
        const number = event.currentTarget.valueAsNumber;
        if (draft !== null && Number.isFinite(number)) onChange(number / 100);
        setDraft(null);
      }}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/>
    <span>%</span>
  </span></label>;
}

type Drag = {
  id: number;
  action: 'draw' | 'move' | CropCorner;
  origin: CropPoint;
  original?: CameraCrop;
  moved: boolean;
};

function CropDialog({ crop, onChange, close }: Props & { close: () => void }) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const stream = useCameraStream();
  const { box, size } = useCameraBox();
  const drag = useRef<Drag | null>(null);
  const original = useRef(normalizeCrop(crop));
  const [region, setRegion] = useState<CameraCrop | undefined>(original.current);
  const latest = useRef(region);
  const [drawing, setDrawing] = useState(!region);
  const visible = region ?? fullFrame;
  const hasFrame = stream.status === 'live';
  const fit = containedSize(stream.source, size);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function update(next?: CameraCrop) {
    latest.current = next;
    setRegion(next);
  }

  function point(event: PointerEvent<HTMLDivElement>): CropPoint {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)),
      y: Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)),
    };
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!hasFrame || event.button !== 0 || drag.current) return;
    // Commit a pending numeric input before beginning another edit.
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    const target = (event.target as Element).closest<HTMLElement>('[data-crop-action]');
    const action = (!drawing && target?.dataset.cropAction || 'draw') as Drag['action'];
    drag.current = { id: event.pointerId, action, original: latest.current, origin: point(event), moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const cursor = point(event);
    const dx = cursor.x - current.origin.x, dy = cursor.y - current.origin.y;
    if (!current.moved && Math.hypot(dx * fit.width, dy * fit.height) < 2) return;
    current.moved = true;
    if (current.action === 'draw') update(cropFromPoints(current.origin, cursor));
    else if (current.original) {
      update(current.action === 'move' ? moveCrop(current.original, dx, dy)
        : resizeCrop(current.original, current.action, dx, dy));
    }
  }

  function end(event: PointerEvent<HTMLDivElement>, cancel = false) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    drag.current = null;
    if (cancel) update(current.original);
    else if (current.moved) setDrawing(false);
  }

  function nudge(event: KeyboardEvent<HTMLElement>, corner?: CropCorner) {
    const current = latest.current;
    if (!current) return;
    const step = event.shiftKey ? .1 : .01;
    const directions: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    };
    const delta = directions[event.key];
    if (!delta) return;
    event.preventDefault();
    event.stopPropagation();
    update(corner ? resizeCrop(current, corner, ...delta) : moveCrop(current, ...delta));
  }

  function apply() {
    const current = normalizeCrop(latest.current);
    if (!sameCrop(original.current, current)) onChange(current);
    close();
  }

  return <dialog ref={dialog} className="camera-crop-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }} onKeyDown={event => event.stopPropagation()}>
    <div className="crop-heading"><div><Crop size={19}/><h2 id={titleId}>Crop camera</h2></div>
      <button type="button" className="crop-close" aria-label="Close camera crop" onClick={close}><X size={19}/></button>
    </div>
    <p className="crop-instructions">Drag across the original feed to select an area, or enter its bounds below.</p>
    <div className="crop-stage" ref={box}>
      {!hasFrame && <div className="crop-offline" role="status"><VideoOff size={24}/>
        <span>{stream.status === 'offline' ? 'Camera offline · reconnecting' : 'Connecting camera…'}</span></div>}
      <div className={`crop-original${drawing ? ' crop-drawing' : ''}`}
        style={{ width: fit.width, height: fit.height, visibility: hasFrame ? 'visible' : 'hidden' }}
        onPointerDown={start} onPointerMove={move} onPointerUp={event => end(event)}
        onPointerCancel={event => end(event, true)} onLostPointerCapture={event => end(event, true)}>
        <img ref={stream.image} key={stream.attempt} src={stream.url} alt="Full camera feed" draggable={false}
          onLoad={stream.onLoad} onError={stream.onError}/>
        {region && <div className="crop-selection" data-crop-action="move" role="group" tabIndex={0} aria-label="Crop selection"
          onKeyDown={event => nudge(event)} style={{
            left: region.x * 100 + '%', top: region.y * 100 + '%',
            width: region.width * 100 + '%', height: region.height * 100 + '%',
          }}>
          {corners.map(corner => <button type="button" key={corner} data-crop-action={corner}
            className={`crop-handle corner-${corner}`} aria-label={`Resize ${{ nw: 'top left', ne: 'top right', sw: 'bottom left', se: 'bottom right' }[corner]} crop corner`}
            onKeyDown={event => nudge(event, corner)}/>)}
        </div>}
      </div>
    </div>
    <div className="crop-toolbar">
      {hasFrame && <button type="button" className="crop-subtle" aria-pressed={drawing}
        onClick={() => setDrawing(active => region ? !active : true)}><Crop size={14}/>Draw selection</button>}
      <button type="button" className="crop-subtle crop-reset" disabled={!region} onClick={() => {
        update(undefined); setDrawing(true);
      }}><RotateCcw size={14}/>Reset crop</button>
    </div>
    <div className="crop-numbers">{fields.map(field => <PercentInput key={field} field={field} value={visible[field]}
      onChange={value => { update(editCropValue(latest.current ?? fullFrame, field, value)); setDrawing(false); }}/>)}</div>
    <p className="crop-fit-hint">The selected area keeps its proportions inside the camera widget.</p>
    <div className="crop-actions"><button type="button" className="crop-cancel" onClick={close}>Cancel</button>
      <button type="button" className="crop-apply" onClick={apply}>Apply crop</button></div>
  </dialog>;
}

export function CameraCropControl({ crop, onChange, disabled = false }: Props) {
  const [open, setOpen] = useState(false);
  const region = normalizeCrop(crop);
  return <section className="ed-properties"><h3 className="ed-section-title">Camera</h3>
    <div className="camera-crop-status"><span>Source area</span>
      <span>{region ? `${percent(region.width)}% × ${percent(region.height)}%` : 'Uncropped'}</span></div>
    <button type="button" className="ed-outline-small" onClick={() => setOpen(true)} disabled={disabled}>
      <Crop size={14}/>Crop camera</button>
    {open && !disabled && <CropDialog crop={region} onChange={onChange} close={() => setOpen(false)}/>}
  </section>;
}
