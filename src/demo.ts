import { useSyncExternalStore } from 'react';

const duration = 6408;
const now = () => Math.floor(Date.now() / 1000);
const listeners = new Set<() => void>();
let timer: number | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= window.setInterval(() => listeners.forEach(notify => notify()), 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

export function bindFields(text: string, fields: Record<string, string | number | null | undefined>) {
  return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => String(fields[key] ?? '—'));
}

function formatTime(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
}

export function useDemo() {
  const current = useSyncExternalStore(subscribe, now);
  const elapsed = current % duration;
  const progress = Math.floor(100 * elapsed / duration);
  const fields: Record<string, string> = {
    'job.title': 'MAGMA\nDRAGON',
    'job.name': 'Flexi Magma Dragon',
    'job.progress': String(progress),
    'job.elapsed': formatTime(elapsed),
    'job.remaining': formatTime(duration - elapsed),
    'printer.nozzle': String(215 + Math.round(Math.sin(current / 9))),
    'printer.bed': '60',
  };
  return {progress, bind: (value: string) => bindFields(value, fields)};
}
