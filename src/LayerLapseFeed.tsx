import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CameraFeed, type ReplayFrame, type ReplayImage } from './CameraFeed';
import type { CameraCrop } from './cameraCrop';
import { readManifest, replayTimeline, replayTiming, selectReplayFrames } from './layerLapse.mjs';
import type { Capture, Manifest } from './layerLapse.mjs';
import './layerLapse.css';

const POLL_MS = 3000;
let snapshot: Manifest | null = null;
const unavailable: Manifest = { sessionId: null, state: 'unavailable', frames: [] };
let etag: string | null = null;
let pollTimer: number | undefined;
let request: AbortController | undefined;
const listeners = new Set<() => void>();

async function poll() {
  const current = new AbortController();
  request = current;
  const timeout = window.setTimeout(() => current.abort(), 8000);
  try {
    const response = await fetch('/api/layer-lapse', {
      signal: current.signal, cache: 'no-store', headers: etag ? {'If-None-Match': etag} : {},
    });
    if (response.status === 304) return;
    if (!response.ok) throw new Error('Layer-lapse unavailable');
    const next = readManifest(await response.json(), location.origin);
    if (request === current) {
      snapshot = next;
      etag = response.headers.get('ETag');
      listeners.forEach(notify => notify());
    }
  } catch {
    if (request === current) {
      snapshot = unavailable;
      etag = null;
      listeners.forEach(notify => notify());
    }
  } finally {
    clearTimeout(timeout);
    if (request === current) {
      request = undefined;
      if (listeners.size) pollTimer = window.setTimeout(poll, POLL_MS);
    }
  }
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) void poll();
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      clearTimeout(pollTimer);
      request?.abort();
      request = undefined;
      snapshot = null;
      etag = null;
    }
  };
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = window.setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, {once: true});
  });
}

async function preload(frames: Capture[], signal: AbortSignal) {
  const blobs = new Array<Blob>(frames.length);
  let next = 0;
  async function worker() {
    while (next < frames.length) {
      const index = next++;
      const response = await fetch(frames[index].url, {signal});
      if (!response.ok) throw new Error('Layer-lapse frame unavailable');
      blobs[index] = await response.blob();
    }
  }
  await Promise.all(Array.from({length: Math.min(3, frames.length)}, worker));
  return blobs;
}

async function decode(frame: Capture, url: string, signal: AbortSignal): Promise<ReplayImage> {
  signal.throwIfAborted();
  const image = new Image();
  const cancel = () => image.removeAttribute('src');
  signal.addEventListener('abort', cancel, {once: true});
  image.src = url;
  try {
    await image.decode();
    signal.throwIfAborted();
    return {url, layer: frame.layer, kind: frame.kind, width: image.naturalWidth, height: image.naturalHeight};
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

async function play(frames: Capture[], durationMs: number, controller: AbortController, show: (frame: ReplayFrame) => void) {
  const {signal} = controller;
  let timeout = window.setTimeout(() => controller.abort(), 30000);
  const urls: string[] = [];
  try {
    // Verify the images while live. A slow or corrupt frame should never
    // interrupt a dissolve or leave the wrong layer up during the exit.
    const blobs = await preload(frames, signal);
    signal.throwIfAborted();
    const images: ReplayImage[] = [];
    for (const [index, blob] of blobs.entries()) {
      const url = URL.createObjectURL(blob);
      urls.push(url);
      images.push(await decode(frames[index], url, signal));
    }
    clearTimeout(timeout);
    timeout = window.setTimeout(() => controller.abort(), durationMs);
    const {fadeMs, fadeOutAtMs, frameEnds} = replayTimeline(durationMs, images.length);
    const start = performance.now();
    for (const [index, image] of images.entries()) {
      signal.throwIfAborted();
      const remaining = start + frameEnds[index] - performance.now();
      if (remaining <= 0) continue;
      show({...image, fadeMs, fadeOutAtMs});
      await delay(remaining, signal);
    }
  } finally {
    clearTimeout(timeout);
    urls.forEach(url => URL.revokeObjectURL(url));
  }
}

type ReplaySpan = 'whole' | 'recent';
const getSnapshot = () => snapshot;

const captureStates: Record<string, string> = {
  waiting: 'Waiting for a print', recording: 'Recording', paused: 'Print paused', complete: 'Print complete',
  cancelled: 'Print cancelled', disabled: 'Capture disabled', offline: 'Printer offline',
  error: 'Recording unavailable', unavailable: 'Recording unavailable',
};

export function LayerLapseStatus() {
  const manifest = useSyncExternalStore(subscribe, getSnapshot);
  const label = manifest ? captureStates[manifest.state ?? 'waiting'] ?? 'Capture status unknown' : 'Checking capture…';
  const count = manifest?.frames.length ?? 0;
  return <p className="layer-lapse-status" role="status">{label}
    {(count > 0 || manifest?.state === 'recording') && ` · ${count} ${count === 1 ? 'frame' : 'frames'}`}
  </p>;
}

interface LayerLapseProps {
  crop?: CameraCrop;
  replaySpan?: ReplaySpan;
  liveSeconds?: number;
  replaySeconds?: number;
  showCameraLabel?: boolean;
}

export function LayerLapseFeed(props: LayerLapseProps) {
  const {crop, replaySpan = 'whole', showCameraLabel} = props;
  const {liveSeconds, replaySeconds} = replayTiming(props);
  const manifest = useSyncExternalStore(subscribe, getSnapshot);
  const session = manifest?.sessionId;
  const player = useRef<AbortController>();
  const [display, setDisplay] = useState<{ session: string; span: ReplaySpan; frame: ReplayFrame } | null>(null);
  useEffect(() => {
    setDisplay(null);
    if (!session) return;
    let mounted = true;
    let timer = window.setTimeout(run, liveSeconds * 1000);
    async function run() {
      const controller = new AbortController();
      player.current = controller;
      try {
        const latest = getSnapshot();
        if (latest && latest.sessionId === session && latest.frames.length >= 2) {
          const frames = selectReplayFrames(latest.frames, replaySpan);
          await play(frames, replaySeconds * 1000, controller, frame => {
            if (session && mounted) setDisplay({session, span: replaySpan, frame});
          });
        }
      } catch {
        // The live feed stays connected throughout a replay or failed capture.
      } finally {
        controller.abort();
        if (player.current === controller) player.current = undefined;
        if (mounted) { setDisplay(null); timer = window.setTimeout(run, liveSeconds * 1000); }
      }
    }
    return () => { mounted = false; clearTimeout(timer); player.current?.abort(); };
  }, [session, replaySpan, liveSeconds, replaySeconds]);

  const replay = display && display.session === session && display.span === replaySpan ? display.frame : null;
  return <CameraFeed crop={crop} layerLapse showCameraLabel={showCameraLabel} replay={replay} onReplayError={() => {
    player.current?.abort();
    setDisplay(null);
  }}/>;
}
