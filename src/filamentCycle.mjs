/** @param {import('./modelTracking').ModelMetadata | undefined} model */
export function visibleFilaments(model, hideDuplicates = false) {
  if (!model) return [];
  const objects = model.objects?.filter(object => !hideDuplicates || !object.duplicateOf);
  const tools = objects?.every(object => Array.isArray(object.tools))
    ? new Set(objects.flatMap(object => object.tools)) : null;
  return model.filaments.filter(({tool}) => !tools || tools.has(tool)).sort((a, b) => a.tool - b.tool);
}

/** @param {import('./modelTracking').ModelMetadata | undefined} model
 * @param {import('./printer').PrinterStatus | null} status */
export function printAssignments(model, status) {
  const job = status?.job;
  if (!status?.connected || !model?.sourceSha256 || model.sourceSha256 !== job?.sourceSha256 ||
      !['printing', 'paused', 'complete'].includes(job.state)) return [];
  return job.filamentAssignments ?? [];
}

/** @param {import('./modelTracking').Filament[]} visible
 * @param {import('./printer').FilamentAssignment[]} assignments */
export function printPalette(visible, assignments) {
  const bySource = new Map(assignments.map(a => [a.sourceTool, a]));
  /** @type {Map<number, string>} */
  const colors = new Map();
  for (const {sourceTool, color} of assignments) {
    if (color && /^#[\da-f]{6}$/i.test(color)) colors.set(sourceTool, color);
  }
  /** @type {Map<string, import('./modelTracking').PrintFilament>} */
  const groups = new Map();
  for (const {tool, color} of visible) {
    const assignment = bySource.get(tool);
    const key = assignment ? 'lane:' + assignment.lane : 'file:' + tool;
    const group = groups.get(key);
    if (group) group.sourceTools.push(tool);
    else groups.set(key, {tool, sourceTools:[tool], label:assignment?.label ?? 'T' + tool, color:colors.get(tool) ?? color});
  }
  return {filaments:[...groups.values()], colors};
}

export function normalRotations(value) {
  return Number.isSafeInteger(value) && value >= 1 ? value : 3;
}

export const ROTATION_MS = 32000;
const FADE_MS = 1000;

/** @param {number} turns @param {number} cadence @param {import('./modelTracking').Filament[]} filaments */
export function toolAtTurn(turns, cadence, filaments) {
  const phase = turns % (cadence + 1) - cadence;
  if (phase < 0 || filaments.length < 2) return null;
  return filaments[Math.floor(phase * filaments.length)].tool;
}

/** @param {number} turns Total drawn rotations since enabling the cycle.
 * @param {number} cadence @param {import('./modelTracking').Filament[]} filaments */
export function filamentTransition(turns, cadence, filaments) {
  const to = toolAtTurn(turns, cadence, filaments);
  if (turns < cadence || filaments.length < 2) return {from: to, to, mix: 1};
  const phase = turns % (cadence + 1);
  const slot = (phase - cadence) * filaments.length;
  const elapsed = phase < cadence ? phase : (slot - Math.floor(slot)) / filaments.length;
  // Keep at least half of even the shortest filament slot fully isolated.
  const duration = Math.min(FADE_MS / ROTATION_MS, 0.5 / filaments.length);
  if (elapsed >= duration) return {from: to, to, mix: 1};
  const from = toolAtTurn(turns - duration, cadence, filaments);
  const t = elapsed / duration;
  return {from, to, mix: t * t * (3 - 2 * t)};
}
