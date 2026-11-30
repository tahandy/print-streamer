import { telemetryMessage } from './telemetryMessage.mjs';

/** @typedef {'surface'|'infill'|'wall'|'bridge'|'other'} XrayFeature */
/** @typedef {{z:number, paths:Partial<Record<XrayFeature,string>>}} XraySlice */
/** @typedef {{version:number, sourceSha256:string, bounds:number[], total:number|null,
 * reports:import('./layerProgress.mjs').ReportedLayer[], slices:XraySlice[]}} XrayData */

/** @param {XrayData} data @param {import('./printer').PrinterStatus | null} status */
export function liveXrayLayer(data, status) {
  /** @param {string} message @param {number|null} [layer] @param {XraySlice|null} [slice] */
  const result = (message, layer = null, slice = null) => ({ message, layer, slice });
  if (!status?.connected) return result(telemetryMessage(status));
  const { job } = status;
  if (job.state === 'complete') return result('Print complete');
  if (job.state !== 'printing' && job.state !== 'paused') return result('Waiting for a print');
  if (!job.sourceSha256) return result('Waiting for a verified G-code file');
  if (job.sourceSha256 !== data.sourceSha256) return result('No slice data for this G-code');
  if (!data.reports.length) return result('Layer mapping unavailable');
  if (!Number.isSafeInteger(job.currentLayer)) return result('Waiting for a layer number');
  const row = data.reports.find(r => r.reportedLayer === job.currentLayer);
  if (!row) return result('No mapped slice for layer ' + job.currentLayer);
  if (row.objectTopZMm === null) return result('No object extrusion on this layer', row.reportedLayer);
  const slice = data.slices.find(s => s.z === row.objectTopZMm);
  if (!slice) return result('Slice unavailable', row.reportedLayer);
  return result(job.state === 'paused' ? 'Paused' : 'Printing', row.reportedLayer, slice);
}
