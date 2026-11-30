import { createGcodeIdentity } from './gcode-identity.mjs';

export const printerUrl = 'http://127.0.0.1:7125/';
class TemporaryReadError extends Error {}

const objectFields = {
  webhooks: 'state',
  print_stats: 'filename,state,info,total_duration,print_duration,filament_used',
  virtual_sdcard: 'progress',
  display_status: 'progress',
  toolhead: 'extruder',
  creator5_toolchanger: 'active_tool,busy,sensor_error',
  AFC: 'current_load,current_state,current_toolchange,number_of_toolchanges,next_lane,multiple_tool_mapping',
};

function sensorName(id) {
  const nozzle = /^extruder(\d*)$/.exec(id);
  if (nozzle) return 'T' + (nozzle[1] || '0') + ' nozzle';
  if (id === 'heater_bed') return 'Bed';
  const label = id.replace(/^(?:heater_generic|temperature_sensor) /, '');
  if (/^chamber(?:_heater|_temp(?:erature)?)?$/i.test(label)) return 'Chamber';
  return label.split(/[_ ]+/).map(word => {
    if (word.toLowerCase() === 'mcu') return 'MCU';
    return word.charAt(0).toUpperCase() + word.slice(1);
  }).join(' ');
}

function isSensor(name) {
  // This firmware exposes motor, current and servo ADC readings as synthetic
  // "temperature_sensor" objects. Those values are not degrees Celsius.
  return /^(?:extruder\d*|heater_bed|heater_generic [^&?]+|temperature_sensor [^&?]+)$/.test(name) &&
    !/^temperature_sensor (?:motor_value|adc_current_value|extruder_servo_value)$/.test(name);
}

function fieldsFor(name) {
  if (Object.hasOwn(objectFields, name)) return objectFields[name];
  if (isSensor(name)) return name.startsWith('temperature_sensor ') ? 'temperature' : 'temperature,target';
  if (/^AFC_lane [^&?]+$/.test(name)) return 'current_map,map,color,material';
  return null;
}

const number = value => Number.isFinite(value) ? value : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const nonnegative = value => Number.isFinite(value) && value >= 0 ? value : null;
const text = value => typeof value === 'string' && value.trim() ? value.trim() : null;

function tool(value) {
  if (Number.isSafeInteger(value) && value >= 0) return 'T' + value;
  if (typeof value !== 'string') return null;
  if (value === 'extruder') return 'T0';
  const match = /^(?:T|extruder)?(\d+)$/i.exec(value);
  return match ? 'T' + Number(match[1]) : null;
}

function mappedTool(lane) {
  // A lane can map to multiple commands. Only use its sole mapping as a fallback.
  return tool(lane?.current_map) || (Array.isArray(lane?.map) && lane.map.length === 1 ? tool(lane.map[0]) : null);
}

function spoolColor(value) {
  const hex = /^#?([0-9a-f]{6})$/i.exec(text(value) ?? '');
  return hex ? '#' + hex[1].toUpperCase() : null;
}

export function filamentAssignments(objects) {
  const byTool = new Map();
  for (const [name, lane] of Object.entries(objects)) {
    if (!name.startsWith('AFC_lane ') || !lane) continue;
    const laneName = name.slice('AFC_lane '.length);
    const physical = /^extruder(\d*)$/i.exec(laneName);
    const label = physical ? 'T' + Number(physical[1]) : laneName;
    const ids = objects.AFC?.multiple_tool_mapping === true && Array.isArray(lane.map)
      ? [...lane.map.map(tool), tool(lane.current_map)] : [mappedTool(lane)];
    for (const id of new Set(ids.filter(Boolean))) {
      const sourceTool = Number(id.slice(1));
      if (!Number.isSafeInteger(sourceTool)) continue;
      // When two lanes claim the same command, its spool is unknown.
      byTool.set(sourceTool, byTool.has(sourceTool) ? null :
        {sourceTool, lane:laneName, label, color:spoolColor(lane.color)});
    }
  }
  return [...byTool.values()].filter(Boolean).sort((a,b) => a.sourceTool - b.sourceTool);
}

function laneTool(objects, name) {
  return text(name) ? mappedTool(objects['AFC_lane ' + name]) : null;
}

function loadedTools(objects) {
  const lanes = Object.entries(objects).filter(([name]) => name.startsWith('AFC_lane '));
  return ['T0', 'T1', 'T2', 'T3'].map(id => {
    const matches = lanes.filter(([,lane]) => mappedTool(lane) === id);
    const lane = matches.length === 1 ? matches[0][1] : null;
    const material = text(lane?.material);
    return {
      id, color: spoolColor(lane?.color),
      material: material && material.length <= 100 && !/[\x00-\x1f\x7f]/.test(material) ? material : null,
    };
  });
}

