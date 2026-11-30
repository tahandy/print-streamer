import { useSyncExternalStore } from 'react';

export interface FilamentAssignment { sourceTool: number; lane: string; label: string; color: string | null }

export interface PrinterStatus {
  model?: {state:'idle' | 'ready' | 'preparing' | 'unavailable'; baseUrl?:string; message?:string};
  connected: boolean;
  updatedAt: string | null;
  error: string | null;
  printer: {
    name: string | null;
    state: string | null;
    activeTool: string | null;
    toolMounted: boolean | null;
    targetTool: string | null;
    toolChanging: boolean | null;
    toolChangePhase: string | null;
    toolChangeCount: number | null;
    totalToolChanges: number | null;
    tools?: { id: string; color: string | null; material: string | null }[];
  };
  job: {
    filamentAssignments?: FilamentAssignment[];
    name: string | null;
    sourceSha256: string | null;
    sessionId?: string | null;
    filePath?: string | null;
    state: string | null;
    progress: number | null;
    currentLayer: number | null;
    totalLayers: number | null;
    elapsedSeconds: number | null;
    remainingSeconds: number | null;
    filamentMm: number | null;
  };
  temperatures: { id: string; current: number | null; target: number | null }[];
}

let snapshot: PrinterStatus | null = null;
let failure = false;
let controller: AbortController | undefined;
let timer: number | undefined;
const listeners = new Set<() => void>();

async function refresh() {
  const request = new AbortController();
  controller = request;
  // Allow for discovery, a retried object read, and parallel file/history
  // lookups on the server, each with a five-second deadline.
  const timeout = window.setTimeout(() => request.abort(), 22000);
  try {
    const response = await fetch('/api/printer-status', {cache: 'no-store', signal: request.signal});
    if (!response.ok) throw new Error('Printer status unavailable');
    const next: PrinterStatus = await response.json();
    if (typeof next.connected !== 'boolean' || !next.printer || !next.job || !Array.isArray(next.temperatures)) {
      throw new Error('Invalid printer status');
    }
    if (controller === request) { snapshot = next; failure = false; }
  } catch {
    if (controller === request) {
      failure = true;
      if (snapshot) snapshot = { ...snapshot, connected: false, error: 'Print Streamer status unavailable' };
    }
  } finally {
    clearTimeout(timeout);
    if (controller === request) {
      controller = undefined;
      for (const notify of listeners) notify();
      if (listeners.size) timer = window.setTimeout(refresh, 2000);
    }
  }
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) void refresh();
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      clearTimeout(timer);
      controller?.abort();
      controller = undefined;
      snapshot = null;
      failure = false;
    }
  };
}

const getSnapshot = () => snapshot ?? (failure ? 'offline' : null);
const noSubscription = () => () => {};
const noSnapshot = () => null;
export function usePrinter(enabled = true) {
  const current = useSyncExternalStore(enabled ? subscribe : noSubscription, enabled ? getSnapshot : noSnapshot);
  const status = typeof current === 'object' ? current : null;
  return { status, loading: current === null, connected: status?.connected === true };
}

export function displayState(value?: string | null) {
  if (!value) return null;
  const words = value.replace(/_/g, ' ');
  return words[0].toUpperCase() + words.slice(1);
}

function clock(seconds?: number | null) {
  if (seconds == null || !Number.isFinite(seconds)) return null;
  const time = Math.max(0, Math.floor(seconds));
  return [Math.floor(time / 3600), Math.floor(time / 60) % 60, time % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

export function printerFields(status: PrinterStatus | null) {
  if (!status?.connected) return {};
  const {job, printer, temperatures} = status;
  const tool = /^T(\d+)$/i.exec(printer.activeTool ?? '');
  const heater = tool ? `extruder${tool[1] === '0' ? '' : tool[1]}` : printer.activeTool;
  const temperature = (id: string | null) => {
    const value = temperatures.find(sensor => sensor.id === id)?.current;
    return value == null ? null : Math.round(value * 10) / 10;
  };
  return {
    'job.name': job.name, 'job.title': job.name?.split('/').at(-1)?.replace(/\.gcode$/i, ''),
    'job.progress': job.progress == null ? null : Math.round(job.progress),
    'job.elapsed': clock(job.elapsedSeconds), 'job.remaining': clock(job.remainingSeconds),
    'job.current_layer': job.currentLayer, 'job.total_layers': job.totalLayers, 'job.state': displayState(job.state),
    'printer.nozzle': temperature(heater), 'printer.bed': temperature('heater_bed'),
    'printer.active_tool': printer.activeTool ?? (printer.toolMounted === false ? 'None' : null),
    'printer.target_tool': printer.targetTool, 'printer.tool_change_phase': printer.toolChangePhase,
    'printer.tool_changes': printer.toolChangeCount, 'printer.total_tool_changes': printer.totalToolChanges,
  };
}
