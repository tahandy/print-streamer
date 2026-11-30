import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { VideoOff } from 'lucide-react';
import { containedSize, normalizeCrop } from './cameraCrop';
import type { CameraCrop, ImageSize } from './cameraCrop';

type CameraStatus = 'loading' | 'live' | 'offline';
const emptySize = { width: 0, height: 0 };

// A browser may keep showing the last JPEG when a multipart response ends.
// Check once per page so existing OBS and crop views reopen the new stream.
const cameraListeners = new Set<() => void>();
let probe: AbortController | undefined;
let probeTimer: number;
let streamRevision: string | null = null;
async function checkCamera() {
  const request = new AbortController();
  probe = request;
  const timeout = window.setTimeout(() => request.abort(), 5000);
  try {
    const response = await fetch('/api/camera', { method: 'HEAD', cache: 'no-store', signal: request.signal });
    const revision = response.headers.get('X-Camera-Stream-Revision') ?? response.headers.get('X-Camera-Revision');
    if (response.ok && revision !== null && !request.signal.aborted) {
      if (streamRevision !== null && streamRevision !== revision) cameraListeners.forEach(reconnect => reconnect());
      streamRevision = revision;
    }
  } catch { /* Retry while the camera is on screen. */ }
  finally {
    window.clearTimeout(timeout);
    if (probe === request) probeTimer = window.setTimeout(checkCamera, 3000);
  }
}

function watchCamera(reconnect: () => void) {
  cameraListeners.add(reconnect);
  if (cameraListeners.size === 1) void checkCamera();
  return () => {
    cameraListeners.delete(reconnect);
    if (!cameraListeners.size) {
      window.clearTimeout(probeTimer);
      probe?.abort();
      probe = undefined;
      streamRevision = null;
    }
  };
}

export function useCameraStream() {
  const image = useRef<HTMLImageElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<CameraStatus>('loading');
  const [source, setSource] = useState<ImageSize>(emptySize);
  const retry = useRef<number>();
  const failed = useRef(false);
  const measured = useRef(emptySize);
  const openedAt = useRef(performance.now());

  const reconnect = useCallback(() => {
    window.clearTimeout(retry.current);
    failed.current = false;
    measured.current = emptySize;
    openedAt.current = performance.now();
    setSource(emptySize);
    setStatus('loading');
    setAttempt(value => value + 1);
  }, []);

  const onError = useCallback(() => {
    if (failed.current) return;
    failed.current = true;
    setStatus('offline');
    retry.current = window.setTimeout(reconnect, 7000);
  }, [reconnect]);

  const readFrame = useCallback(() => {
    const node = image.current;
    if (failed.current || !node) return;
    const { naturalWidth: width, naturalHeight: height } = node;
    if (!width || !height) {
      if (measured.current.width || performance.now() - openedAt.current >= 12000) onError();
      return;
    }
    if (width !== measured.current.width || height !== measured.current.height) {
      measured.current = { width, height };
      setSource(measured.current);
    }
    setStatus('live');
  }, [onError]);

  useEffect(() => {
    // A multipart JPEG stream can expose its first frame before a load event.
    const sample = window.setInterval(readFrame, 600);
    const unsubscribe = watchCamera(reconnect);
    return () => { unsubscribe(); window.clearInterval(sample); window.clearTimeout(retry.current); };
  }, [readFrame, reconnect]);

  return { image, status, source, attempt, onLoad: readFrame, onError, url: `/api/camera?feed=${attempt}` };
}

export function useCameraBox() {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<ImageSize>(emptySize);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { box, size };
}

export type ReplayImage = ImageSize & { url: string; layer: number | null; kind: 'layer' | 'final' };
export type ReplayFrame = ReplayImage & { fadeMs: number; fadeOutAtMs: number };

function frameLayout(source: ImageSize, size: ImageSize, crop?: CameraCrop) {
  const region = normalizeCrop(crop);
  const fit = region && containedSize(source, size, region);
  const frameStyle: CSSProperties = fit ? {
    position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)',
    width: fit.width, height: fit.height, overflow: 'hidden',
  } : { position: 'absolute', inset: 0 };
  const imageStyle: CSSProperties = region ? {
    inset: 'auto', left: `${-100 * region.x / region.width}%`, top: `${-100 * region.y / region.height}%`,
    width: `${100 / region.width}%`, height: `${100 / region.height}%`, objectFit: 'fill',
  } : {};
  return { frameStyle, imageStyle };
}

interface CameraFeedProps {
  crop?: CameraCrop;
  layerLapse?: boolean;
  showCameraLabel?: boolean;
  replay?: ReplayFrame | null;
  onReplayError?: () => void;
}

export const CameraFeed = memo(function CameraFeed({ crop, layerLapse, replay, showCameraLabel = true, onReplayError }: CameraFeedProps) {
  const stream = useCameraStream();
  const { box, size } = useCameraBox();
  const liveLayout = frameLayout(stream.source, size, crop);
  const replayLayout = replay && frameLayout(replay, size, crop);
  const frameLabel = replay?.kind === 'final'
    ? (replay.layer === null ? 'FINAL FRAME' : `LAYER ${replay.layer} · FINAL`)
    : `LAYER ${replay?.layer}`;
  const liveLabel = layerLapse ? (stream.status === 'live' ? 'LAYER-LAPSE · LIVE' : 'LAYER-LAPSE') : 'CAM 01';
  return <div className="scene-camera" ref={box}>
    {stream.status !== 'live' && <div className="camera-placeholder"><VideoOff size="1.3em" strokeWidth={1.5}/>
      <span>{stream.status === 'offline' ? 'Camera offline · reconnecting' : 'Connecting camera'}</span></div>}
    <div style={liveLayout.frameStyle}><img key={stream.attempt} ref={stream.image} src={stream.url} className="camera-stream"
      style={{ ...liveLayout.imageStyle, visibility: stream.status === 'live' ? 'visible' : 'hidden' }} alt="" draggable={false}
      onLoad={stream.onLoad} onError={stream.onError}/></div>
    {showCameraLabel && <div className="camera-caption" aria-hidden={!!replay}><i className={stream.status}/>{liveLabel}</div>}
    {replay && replayLayout && <div className="layer-lapse-replay" style={{
      animationDuration: `${replay.fadeMs}ms`, animationDelay: `0ms, ${replay.fadeOutAtMs}ms`,
    }}>
      <div style={replayLayout.frameStyle}>
        <img src={replay.url} alt={frameLabel} draggable={false}
          className="camera-stream" style={replayLayout.imageStyle} onError={onReplayError}/>
      </div>
      <div className="camera-caption"><i className="replay"/>REPLAY · {frameLabel}</div>
    </div>}
  </div>;
});
