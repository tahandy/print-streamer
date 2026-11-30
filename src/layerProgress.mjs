// @ts-check
import { telemetryMessage } from './telemetryMessage.mjs';

/** @typedef {{reportedLayer: number, objectTopZMm: number | null}} ReportedLayer */

/**
 * Index the last completed object height by the report for the layer in progress.
 * A null top in a verified, ordered export is a report with no object extrusion.
 * @param {{reportedLayers?: ReportedLayer[], layerHeightsMm?: number[], orderedLayerReports?: boolean}} manifest
 * @returns {Map<number, number> | null}
 */
export function completedHeightByLayer(manifest) {
  const {reportedLayers, layerHeightsMm, orderedLayerReports} = manifest;
  if (orderedLayerReports === false || !Array.isArray(reportedLayers) || !layerHeightsMm?.length) return null;
  const heights = new Map();
  let completed = -Infinity;
  let heightIndex = 0;
  for (const row of reportedLayers) {
    if (!row || row.reportedLayer !== heights.size + 1) return null;
    heights.set(row.reportedLayer, completed);
    const top = row.objectTopZMm;
    if (top === null && orderedLayerReports === true) continue;
    if (top === null || !Number.isFinite(top) || top <= completed || top !== layerHeightsMm[heightIndex]) return null;
    completed = top;
    heightIndex++;
  }
  return heightIndex === layerHeightsMm.length ? heights : null;
}

/**
 * @param {Map<number, number> | null | undefined} heights
 * @param {string | undefined} sourceSha256
 * @param {import('./printer').PrinterStatus | null} printer
 * @returns {{completedZMm: number | null, message: string}}
 */
export function layerProgress(heights, sourceSha256, printer) {
  const full = (/** @type {string} */ message) => ({completedZMm: null, message});
  if (!printer?.connected) return full(telemetryMessage(printer));
  const {job} = printer;
  if (!['printing', 'paused', 'complete'].includes(job.state ?? '')) return full('Waiting for a print');
  if (!sourceSha256 || !heights) return full('Model layer map unavailable');
  if (!job.sourceSha256) return full('Waiting for a verified G-code file');
  if (sourceSha256 !== job.sourceSha256) return full('The active file uses a different model');
  if (job.state === 'complete') return full('Print complete');
  const layer = job.currentLayer;
  const completedZMm = layer == null ? undefined : heights.get(layer);
  if (completedZMm === undefined) return full('Waiting for a mapped layer');
  return {completedZMm, message: `${job.state === 'paused' ? 'Paused on' : 'Printing'} layer ${layer}`};
}

/** @param {number | undefined} value */
export function futureOpacity(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.25;
}
