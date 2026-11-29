import { memo, useEffect, useRef, useState } from 'react';
import { ScanLine } from 'lucide-react';
import type { Widget } from './scene';
import { usePrinter } from './printer';
import { liveXrayLayer } from './xray.mjs';
import type { XrayData, XrayFeature, XraySlice } from './xray.mjs';
import './layerXray.css';

const features: { key: XrayFeature; label: string; color: string; width: number }[] = [
  { key: 'other', label: 'Other', color: '#9a9391', width: 0.21 },
  { key: 'surface', label: 'Surface', color: '#8496af', width: 0.22 },
  { key: 'infill', label: 'Infill', color: '#65bdc0', width: 0.24 },
  { key: 'wall', label: 'Wall', color: '#eee9dc', width: 0.43 },
  { key: 'bridge', label: 'Bridge', color: '#ff935a', width: 0.39 },
];
let cached: XrayData | undefined;
let pending: Promise<XrayData> | undefined;
async function loadXray(): Promise<XrayData> {
  const response = await fetch('/model/dragon-xray.json.gz', { cache: 'no-cache' });
  if (!response.ok) throw new Error('Slice data unavailable');
  const bytes = await response.arrayBuffer();
  const data: XrayData = new Uint8Array(bytes)[0] === 0x1f
    ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json()
    : JSON.parse(new TextDecoder().decode(bytes));
  if (data.version !== 1 || !data.sourceSha256 || data.bounds?.length !== 4 || !data.bounds.every(Number.isFinite) ||
      !data.slices?.length || !Array.isArray(data.reports)) throw new Error('Invalid slice data');
  cached = data;
  return data;
}

function useXray() {
  const [data, setData] = useState(cached);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (cached) { setData(cached); return; }
    let active = true, timer: number;
    function load() {
      pending ??= loadXray().finally(() => { pending = undefined; });
      pending.then(value => { if (active) { setData(value); setFailed(false); } })
        .catch(() => { if (active) { setFailed(true); timer = window.setTimeout(load, 10000); } });
    }
    load();
    return () => { active = false; clearTimeout(timer); };
  }, []);
  return { data, failed };
}

function framing(bounds: number[], widget?: Widget) {
  const [left, bottom, right, top] = bounds;
  const zoom = widget?.xrayZoom ?? 1;
  const x = left + (right - left) * (zoom === 1 ? 0.5 : widget?.xrayFocusX ?? 0.5);
  const y = top - (top - bottom) * (zoom === 1 ? 0.5 : widget?.xrayFocusY ?? 0.5);
  const w = (right - left) * 1.06 / zoom, h = (top - bottom) * 1.06 / zoom;
  return { x, y, viewBox: [x - w / 2, -y - h / 2, w, h].join(' ') };
}

const Toolpaths = memo(function Toolpaths({ slice }: { slice: XraySlice }) {
  return <g transform="scale(1 -1)" fill="none" strokeLinejoin="round" strokeLinecap="round">
    {features.map(f => slice.paths[f.key] && <path key={f.key} d={slice.paths[f.key]} stroke={f.color} strokeWidth={f.width}/>)}
  </g>;
});

export function LayerXray({ widget, inspect }: { widget: Widget; inspect?: number }) {
  const { data, failed } = useXray();
  const { status, loading } = usePrinter(inspect === undefined);
  const live = data && liveXrayLayer(data, status);
  const preview = inspect === undefined ? undefined : data?.slices[inspect];
  const slice = preview ?? live?.slice;
  const layer = preview ? data?.reports.find(row => row.objectTopZMm === preview.z)?.reportedLayer : live?.layer;
  const message = preview ? 'Editor preview' : !data ? (failed ? 'Slice data unavailable' : 'Loading slices…')
    : loading ? 'Connecting to Moonraker…' : live?.message;
  return <div className="layer-xray">
    <div className="xray-heading"><span><ScanLine aria-hidden="true"/>Layer X-ray</span>
      {layer != null && <strong>Layer {layer}{data?.total ? ' / ' + data.total : ''}</strong>}</div>
    {data && slice ? <>
      <svg className="xray-plot" viewBox={framing(data.bounds, widget).viewBox} role="img" aria-label="Top-down planned toolpaths">
        <Toolpaths slice={slice}/>
      </svg>
      <div className="xray-details"><span>{message}</span><span>Z {slice.z.toFixed(2)} mm</span></div>
      <div className="xray-legend">{features.filter(f => slice.paths[f.key]).map(f =>
        <span key={f.key}><i style={{ background: f.color }}/>{f.label}</span>)}</div>
    </> : <div className="xray-empty">{message}</div>}
  </div>;
}

