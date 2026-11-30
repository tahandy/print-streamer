import { Check } from 'lucide-react';
import { useModelMetadata } from './modelTracking';
import { printModelSource } from './printModel';
import { telemetryMessage } from './telemetryMessage.mjs';
import { displayState, usePrinter } from './printer';
import type { Widget } from './scene';
import './toolRack.css';

const ids = ['T0', 'T1', 'T2', 'T3'];

function filamentColor(value?: string | null) {
  if (!value) return undefined;
  const hex = value.trim();
  return /^#?[a-f\d]{6}$/i.test(hex) ? '#' + hex.replace(/^#/, '') : undefined;
}

export function ToolRack({ widget }: { widget: Widget }) {
  const { status, loading, connected } = usePrinter();
  const printer = connected ? status?.printer : undefined;
  const source = connected ? status?.job.sourceSha256 : null;
  const model = useModelMetadata(source ? printModelSource(status, loading).baseUrl : undefined)?.data;
  const verified = Boolean(source && source === model?.sourceSha256);
  const mounted = printer?.toolMounted === true ? printer.activeTool?.toUpperCase() : null;
  const target = printer?.toolChanging ? printer.targetTool?.toUpperCase() : null;
  const changing = printer?.toolChanging === true;
  const phase = changing && printer.toolChangePhase?.toLowerCase() !== 'idle' ? displayState(printer.toolChangePhase) : null;
  const count = printer?.toolChangeCount;
  const total = printer?.totalToolChanges;
  const counts = count != null && total != null ? `${count} / ${total} changes`
    : count != null ? `${count} changes` : total != null ? `${total} total changes` : null;
  const change = changing ? [target ? `Changing to ${target}` : 'Changing tool', phase, counts].filter(Boolean).join(' · ') : null;
  const statusText = loading ? 'Connecting…' : !connected ? telemetryMessage(status)
    : change ?? (printer?.toolMounted == null ? 'Mount unknown' : null);

  return <div className="tool-rack-frame" role="group" aria-label={widget.name}>
    <div className="tool-rack">
      <ul className="tool-rack-slots" aria-label="Tool slots">
        {ids.map((id, index) => {
          const tool = printer?.tools?.find(item => item.id.toUpperCase() === id);
          const fallback = verified ? model?.filaments.find(item => item.tool === index)?.color : null;
          const color = filamentColor(tool?.color) ?? filamentColor(fallback);
          const material = tool?.material?.trim();
          const isMounted = mounted === id, isTarget = target === id;
          const label = [id, material || 'Material unknown', color || 'Color unknown',
            isMounted && 'Mounted', isTarget && 'Change destination'].filter(Boolean).join(', ');
          return <li key={id} data-mounted={isMounted} data-target={isTarget} aria-label={label} title={label}>
            <div className="tool-slot-id">
              <i className="tool-slot-swatch" data-known={Boolean(color)} style={{backgroundColor: color}}/>
              <b>{id}</b>{isMounted && <Check aria-hidden="true" size="0.72em" strokeWidth={3}/>}
            </div>
            <span className="tool-slot-material">{material || '—'}</span>
          </li>;
        })}
      </ul>
      {statusText && <div className="tool-rack-status" title={statusText}>{statusText}</div>}
    </div>
  </div>;
}
