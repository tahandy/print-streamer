import { useEffect, useState } from 'react';
import { completedHeightByLayer, layerProgress } from './layerProgress.mjs';
import type { ReportedLayer } from './layerProgress.mjs';
import { usePrinter } from './printer';

export interface Filament { tool: number; color: string }
export interface PrintFilament extends Filament { label: string; sourceTools: number[] }
export interface ModelMetadata {
  name: string;
  filaments: Filament[];
  objects?: {duplicateOf?: string | null; tools?: number[]}[];
  hasFilamentInterior?: boolean;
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

export function useModelMetadata(needsModel = true) {
  const [model, setModel] = useState(cached);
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
  return model;
}

export function useModelTracking(enabled: boolean) {
  const model = useModelMetadata();
  const {status, loading} = usePrinter();
  const tracking = enabled && !loading ? layerProgress(model?.completedHeights, model?.sourceSha256, status)
    : {completedZMm: null, message: enabled ? 'Connecting to Moonraker…' : ''};
  return {model, status, ...tracking};
}