function toolStatus(objects) {
  const hardware = objects.creator5_toolchanger;
  const afc = objects.AFC;
  const phase = text(afc?.current_state);
  let activeTool;
  let toolMounted = null;
  if (hardware) {
    // The logical Klipper extruder can still be selected with every tool parked.
    activeTool = hardware.sensor_error ? null : tool(hardware.active_tool);
    if (!hardware.sensor_error && hardware.active_tool === null) toolMounted = false;
    if (activeTool !== null) toolMounted = true;
  } else {
    activeTool = laneTool(objects, afc?.current_load) || tool(objects.toolhead?.extruder);
  }
  let toolChanging = null;
  if (hardware?.busy === true || text(afc?.next_lane) || /^(?:tool ?change|changing tools?)$/i.test(phase ?? '')) {
    toolChanging = true;
  } else if (hardware?.busy === false || phase?.toLowerCase() === 'idle') {
    toolChanging = false;
  }
  return {
    tools: loadedTools(objects),
    activeTool, toolMounted, toolChanging,
    toolChangePhase: phase,
    toolChangeCount: count(afc?.current_toolchange),
    totalToolChanges: count(afc?.number_of_toolchanges),
    targetTool: laneTool(objects, afc?.next_lane),
  };
}

function normalizedJob(objects) {
  const stats = objects.print_stats ?? {};
  const progressRatio = number(objects.display_status?.progress) ?? number(objects.virtual_sdcard?.progress);
  const progress = progressRatio === null ? null : 100 * Math.max(0, Math.min(1, progressRatio));
  const elapsedSeconds = nonnegative(stats.print_duration);
  let remainingSeconds = null;
  if (stats.state === 'complete') remainingSeconds = 0;
  if (['printing', 'paused'].includes(stats.state) && elapsedSeconds > 0 && progress > 0) {
    remainingSeconds = Math.round(elapsedSeconds * (100 - progress) / progress);
  }
  const file = text(stats.filename);
  return {
    name: file?.split(/[\\/]/).at(-1) || null, state: text(stats.state),
    filePath: typeof stats.filename === 'string' && file && !stats.filename.startsWith('/') &&
      !/^[a-z]:|[\\\x00-\x1f\x7f]/i.test(stats.filename) &&
      stats.filename.split('/').every(part => part && part !== '.' && part !== '..') ? stats.filename : null,
    sessionId: null,
    sourceSha256: null,
    progress, elapsedSeconds, remainingSeconds, filamentMm: nonnegative(stats.filament_used),
    currentLayer: count(stats.info?.current_layer), totalLayers: count(stats.info?.total_layer),
  };
}

// Moonraker inserts a history row with status "in_progress" at print start,
// and updates that row on finish. The file's last-print metadata alone can
// still describe the preceding run of an identically named file.
function createJobSession(get) {
  let run;
  let closedId = null;
  const terminal = new Map([['complete','completed'], ['cancelled','cancelled'], ['error','error']]);
  const retire = () => { if (run?.id) closedId = run.id; run = undefined; };

  return async (job, stats, printerTime) => {
    const active = job.state === 'printing' || job.state === 'paused';
    const finalStatus = terminal.get(job.state);
    if (!job.filePath || (!active && !finalStatus)) { retire(); return null; }
    const duration = nonnegative(stats.total_duration) ?? job.elapsedSeconds;
    if (run && (run.path !== job.filePath || (active && run.finished) ||
      (duration !== null && run.duration !== null && duration + 0.05 < run.duration))) retire();
    run ??= { path: job.filePath, duration, id:null, finished:false, confirmedState:null };
    if (!active && run.confirmedState === job.state && run.duration === duration) return run.id;
    run.duration = duration;
    run.finished = !active;
    const history = await get('/server/history/list?limit=1').catch(() => null);
    const row = history?.jobs?.[0];
    if (row?.filename !== job.filePath || typeof row.job_id !== 'string' || !/^[\da-f]+$/i.test(row.job_id) ||
        !Number.isFinite(row.start_time) || row.start_time <= 0) return null;
    const id = 'history:' + row.job_id.toUpperCase() + ':' + row.start_time;
    if (active) {
      if (row.status !== 'in_progress' || row.end_time != null || id === closedId) return null;
      // Both wall times come from the printer. Klipper's total duration includes
      // pauses and warm-up, so it can reject an old open row during a restart.
      if (Number.isFinite(printerTime) && nonnegative(stats.total_duration) !== null &&
          Math.abs(printerTime - stats.total_duration - row.start_time) > 10) return null;
    } else {
      if (row.status !== finalStatus || !Number.isFinite(row.end_time) || row.end_time < row.start_time) return null;
      // A service that starts after print completion may recover a run only
      // when the printer and history also agree about its final duration.
      const finalDuration = nonnegative(stats.total_duration);
      if (run.id !== id && (finalDuration === null || !Number.isFinite(row.total_duration) ||
        Math.abs(finalDuration - row.total_duration) > 0.05)) return null;
      run.confirmedState = job.state;
    }
    run.id = id;
    return id;
  };
}

export function normalizePrinter(objects, name, state, updatedAt) {
  const temperatures = Object.entries(objects).filter(([id]) => isSensor(id)).map(([id, data]) => ({
    id, name: sensorName(id), current: number(data?.temperature), target: number(data?.target),
  }));
  return {
    connected: true, updatedAt, error: null,
    printer: { name, state: text(objects.webhooks?.state) ?? state, ...toolStatus(objects) },
    job: normalizedJob(objects), temperatures,
  };
}

