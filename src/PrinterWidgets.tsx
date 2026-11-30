import type { Widget } from './scene';
import { displayState, usePrinter } from './printer';
import { telemetryMessage } from './telemetryMessage.mjs';

function countOf(current: number | null, total: number | null) {
  if (current == null && total == null) return null;
  return total == null ? String(current) : `${current ?? '—'} / ${total}`;
}

export function PrinterWidget({widget}: {widget: Widget}) {
  const {status, loading, connected} = usePrinter();
  const isLayer = widget.type === 'layers';
  let value: string;
  let detail: string;
  if (!connected || !status) {
    value = loading ? 'Connecting…' : telemetryMessage(status);
    detail = status?.updatedAt ? `Last update ${new Date(status.updatedAt).toLocaleTimeString()}` : 'Moonraker';
  } else if (isLayer) {
    const {state, currentLayer, totalLayers} = status.job;
    value = countOf(currentLayer, totalLayers) ?? (state === 'standby' ? 'Standby' : '—');
    detail = currentLayer === null
      ? (state === 'standby' ? 'Waiting for a print' : 'Current layer unavailable')
      : displayState(state) ?? 'Reported layer';
  } else {
    const p = status.printer;
    const active = p.activeTool ?? (p.toolMounted === false ? 'No tool mounted' : 'Tool unknown');
    value = p.toolChanging ? (p.targetTool ? `Changing to ${p.targetTool}` : 'Changing tool')
      : p.toolChanging === false ? active : p.activeTool ?? 'Status unavailable';
    const exchanges = countOf(p.toolChangeCount, p.totalToolChanges);
    const phase = p.toolChanging && p.toolChangePhase?.toLowerCase() === 'idle' ? null : p.toolChangePhase;
    detail = [p.toolChanging && p.activeTool ? `Active ${p.activeTool}` : null,
      phase ?? (p.toolChanging === false ? 'Idle' : null),
      exchanges ? `${exchanges} changes` : null].filter(Boolean).join(' · ') || 'Tool-change status unavailable';
  }
  return <div className="printer-widget">
    <div className="printer-widget-label">{isLayer ? 'Layer status' : 'Tool change'}</div>
    <strong>{value}</strong><span className="printer-widget-detail">{detail}</span>
  </div>;
}

export function PrinterConnection({hasDemo}: {hasDemo: boolean}) {
  const {status, loading, connected} = usePrinter();
  return <span className="ed-printer-connection" title={status?.error ?? 'Read-only printer status'}>
    <i data-connected={connected} />{loading ? 'Connecting to Moonraker' : connected ? 'Moonraker connected' : telemetryMessage(status)}
    {hasDemo && <span> · Demo data in scene</span>}
  </span>;
}