export function XrayInspector({ widget, patch, inspect, setInspect }: {
  widget: Widget; patch: (values: Partial<Widget>) => void; inspect?: number; setInspect: (value?: number) => void;
}) {
  const { data, failed } = useXray();
  const { status } = usePrinter();
  const map = useRef<SVGSVGElement>(null);
  if (!data) return <section className="ed-properties"><h3 className="ed-section-title">Layer X-ray</h3>
    <div className="ed-layer-status">{failed ? 'Slice data unavailable' : 'Loading slices…'}</div></section>;
  const live = liveXrayLayer(data, status);
  const index = inspect ?? (live.slice ? data.slices.indexOf(live.slice) : 0);
  const slice = data.slices[index] ?? data.slices[0];
  const [left, bottom, right, top] = data.bounds;
  const zoom = widget.xrayZoom ?? 1;
  const frame = framing(data.bounds, widget);
  const layer = data.reports.find(row => row.objectTopZMm === slice.z)?.reportedLayer;
  function focus(x: number, y: number) {
    patch({ xrayZoom: Math.max(2, zoom), xrayFocusX: Math.max(0, Math.min(1, x)), xrayFocusY: Math.max(0, Math.min(1, y)) });
  }
  return <section className="ed-properties xray-controls"><h3 className="ed-section-title">Layer X-ray</h3>
    <label className="ed-row" htmlFor="xray-preview">Preview slice <output>{layer ?? index + 1} · {slice.z.toFixed(2)} mm</output></label>
    <input id="xray-preview" type="range" className="ed-range" min={1} max={data.slices.length} value={index + 1}
      onChange={event => setInspect(Number(event.target.value) - 1)}/>
    <div className="ed-row"><span className="ed-layer-status">{inspect === undefined ? live.message : 'Editor preview only'}</span>
      <button type="button" className="ed-link-button" onClick={() => setInspect(inspect === undefined ? index : undefined)}>
        {inspect === undefined ? 'Preview slice' : 'Follow Moonraker'}</button></div>
    <label className="ed-row" htmlFor="xray-zoom">Zoom <output>{zoom}×</output></label>
    <input id="xray-zoom" className="ed-range" type="range" min={1} max={12} step={0.25} value={zoom}
      onChange={event => patch({ xrayZoom: Number(event.target.value) })}/>
    <button type="button" className="xray-focus-map" aria-label="Choose X-ray focal point. Use arrow keys to adjust."
      onClick={event => {
        const matrix = map.current?.getScreenCTM();
        if (!matrix || !event.detail) return;
        const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
        focus((point.x - left) / (right - left), (top + point.y) / (top - bottom));
      }} onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        const x = (frame.x - left) / (right - left), y = (top - frame.y) / (top - bottom);
        const step = event.shiftKey ? 0.05 : 0.01;
        focus(x + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0),
          y + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0));
      }}>
      <svg ref={map} viewBox={framing(data.bounds).viewBox} aria-hidden="true"><Toolpaths slice={slice}/>
        <g transform={`translate(${frame.x} ${-frame.y})`} fill="none" stroke="#ff985c" strokeWidth={0.8}>
          <circle r="3"/><path d="M-5 0h10M0 -5v10"/></g>
      </svg>
    </button>
    <div className="ed-row"><span className="ed-layer-status">Click a joint to center it.</span>
      <button type="button" className="ed-link-button" onClick={() => patch({ xrayZoom: 1, xrayFocusX: 0.5, xrayFocusY: 0.5 })}>Fit objects</button></div>
  </section>;
}