export function createPrinterStatus({
  url = printerUrl, interval = 1000, timeout = 5000, fetcher = fetch, now = Date.now, models, lifetime,
} = {}) {
  const identity = createGcodeIdentity({ url, fetcher, timeout, now, models, lifetime });
  let discovered;
  let pending;
  let refreshedAt = -Infinity;
  let snapshot = { ...normalizePrinter({}, null, null, null), connected: false };
  const resolveSession = createJobSession(get);
  let lastPrintPalette;

  async function get(path, onPrinterTime) {
    const signal = AbortSignal.timeout(timeout);
    const transportError = () => new TemporaryReadError(signal.aborted ? 'Moonraker status request timed out.' : 'Could not reach Moonraker.');
    let response;
    try {
      response = await fetcher(new URL(path.slice(1), url), { method: 'GET', redirect: 'error', signal });
    } catch {
      throw transportError();
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) throw new Error('Moonraker denied read access.');
      const message = 'Moonraker returned HTTP ' + response.status + '.';
      throw response.status >= 500 ? new TemporaryReadError(message) : new Error(message);
    }
    const payload = await response.json().catch(error => {
      if (signal.aborted || !(error instanceof SyntaxError)) throw transportError();
      return null;
    });
    if (!payload?.result) throw new Error('Moonraker returned an invalid status response.');
    onPrinterTime?.(Date.parse(response.headers.get('date')) / 1000);
    return payload.result;
  }

  async function discover() {
    const result = await Promise.allSettled([get('/printer/info'), get('/printer/objects/list')]);
    const failure = result.find(request => request.status === 'rejected');
    if (failure) throw failure.reason;
    const [info, list] = result.map(request => request.value);
    if (!Array.isArray(list.objects)) throw new Error('Moonraker object discovery is unavailable.');
    const query = new URLSearchParams();
    for (const name of list.objects) {
      if (typeof name !== 'string') continue;
      const fields = fieldsFor(name);
      if (fields) query.set(name, fields);
    }
    if (!query.size) throw new Error('Moonraker exposes no supported status objects.');
    return { name: text(info.hostname), state: text(info.state), path: '/printer/objects/query?' + query, at: now() };
  }

  async function refresh() {
    try {
      let printerTime;
      const readObjects = () => get(discovered.path, value => { printerTime = value; });
      let reading;
      try {
        if (!discovered || now() - discovered.at > 300000) discovered = await discover();
        reading = await readObjects();
      } catch (error) {
        // Retry a transient miss on an established connection. All consumers
        // share this retry and receive a fresh reading or a confirmed failure.
        if (!(error instanceof TemporaryReadError) || !snapshot.connected || !discovered || lifetime?.aborted) throw error;
        reading = await readObjects();
      }
      const { status } = reading;
      if (!status || typeof status !== 'object' || !Object.keys(status).length) {
        throw new Error('Printer status is unavailable.');
      }
      const state = text(status.webhooks?.state) ?? discovered.state;
      if (state && state !== 'ready') {
        snapshot = { ...snapshot, printer: { ...snapshot.printer, name: discovered.name, state } };
        throw new Error('Klipper is ' + state + '.');
      }
      snapshot = normalizePrinter(status, discovered.name, state, new Date(now()).toISOString());
      [snapshot.job.sourceSha256, snapshot.job.sessionId] = await Promise.all([
        identity.resolve(status.print_stats), resolveSession(snapshot.job, status.print_stats, printerTime),
      ]);
      const job = snapshot.job;
      if (models) snapshot.model = ['printing','paused','complete'].includes(job.state)
        ? identity.model() : {state:'idle'};
      job.filamentAssignments = [];
      if (job.sourceSha256 && ['printing', 'paused'].includes(job.state)) {
        job.filamentAssignments = filamentAssignments(status);
        lastPrintPalette = {session:job.sessionId, hash:job.sourceSha256, assignments:job.filamentAssignments};
      } else if (job.state === 'complete') {
        // AFC can reset its mapping when a print ends. A reconnect may also
        // need another poll to verify the file and the completed session.
        if (job.sessionId && job.sessionId === lastPrintPalette?.session && job.sourceSha256 === lastPrintPalette.hash) {
          job.filamentAssignments = lastPrintPalette.assignments;
        }
      } else {
        lastPrintPalette = undefined;
      }
    } catch (error) {
      if (!(error instanceof TemporaryReadError)) {
        discovered = undefined;
        identity.clear();
      }
      snapshot = { ...snapshot, job: { ...snapshot.job, sourceSha256: null, sessionId: null, filamentAssignments: [] }, connected: false, error: error.message };
    }
    refreshedAt = now();
    return snapshot;
  }

  // The model monitor, recorder and viewers share one in-flight status request.
  return function status() {
    if (pending) return pending;
    if (now() - refreshedAt < interval) return Promise.resolve(snapshot);
    pending = refresh().finally(() => { pending = undefined; });
    return pending;
  };
}
