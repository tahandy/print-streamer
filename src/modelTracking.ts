import { useEffect, useState } from 'react';
import { completedHeightByLayer, layerProgress } from './layerProgress.mjs';
import type { ReportedLayer } from './layerProgress.mjs';
import { usePrinter } from './printer';

interface ModelMetadata {
  name: string;
  filaments: { tool: number; color: string }[];
  excludedPrimeTowerSegments: number;
  objectCount?: number;
  uniqueObjectCount?: number;
  sourceSha256?: string;
  orderedLayerReports?: boolean;
  reportedLayers?: ReportedLayer[];
  layerHeightsMm?: number[];
}

type Model = ModelMetadata & { completedHeights: Map<number, number> | null };
let cached: Model | undefined;
let pending: Promise<Model> | undefined;

function loadModel() {
  pending ??= fetch('/model/dragon.json', {cache: 'no-cache'})
    .then(async response => {
      if (!response.ok) throw new Error('Model metadata unavailable');
      const model: ModelMetadata = await response.json();
      if (typeof model.name !== 'string' || !Array.isArray(model.filaments)) throw new Error('Invalid model metadata');
      cached = {...model, completedHeights: completedHeightByLayer(model)};
      return cached;
    }).finally(() => { pending = undefined; });
  return pending;
}

export function useModelTracking(enabled: boolean, inspecting = false) {
  const {status, loading} = usePrinter(enabled);
  const [model, setModel] = useState(cached);
  const needsModel = enabled || inspecting;
  useEffect(() => {
    if (!needsModel) return;
    if (cached) { setModel(cached); return; }
    let active = true;
    let retry: number;
    function load() {
      loadModel().then(result => { if (active) setModel(result); })
        .catch(() => { if (active) retry = window.setTimeout(load, 10000); });
    }
    load();
    return () => { active = false; window.clearTimeout(retry); };
  }, [needsModel]);
  const tracking = enabled && !loading ? layerProgress(model?.completedHeights, model?.sourceSha256, status)
    : {completedZMm: null, message: enabled ? 'Connecting to Moonraker…' : ''};
  return {model, ...tracking};
}
