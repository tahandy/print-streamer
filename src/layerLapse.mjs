// @ts-check
/** @typedef {{id: number, layer: number | null, kind: 'layer' | 'final', url: string}} Capture */
/** @typedef {{sessionId: string | null, state: string | null, frames: Capture[]}} Manifest */

// Browser timers accept a signed 32-bit millisecond delay.
export const maxTimerSeconds = Math.floor(0x7fffffff / 1000);

/** @param {number | undefined} value @param {number} fallback */
function seconds(value, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(maxTimerSeconds, Math.round(value)));
}

/** @param {{liveSeconds?: number, replaySeconds?: number}} settings */
export function replayTiming(settings) {
  return {
    liveSeconds: seconds(settings.liveSeconds, 60),
    replaySeconds: seconds(settings.replaySeconds, 5),
  };
}

/** @param {number} durationMs @param {number} frameCount */
export function replayTimeline(durationMs, frameCount) {
  const fadeMs = Math.min(350, durationMs / 4);
  const frameMs = (durationMs - 2 * fadeMs) / frameCount;
  // Give each frame an equal share of the fully visible interval. Hold the
  // first and last images for their respective dissolves.
  const frameEnds = Array.from({length: frameCount}, (_, i) =>
    i + 1 === frameCount ? durationMs : fadeMs + (i + 1) * frameMs);
  return {fadeMs, fadeOutAtMs: durationMs - fadeMs, frameEnds};
}

/** @param {Manifest} data @param {string} origin @returns {Manifest} */
export function readManifest(data, origin) {
  if (!data || !Array.isArray(data.frames) || !(data.sessionId === null || typeof data.sessionId === 'string')) {
    throw new Error('Invalid layer-lapse manifest');
  }
  const ids = new Set();
  /** @type {Capture[]} */
  const frames = [];
  for (const frame of data.frames) {
    if (!frame || !Number.isSafeInteger(frame.id) || frame.id < 0 || ids.has(frame.id)) continue;
    const numbered = Number.isSafeInteger(frame.layer) && Number(frame.layer) >= 0;
    if (frame.kind !== 'layer' && frame.kind !== 'final') continue;
    if (!numbered && !(frame.kind === 'final' && frame.layer === null)) continue;
    if (typeof frame.url !== 'string' || !frame.url.startsWith('/')) continue;
    let url;
    try { url = new URL(frame.url, origin); } catch { continue; }
    if (url.origin !== origin) continue;
    ids.add(frame.id);
    frames.push({id: frame.id, layer: frame.layer, kind: frame.kind, url: url.pathname + url.search});
  }
  frames.sort((a, b) => a.id - b.id);
  return { sessionId: data.sessionId, state: typeof data.state === 'string' ? data.state : null, frames };
}

/** @param {Capture[]} frames @param {'whole' | 'recent'} span */
export function selectReplayFrames(frames, span) {
  const max = 20;
  if (frames.length <= max) return frames.slice();
  if (span === 'recent') {
    const selected = [];
    const shownLayers = new Set();
    for (let i = frames.length - 1; i >= 0 && selected.length < max; i--) {
      const frame = frames[i];
      if (frame.layer !== null && shownLayers.has(frame.layer)) continue;
      shownLayers.add(frame.layer);
      selected.push(frame);
    }
    return selected.length >= 2 ? selected.reverse() : frames.slice(-2);
  }
  return Array.from({length: max}, (_, i) => frames[Math.round(i * (frames.length - 1) / (max - 1))]);
}
